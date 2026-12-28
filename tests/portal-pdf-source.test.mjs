// Synthetic bytes and a fake authenticated transport. No account or PDF is required.
import test from "node:test";
import assert from "node:assert/strict";
import { CHUNK, createPdfSource } from "../portal/pdf-source.js";

const size = 2 * CHUNK + 117;
const bytes = new Uint8Array(size);
bytes.fill(65, 0, CHUNK);
bytes.fill(66, CHUNK, 2 * CHUNK);
bytes.fill(67, 2 * CHUNK);
bytes.set(new TextEncoder().encode("%PDF-1.7\n"));
bytes.set(new TextEncoder().encode("\n%%EOF"), size - 6);
const url = "https://example.invalid/get-drive-pdf?submission_id=synthetic";

function pdf(body, range) {
  const headers = new Headers({ "Content-Type": "application/pdf", "Content-Length": String(body.length) });
  if (range) headers.set("Content-Range", range);
  return new Response(body, { status: range ? 206 : 200, headers });
}

function serve({range}) {
  if (!range) return pdf(bytes);
  const match = /^bytes=(\d+)-(\d+)$/.exec(range);
  assert.ok(match, "expected a single bounded Range");
  const begin = Number(match[1]), end = Math.min(Number(match[2]) + 1, size);
  return pdf(bytes.subarray(begin, end), `bytes ${begin}-${end - 1}/${size}`);
}

function setup(handle = serve) {
  const controller = new AbortController();
  const state = { calls: [], refreshes: 0, user: "alice", refreshUser: "alice", progress: [], activity: 0 };
  const session = () => ({
    data: { session: { user: { id: state.user }, access_token: state.refreshes ? "new" : "old" } }
  });
  const auth = {
    async getSession() { return session(); },
    async refreshSession() {
      state.refreshes++;
      state.user = state.refreshUser;
      return session();
    }
  };
  const source = createPdfSource({
    url, auth, userId: "alice", apiKey: "publishable", size, signal: controller.signal,
    onProgress: (...args) => state.progress.push(args),
    onActivity: () => state.activity++,
    async fetcher(input, init) {
      const req = new Request(input, init);
      const call = {
        url: req.url, range: req.headers.get("Range"), bearer: req.headers.get("Authorization"),
        key: req.headers.get("apikey"), signal: req.signal
      };
      state.calls.push(call);
      return handle(call, state.calls.length);
    }
  });
  return { state, source, controller };
}

test("simultaneous reads share a private 1 MiB fetch, and transferring a result keeps the cache usable", async () => {
  assert.equal(CHUNK, 1024 * 1024);
  const {state, source} = setup();
  assert.equal(source.size, size);
  const [a, b] = await Promise.all([source.read(0, 30), source.read(3, 19)]);
  assert.ok(a instanceof Uint8Array);
  assert.deepEqual(a, bytes.slice(0, 30));
  assert.deepEqual(b, bytes.slice(3, 19));
  structuredClone(a, {transfer: [a.buffer]});
  assert.deepEqual(await source.read(0, 24), bytes.slice(0, 24));
  assert.deepEqual(b, bytes.slice(3, 19));
  assert.equal(state.calls.length, 1);
  assert.equal(state.calls[0].url, url);
  assert.equal(state.calls[0].range, `bytes=0-${CHUNK - 1}`);
  assert.equal(state.calls[0].bearer, "Bearer old");
  assert.equal(state.calls[0].key, "publishable");
});

test("cross-block reads and a short last block form an ordered download even when requested out of order", async () => {
  const {state, source} = setup();
  await source.read(0, 5);
  assert.deepEqual(await source.read(size - 8, size), bytes.slice(-8));
  assert.deepEqual(await source.read(CHUNK - 3, CHUNK + 2), bytes.slice(CHUNK - 3, CHUNK + 2));
  const saved = await source.all();
  assert.ok(saved instanceof Blob);
  assert.equal(saved.size, size);
  assert.equal(Buffer.compare(Buffer.from(await saved.arrayBuffer()), bytes), 0);
  assert.equal(state.calls.length, 3);
  assert.ok(state.progress.length);
});

for (const status of [200, 416]) {
  test(`HTTP ${status} for a range falls back to a single complete PDF`, async () => {
    const {state, source} = setup(({range}) =>
      range && status === 416 ? new Response(null, {status}) : pdf(bytes));
    assert.deepEqual(await source.read(0, 11), bytes.slice(0, 11));
    assert.deepEqual(await source.read(size - 8, size), bytes.slice(-8));
    assert.equal((await source.all()).size, size);
    assert.ok(state.calls[0].range);
    assert.equal(state.calls.length, status === 416 ? 2 : 1);
    if (status === 416) assert.equal(state.calls[1].range, null);
  });
}

test("a response claiming to be PDF still needs a PDF signature", async () => {
  for (const partial of [true, false]) {
    const {source} = setup(() => pdf(new Uint8Array(partial ? CHUNK : size),
      partial ? `bytes 0-${CHUNK - 1}/${size}` : undefined));
    await assert.rejects(source.read(0, 10));
  }
});

test("206 rejects a shifted block, wrong last byte, wrong total or missing Content-Range", async () => {
  for (const header of [`bytes 1-${CHUNK}/${size}`, `bytes 0-${CHUNK - 2}/${size}`,
      `bytes 0-${CHUNK - 1}/${size + 1}`, null]) {
    const {source} = setup(() => {
      const res = pdf(bytes.subarray(0, CHUNK), header || "missing");
      if (!header) res.headers.delete("Content-Range");
      return res;
    });
    await assert.rejects(source.read(0, 10));
  }
});

// Advance the idle watchdog without waiting for a real slow mobile connection.
const flush = () => new Promise(resolve => setImmediate(resolve));

function streamedResponse(signal, start, range) {
  const body = new ReadableStream({
    start(controller) {
      signal.addEventListener("abort", () => controller.error(signal.reason), { once: true });
      start(controller);
    }
  });
  return new Response(body, range ? { status: 206, headers: { "Content-Range": range } } : {});
}

for (const status of [206, 200]) {
  test(`HTTP ${status} keeps a slow preview alive for 80 seconds while bytes arrive`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const range = status === 206 ? `bytes 0-${CHUNK - 1}/${size}` : null;
    const body = status === 206 ? bytes.subarray(0, CHUNK) : bytes;
    let stream;
    const { source, state } = setup(({ signal }) => streamedResponse(signal, s => { stream = s; }, range));
    const read = source.read(0, CHUNK);
    await flush();
    for (let i = 0; i < 4; i++) {
      t.mock.timers.tick(20000);
      assert.equal(state.calls[0].signal.aborted, false);
      stream.enqueue(body.subarray(i * body.length / 4, (i + 1) * body.length / 4));
      await flush();
      assert.equal(state.activity, i + 1);
      assert.deepEqual(state.progress, []);
    }
    stream.close();
    assert.deepEqual(await read, bytes.slice(0, CHUNK));
    assert.deepEqual(state.progress, [[body.length, size]]);
    if (status === 200) assert.deepEqual(await source.read(size - 5, size), bytes.slice(-5));
    assert.equal(state.calls.length, 1);
  });
}

test("a stalled range retries the block without keeping incomplete bytes or double-counting progress", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { source, state } = setup((call, n) => n === 1
    ? streamedResponse(call.signal, stream => stream.enqueue(bytes.subarray(0, 5000)), `bytes 0-${CHUNK - 1}/${size}`)
    : serve(call));
  const read = source.read(0, CHUNK);
  await flush();
  assert.equal(state.activity, 1);
  t.mock.timers.tick(35001);
  await flush();
  assert.equal(state.calls[0].signal.aborted, true);
  t.mock.timers.tick(350);
  assert.deepEqual(await read, bytes.slice(0, CHUNK));
  assert.deepEqual(state.progress, [[CHUNK, size]]);
  assert.equal(state.calls.length, 2);
  assert.equal(state.calls[0].range, state.calls[1].range);
});

test("a transient connection failure retries the same range once", async () => {
  const {source, state} = setup((call, n) => {
    if (n === 1) throw new TypeError("Failed to fetch");
    return serve(call);
  });
  assert.deepEqual(await source.read(0, 7), bytes.slice(0, 7));
  assert.equal(state.calls.length, 2);
  assert.equal(state.calls[0].range, state.calls[1].range);
  assert.equal(state.refreshes, 0);
});

test("persistent network failure stops after one retry", async () => {
  const {source, state} = setup(() => { throw new TypeError("Failed to fetch"); });
  await assert.rejects(source.read(0, 8));
  assert.equal(state.calls.length, 2);
});

test("an expired session is refreshed only once, and a second 401 stops", async () => {
  for (const recovered of [true, false]) {
    const {source, state} = setup((call, n) => recovered && n === 2
      ? serve(call) : new Response(null, {status: 401}));
    if (recovered) assert.deepEqual(await source.read(0, 7), bytes.slice(0, 7));
    else await assert.rejects(source.read(0, 7));
    assert.equal(state.refreshes, 1);
    assert.deepEqual(state.calls.map(c => c.bearer), ["Bearer old", "Bearer new"]);
  }
});

test("a different account cannot request this PDF initially or after a refresh", async () => {
  const first = setup();
  first.state.user = "bob";
  await assert.rejects(first.source.read(0, 10));
  assert.equal(first.state.calls.length, 0);
  const later = setup(() => new Response(null, {status: 401}));
  later.state.refreshUser = "bob";
  await assert.rejects(later.source.read(0, 10));
  assert.equal(later.state.calls.length, 1);
});

test("403 and 404 responses neither retry nor trigger a token refresh", async () => {
  for (const status of [403, 404]) {
    const {source, state} = setup(() => new Response(null, {status}));
    await assert.rejects(source.read(0, 10));
    assert.equal(state.calls.length, 1);
    assert.equal(state.refreshes, 0);
  }
});

test("closing the reader cancels a pending request without retry", {timeout: 3000}, async () => {
  const started = Promise.withResolvers();
  const {source, state, controller} = setup(({signal}) => new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), {once: true});
    started.resolve();
  }));
  const result = source.read(0, 10);
  await started.promise;
  controller.abort();
  await assert.rejects(result);
  assert.equal(state.calls[0].signal.aborted, true);
  assert.equal(state.calls.length, 1);
});

test("direct download works in one request and returns the exact original PDF", async () => {
  const { source, state } = setup();
  const file = await source.original();
  assert.equal(file.type, "application/pdf");
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), bytes);
  assert.deepEqual(state.calls.map(call => call.range), [null]);
  assert.ok(state.progress.some(([done,total]) => done === size && total === size));
});

test("a dropped direct download reconnects at the first missing byte", async () => {
  const first = CHUNK + 3471;
  const { source, state } = setup((call, n) => n === 1 ? pdf(bytes.subarray(0, first)) : serve(call));
  const blob = await source.original();
  assert.deepEqual(state.calls.map(call => call.range), [null, "bytes=" + first + "-" + (size - 1)]);
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), bytes);
});

test("an ignored resume range replaces the partial copy instead of appending to it", async () => {
  const { source } = setup((_, n) => pdf(n === 1 ? bytes.subarray(0, CHUNK) : bytes));
  assert.deepEqual(new Uint8Array(await (await source.original()).arrayBuffer()), bytes);
});

test("preview passes no private URL to the renderer and fetches a later page on demand", async () => {
  const { loadPreview } = await import("../portal/pdf-reader.js");
  const { source, state } = setup();
  const range = Promise.withResolvers();
  class Transport {
    constructor(total, initial) { this.total = total; this.initial = initial; }
    onDataRange(begin, data) { range.resolve({begin, data}); }
  }
  let task;
  const lib = {
    PDFDataRangeTransport: Transport,
    getDocument(options) {
      assert.equal(options.url, undefined);
      assert.equal(options.httpHeaders, undefined);
      assert.equal(options.disableAutoFetch, true);
      assert.equal(options.isEvalSupported, false);
      assert.equal(options.range.total, size);
      assert.deepEqual(options.range.initial, bytes.slice(0, CHUNK));
      options.range.requestDataRange(size - 55, size);
      return {promise: range.promise};
    }
  };
  const result = await loadPreview(source, lib, range.reject, t => { task = t; });
  assert.equal(task.promise, range.promise);
  assert.equal(result.begin, size - 55);
  assert.deepEqual(result.data, bytes.slice(-55));
  assert.equal(state.calls.length, 2);
  assert.equal((await source.all()).size, size);
  assert.equal(state.calls.length, 3);
});
