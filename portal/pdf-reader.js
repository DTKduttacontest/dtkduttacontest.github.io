import { CHUNK, createPdfSource, PdfError } from "./pdf-source.js?v=mobile-1";

// The public homepage embeds a public report. Here the worker receives only
// the bytes which the signed-in user can read. It never sees a URL or token.
// Resolve from this module for the main thread and the PDF worker alike.
const assets = new URL("./vendor/pdfjs-6.5.438/", import.meta.url).href;
async function loadLibrary() {
  const lib = await import(assets + "pdf.min.mjs");
  lib.GlobalWorkerOptions.workerSrc = assets + "pdf.worker.min.mjs";
  return lib;
}

export async function loadPreview(source, lib, onError, onTask) {
  const options = {
    isEvalSupported: false, enableXfa: false, disableAutoFetch: true, disableStream: true,
    rangeChunkSize: CHUNK, cMapUrl: assets + "cmaps/", cMapPacked: true,
    standardFontDataUrl: assets + "standard_fonts/", wasmUrl: assets + "wasm/", iccUrl: assets + "iccs/"
  };
  if (source.size > CHUNK) {
    const bytes = await source.read(0, CHUNK);
    const transport = new lib.PDFDataRangeTransport(source.size, bytes, true);
    transport.requestDataRange = (begin, end) => {
      source.read(begin, end).then(data => transport.onDataRange(begin, data)).catch(onError);
    };
    options.range = transport;
  } else {
    options.data = new Uint8Array(await (await source.all()).arrayBuffer());
  }
  const loading = lib.getDocument(options);
  onTask(loading);
  return loading.promise;
}

let active;
export function closePortalPdf() { active?.(); }

const markup = `
  <header class="pdf-head">
    <div><h2 id="pdf-title"></h2><p id="pdf-filename"></p></div>
    <button class="portal-icon-button" type="button" aria-label="Close" data-close autofocus>×</button>
  </header>
  <div class="pdf-sheet" tabindex="0" role="region" aria-label="PDF page" hidden>
    <canvas role="img"></canvas>
  </div>
  <div class="pdf-pages" role="group" aria-label="Page and zoom controls" hidden>
    <button type="button" data-prev aria-label="Previous page">‹</button>
    <label><span class="pdf-label">Page </span><input type="number" aria-label="Page number" min="1" value="1" inputmode="numeric"> / <span data-total></span></label>
    <button type="button" data-next aria-label="Next page">›</button>
    <button type="button" data-out aria-label="Zoom out">−</button>
    <button type="button" data-fit aria-label="Fit to width">100%</button>
    <button type="button" data-in aria-label="Zoom in">+</button>
  </div>
  <div class="pdf-info" role="status" aria-live="polite">
    <span data-status></span>
    <progress aria-label="PDF transfer"></progress>
  </div>
  <footer class="pdf-actions">
    <button class="portal-button portal-secondary" type="button" data-retry hidden>Try again</button>
    <button class="portal-button" type="button" data-download>Download PDF</button>
    <a class="portal-button portal-secondary" data-open target="_blank" rel="noopener" hidden>Open in new tab</a>
    <a class="portal-button" data-save hidden>Save PDF</a>
  </footer>`;

export function showPortalPdf({ title, filename, downloadOnly = false, library = loadLibrary, ...settings }) {
  closePortalPdf();
  const modal = document.createElement("dialog");
  modal.className = "portal-pdf";
  modal.setAttribute("aria-labelledby", "pdf-title");
  modal.innerHTML = markup;
  const el = selector => modal.querySelector(selector);
  const status = el("[data-status]"), meter = el("progress"), sheet = el(".pdf-sheet");
  const pageBox = el("input"), pages = el(".pdf-pages"), canvas = el("canvas");
  const save = el("[data-save]"), open = el("[data-open]"), download = el("[data-download]"), retry = el("[data-retry]");
  const abort = new AbortController();
  let source, url, loading, pdf, rendering, observer, resize, deadline;
  let page = 1, zoom = 1, job = 0, attempt = 0, downloading = false, closed = false;
  let failed = false, rendered = false;
  el("#pdf-title").textContent = title;
  el("#pdf-filename").textContent = filename;
  save.download = filename;
  document.body.append(modal);

  function notice(text, busy = false) {
    status.textContent = text;
    meter.hidden = !busy;
    meter.removeAttribute("value");
  }
  function progress(done, total) {
    if (closed || failed || !total || (!downloading && rendered)) return;
    meter.hidden = false;
    meter.max = total;
    meter.value = done;
    if (downloading) {
      const label = "Downloading · " + Math.round(done * 100 / total) + "%";
      if (status.textContent !== label) status.textContent = label;
    }
    else status.textContent = "Loading page " + page + "…";
  }
  // A slow transfer can outlast a fixed deadline. Allow a cold worker
  // to start, then renew this guard on every nonempty network chunk.
  function stopWatch() {
    clearTimeout(deadline);
    deadline = undefined;
  }
  function watchPreview() {
    stopWatch();
    deadline = setTimeout(() => fail(new PdfError(
      "The preview stopped responding. Check your connection and try again, or download the PDF."
    ), "preview"), 90000);
  }
  function destroyPreview() {
    stopWatch();
    job++;
    attempt++;
    rendering?.cancel();
    rendering = null;
    if (loading) loading.destroy().catch(() => {});
    loading = null;
    pdf = null;
  }
  function close() {
    if (closed) return;
    closed = true;
    abort.abort();
    observer?.disconnect();
    clearTimeout(resize);
    destroyPreview();
    canvas.width = canvas.height = 0;
    if (url) URL.revokeObjectURL(url);
    if (modal.open) modal.close();
    modal.remove();
    if (active === close) active = null;
  }
  active = close;
  modal.addEventListener("close", close);
  el("[data-close]").onclick = close;
  modal.addEventListener("click", e => {
    if (e.target !== modal) return;
    const r = modal.getBoundingClientRect();
    if (e.clientX < r.left || e.clientY < r.top || e.clientX > r.right || e.clientY > r.bottom) close();
  });
  if (modal.showModal) modal.showModal();
  else modal.setAttribute("open", "");
  source = createPdfSource({ ...settings, signal: abort.signal, onProgress: progress,
    onActivity() {
      if (deadline !== undefined && !closed) watchPreview();
    },
  });

  function fail(err, mode) {
    if (closed) return;
    failed = true;
    if (mode === "preview") {
      destroyPreview();
      sheet.hidden = pages.hidden = true;
      modal.classList.remove("pdf-reading");
      if (downloading) return;
    }
    const text = err instanceof PdfError ? err.message :
      mode === "preview" ? "Preview isn’t available in this browser. You can download the PDF instead." :
      "The download was interrupted. Check your connection and try again.";
    notice(text);
    retry.hidden = false;
    retry.onclick = mode === "preview" ? preview : prepare;
  }

  async function prepare() {
    if (downloading || closed || url) return;
    // Bypass range requests entirely when recovering from a failed preview.
    const direct = downloadOnly || failed;
    downloading = true;
    failed = false;
    retry.hidden = true;
    download.disabled = true;
    notice("Starting download…", true);
    try {
      const file = await (direct ? source.original() : source.all());
      if (closed) return;
      url = URL.createObjectURL(file);
      open.href = save.href = url;
      download.hidden = true;
      save.hidden = open.hidden = false;
      notice("PDF ready. If the download didn’t start, choose Save PDF or open it in a new tab.");
      save.click();
    } catch (err) {
      download.disabled = false;
      download.hidden = true;
      fail(err, "download");
    } finally {
      downloading = false;
    }
  }
  download.onclick = prepare;
  download.hidden = downloadOnly;

  function controls() {
    pageBox.value = String(page);
    el("[data-prev]").disabled = page === 1;
    el("[data-next]").disabled = page >= pdf.numPages;
    el("[data-out]").disabled = zoom <= .75;
    el("[data-in]").disabled = zoom >= 3;
    el("[data-fit]").textContent = Math.round(zoom * 100) + "%";
  }
  let displayedPage = 0;
  async function draw() {
    if (!pdf || closed) return;
    const own = ++job;
    const prior = rendering;
    prior?.cancel();
    rendered = false;
    controls();
    canvas.style.visibility = "hidden";
    if (!downloading) notice("Loading page " + page + "…", true);
    watchPreview();
    try {
      if (prior) await prior.promise.catch(() => {});
      if (own !== job) return;
      const current = await pdf.getPage(page);
      if (own !== job) return;
      const normal = current.getViewport({ scale: 1 });
      const width = Math.max(180, sheet.clientWidth - 20) * zoom;
      const height = width * normal.height / normal.width;
      // Bound the backing store even when zooming on a high-DPI phone.
      const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(5000000 / (width * height)), 4096 / Math.max(width, height));
      const view = current.getViewport({ scale: width * ratio / normal.width });
      // Keep the same place in a long scan after zoom or rotation.
      // A new page always starts at its top left.
      const samePage = displayedPage === page;
      const top = samePage && canvas.clientHeight ? sheet.scrollTop / canvas.clientHeight : 0;
      const left = samePage && canvas.clientWidth ? sheet.scrollLeft / canvas.clientWidth : 0;
      canvas.width = Math.ceil(view.width);
      canvas.height = Math.ceil(view.height);
      canvas.style.width = width + "px";
      canvas.style.height = height + "px";
      canvas.setAttribute("aria-label", "Page " + page + " of " + pdf.numPages);
      rendering = current.render({ canvas, canvasContext: canvas.getContext("2d"), viewport: view });
      await rendering.promise;
      if (own !== job) return;
      stopWatch();
      rendering = null;
      current.cleanup();
      rendered = true;
      displayedPage = page;
      sheet.scrollTop = top * canvas.clientHeight;
      sheet.scrollLeft = left * canvas.clientWidth;
      canvas.style.visibility = "visible";
      if (!downloading) notice(url ? "PDF ready to save." : "");
    } catch (err) {
      if (own === job) fail(err, "preview");
    }
  }
  function move(to, scale = zoom) {
    if (!pdf) return;
    page = Math.min(pdf.numPages, Math.max(1, Math.round(to) || page));
    zoom = Math.min(3, Math.max(.75, scale));
    draw();
  }
  el("[data-prev]").onclick = () => move(page - 1);
  el("[data-next]").onclick = () => move(page + 1);
  el("[data-out]").onclick = () => move(page, zoom - .25);
  el("[data-in]").onclick = () => move(page, zoom + .25);
  el("[data-fit]").onclick = () => move(page, 1);
  pageBox.onchange = () => move(Number(pageBox.value));
  pageBox.onkeydown = e => { if (e.key === "Enter") pageBox.blur(); };
  modal.addEventListener("keydown", e => {
    if (e.target === pageBox || !pdf || e.altKey || e.metaKey || e.ctrlKey) return;
    if (["ArrowLeft","ArrowRight"].includes(e.key) && zoom <= 1) {
      e.preventDefault();
      move(page + (e.key === "ArrowRight" ? 1 : -1));
    }
  });

  async function preview() {
    failed = false;
    retry.hidden = true;
    notice("Opening preview…", true);
    const id = ++attempt;
    const problem = err => { if (id === attempt) fail(err, "preview"); };
    watchPreview();
    try {
      const lib = library();
      // Start the file while loading PDF.js. Wait for the first response
      // before prefetching the index so a proxy ignoring Range sends just one copy.
      if (source.size > CHUNK) {
        source.read(0, CHUNK).then(() => {
          if (!closed && id === attempt) source.read(source.size - 1, source.size).catch(() => {});
        }, problem);
      } else source.all().catch(problem);
      const libraryReady = await lib;
      if (closed || id !== attempt) return;
      const doc = await loadPreview(source, libraryReady, problem, task => {
        if (closed || id !== attempt) task.destroy().catch(() => {});
        else loading = task;
      });
      if (closed || id !== attempt) return;
      stopWatch();
      pdf = doc;
      page = Math.min(page, doc.numPages);
      el("[data-total]").textContent = String(doc.numPages);
      pageBox.max = String(doc.numPages);
      modal.classList.add("pdf-reading");
      sheet.hidden = pages.hidden = false;
      if (!observer && typeof ResizeObserver === "function") {
        let last = sheet.clientWidth;
        observer = new ResizeObserver(() => {
          if (!pdf || last === sheet.clientWidth) return;
          last = sheet.clientWidth;
          clearTimeout(resize);
          resize = setTimeout(draw, 130);
        });
        observer.observe(sheet);
      }
      draw();
    } catch (err) { problem(err); }
  }
  if (downloadOnly) prepare();
  else preview();
  return close;
}
