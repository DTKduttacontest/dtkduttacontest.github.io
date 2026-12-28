// Keep bytes only for the lifetime of one private reader. PDF.js transfers its
// buffers to a worker, so the worker must never receive the cached arrays.
export const CHUNK = 1024 * 1024;
const MAX_PDF = 25 * CHUNK;
const sessionMessage = "Your session changed or expired. Sign in again to open this PDF.";
const incomplete = "Only part of the PDF arrived. Check your connection and try again.";

export class PdfError extends Error {}

export function createPdfSource({ url, auth, userId, apiKey, size, signal = new AbortController().signal,
  fetcher = fetch, onProgress = () => {}, onActivity = () => {} }) {
  let length = Number(size) || 0;
  if (!Number.isSafeInteger(length) || length < 0 || length > MAX_PDF) throw new PdfError(incomplete);
  let whole, refresh, completed = 0;
  const blocks = new Map();

  function check() {
    if (signal.aborted) throw new DOMException("Closed", "AbortError");
  }
  async function session(force = false) {
    check();
    if (force && !refresh) refresh = auth.refreshSession().finally(() => { refresh = null; });
    const { data, error } = await (refresh || auth.getSession());
    check();
    if (error || !userId || !data?.session?.access_token || data.session.user?.id !== userId) {
      throw new PdfError(sessionMessage);
    }
    return data.session.access_token;
  }

  async function transfer(start, end, partial) {
    let retried = false, renewed = false;
    // Reconnect at the last received byte on a dropped full-file download.
    const segments = [];
    let received = 0;
    for (;;) {
      check();
      const abort = new AbortController();
      const stop = () => abort.abort();
      let timeout;
      const heartbeat = () => {
        clearTimeout(timeout);
        timeout = setTimeout(stop, 35000);
      };
      heartbeat();
      signal.addEventListener("abort", stop, { once: true });
      try {
        const token = await session();
        const headers = { Authorization: "Bearer " + token };
        if (apiKey) headers.apikey = apiKey;
        const resume = !partial && received > 0 && received < length;
        const first = resume ? received : start;
        if (partial || resume) headers.Range = "bytes=" + first + "-" + (end - 1);
        const response = await fetcher(url, { headers, signal: abort.signal, cache: "no-store", redirect: "error" });
        check();
        const status = response.status;
        if (status === 401) {
          if (renewed) throw new PdfError(sessionMessage);
          renewed = true;
          if (await session() === token) await session(true);
          continue;
        }
        if (status === 403) throw new PdfError("You don’t have access to this PDF. Check which account you’re signed in with.");
        if (status === 404 || status === 410) throw new PdfError("This PDF is no longer available. Refresh the subject to see its latest files.");
        if (partial && (status === 416 || status === 502)) return (await full()).subarray(start, end);
        if (resume && status === 416) throw new PdfError(incomplete);
        if (status === 408 || status === 429 || status >= 500) throw new Error("Temporary PDF service error");
        if (status !== 200 && status !== 206) throw new PdfError("The portal could not open this PDF. Refresh the subject and try again.");
        if (status === 206 && (!(partial || resume) || response.headers.get("Content-Range") !== "bytes " + first + "-" + (end - 1) + "/" + length)) {
          throw new PdfError(incomplete);
        }
        const expected = status === 206 ? end - start : length;
        let bytes;
        if (response.body?.getReader) {
          // Ranges retry from the start of the block. Only a resumed direct
          // download keeps the segments from the previous request.
          if (partial || status === 200) {
            segments.length = 0;
            received = 0;
          }
          const reader = response.body.getReader();
          heartbeat();
          for (;;) {
            const { value, done } = await reader.read();
            check();
            if (done) break;
            if (!value.byteLength) continue;
            heartbeat();
            received += value.byteLength;
            if (received > (expected || MAX_PDF)) throw new PdfError(incomplete);
            segments.push(value);
            // Blocks may arrive concurrently. Report activity immediately
            // but count a block toward file progress only after validation.
            onActivity();
            if (!partial) onProgress(received, length);
          }
          if (!received || (expected && received !== expected)) throw new Error("Incomplete PDF");
          bytes = new Uint8Array(await new Blob(segments).arrayBuffer());
        } else {
          bytes = new Uint8Array(await response.arrayBuffer());
          check();
          if (bytes.length) onActivity();
        }
        check();
        if (!bytes.length || bytes.length > MAX_PDF || (expected && bytes.length !== expected)) {
          throw new Error("Incomplete PDF");
        }
        if (status === 200 || !start) {
          if (!new TextDecoder().decode(bytes.subarray(0, 1024)).includes("%PDF-")) {
            throw new PdfError("This file didn’t open as a PDF. Check the original upload.");
          }
        }
        if (status === 200 || !partial) {
          length = bytes.length;
          completed = length;
          onProgress(completed, length);
          if (partial) {
            // Some proxies discard Range. Preserve the entire response once.
            whole = Promise.resolve(bytes);
            return bytes.subarray(start, end);
          }
        }
        return bytes;
      } catch (err) {
        check();
        if (err instanceof PdfError) throw err;
        if (retried) throw new PdfError(err.message === "Incomplete PDF" ? incomplete :
          "The connection to the PDF was interrupted. Check your internet connection and try again.");
        retried = true;
        await new Promise(resolve => setTimeout(resolve, 350));
      } finally {
        clearTimeout(timeout);
        signal.removeEventListener("abort", stop);
        stop();
      }
    }
  }

  function full() {
    if (!whole) whole = transfer(0, length, false).catch(err => { whole = null; throw err; });
    return whole;
  }

  function block(index) {
    check();
    const start = index * CHUNK, end = Math.min(length, start + CHUNK);
    if (whole || length <= CHUNK) return full().then(bytes => bytes.subarray(start, end || bytes.length));
    if (!blocks.has(index)) {
      const pending = transfer(start, end, true).then(bytes => {
        if (!whole) {
          completed += bytes.length;
          onProgress(completed, length);
        }
        return bytes;
      }).catch(err => { blocks.delete(index); throw err; });
      blocks.set(index, pending);
    }
    return blocks.get(index);
  }

  // Limit concurrent requests even when the whole original is requested.
  async function parts(begin, end) {
    const first = Math.floor(begin / CHUNK), last = Math.ceil(end / CHUNK);
    const list = [];
    let next = first;
    async function pump() {
      while (next < last) {
        const i = next++;
        list[i - first] = await block(i);
      }
    }
    await Promise.all(Array.from({ length: Math.min(3, last - first) }, pump));
    check();
    return list;
  }

  return {
    get size() { return length; },
    async read(begin, end) {
      check();
      if (!length) await full();
      if (!Number.isSafeInteger(begin) || !Number.isSafeInteger(end) || begin < 0 || end <= begin || end > length) {
        throw new PdfError(incomplete);
      }
      if (whole) return (await full()).slice(begin, end);
      const data = new Uint8Array(end - begin);
      let offset = 0;
      for (const item of await parts(begin, end)) {
        const skip = offset ? 0 : begin % CHUNK;
        const piece = item.subarray(skip, skip + data.length - offset);
        data.set(piece, offset);
        offset += piece.length;
      }
      if (offset !== data.length) throw new PdfError(incomplete);
      return data;
    },
    async all() {
      check();
      const bytes = whole || length <= CHUNK ? [await full()] : await parts(0, length);
      check();
      return new Blob(bytes, { type: "application/pdf" });
    },
    // A direct download normally uses a single streamed GET. A preview
    // instead reuses the blocks it already fetched through all().
    async original() {
      check();
      return new Blob([await full()], { type: "application/pdf" });
    }
  };
}
