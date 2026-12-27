// Synthetic rows and streams only. No portal, Google or database calls.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPdfHandler } from "../supabase/functions/get-drive-pdf/pdf.js";

const origin = "https://dtkduttacontest.github.io";
const book = "workbook_version_id=book1";
const submission = "submission_id=paper1";
const content = "%PDF-1.5\nend";
function setup() {
  const state = {
    profile: { role: "student", id: "student1" }, calls: [], rows: [], auth: 0, tokens: 0,
    row: { student_id: "student1", drive_file_id: "file1", is_current: true,
      original_filename: "नाम—1.pdf", byte_size: content.length },
  };
  const handler = createPdfHandler({
    corsHeaders: { "Access-Control-Allow-Origin": origin },
    async requirePortalUser(req) {
      state.auth++;
      if (!req.headers.has("Authorization")) throw new Error("Sign in is required.");
      return { profile: state.profile, admin: {
        from(table) { return {
          select(fields) { assert.notEqual(fields, "*"); return this; },
          eq(key, id) { state.rows.push([table, key, id]); return this; },
          // Return the fixture even when it doesn't satisfy the filters to exercise the second check.
          async maybeSingle() { return { data: state.row, error: state.error }; },
        }; },
      } };
    },
    async googleAccessToken() {
      state.tokens++;
      if (state.tokenError) throw new Error("secret auth detail");
      return "service" + state.tokens;
    },
    async http(url, init) {
      state.calls.push([url, init.headers]);
      if (state.http) return state.http(init.headers);
      const range = init.headers.Range;
      const headers = { "Content-Type": "application/pdf" };
      if (!range) return new Response(content, { headers });
      const [start, end] = range.slice(6).split("-").map(Number);
      headers["Content-Range"] = "bytes " + start + "-" + end + "/" + content.length;
      headers["Content-Length"] = String(end - start + 1);
      return new Response(content.slice(start, end + 1), { status: 206, headers });
    },
  });
  const get = (range, query = book, method = "GET", auth = true) => {
    const headers = {};
    if (auth) headers.Authorization = "Bearer user-token";
    if (range != null) headers.Range = range;
    return handler(new Request("https://portal.invalid/get-drive-pdf?" + query, { method, headers }));
  };
  return { state, get };
}

test("preflight allows single byte ranges without touching accounts or Drive", async () => {
  const { state, get } = setup();
  const res = await get(null, book, "OPTIONS", false);
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), origin);
  assert.match(res.headers.get("Access-Control-Allow-Headers"), /\brange\b/i);
  assert.equal((await get(null, book, "POST")).status, 405);
  assert.equal((await get(null, book + "&" + submission)).status, 400);
  assert.equal(state.auth, 0);
  assert.equal(state.calls.length, 0);
});

test("full PDF stays private, works with Unicode filenames and never exposes service credentials", async () => {
  const { state, get } = setup();
  const res = await get();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Content-Length"), String(content.length));
  assert.equal(res.headers.get("Content-Range"), null);
  assert.match(res.headers.get("Cache-Control"), /private, no-store/);
  assert.match(res.headers.get("Content-Disposition"), /filename\*=UTF-8''%E0/);
  assert.equal(await res.text(), content);
  assert.deepEqual(state.rows, [
    ["workbook_versions", "id", "book1"], ["workbook_versions", "is_current", true],
  ]);
  assert.equal(state.calls[0][1].Authorization, "Bearer service1");
  assert.doesNotMatch(JSON.stringify([...res.headers]), /service1|user-token/);
});

test("range probes return only the authorized bytes, including suffix and open-ended ranges", async () => {
  const { state, get } = setup();
  for (const [input, start, end] of [["0-0", 0, 0], ["2-4", 2, 4], ["8-", 8, 11], ["-3", 9, 11], ["5-500", 5, 11], ["-100", 0, 11]]) {
    const res = await get("bytes=" + input, submission);
    assert.equal(res.status, 206);
    assert.equal(res.headers.get("Accept-Ranges"), "bytes");
    assert.match(res.headers.get("Access-Control-Expose-Headers"), /Content-Range/);
    assert.equal(res.headers.get("Content-Range"), "bytes " + start + "-" + end + "/12");
    assert.equal(res.headers.get("Content-Length"), String(end - start + 1));
    assert.equal(await res.text(), content.slice(start, end + 1));
    assert.equal(state.calls.at(-1)[1].Range, "bytes=" + start + "-" + end);
    assert.deepEqual(state.rows.slice(-2), [
      ["submissions", "id", "paper1"], ["submissions", "student_id", state.profile.id],
    ]);
  }
  assert.equal(state.tokens, 1);
  assert.equal(state.auth, 6);
});

test("invalid, multi-part and unsatisfiable ranges are rejected before fetching", async () => {
  const { state, get } = setup();
  for (const bad of ["0-1,3-5", "3-2", "-", "12-", "-0", "9999999999999999999-", "x-1"]) {
    const res = await get("bytes=" + bad);
    assert.equal(res.status, 416);
    assert.equal(res.headers.get("Content-Range"), "bytes */12");
  }
  assert.equal(state.tokens, 0);
  assert.equal(state.calls.length, 0);
});

test("missing, unowned and noncurrent student files return the same result without calling Drive", async () => {
  const { state, get } = setup();
  state.row.student_id = "another-student";
  state.row.is_current = false;
  const other = await get(null, submission);
  const old = await get("bytes=0-2", book);
  state.row = null;
  const missing = await get(null, submission);
  const expected = await missing.text();
  assert.equal(missing.status, 404);
  for (const res of [other, old]) {
    assert.equal(res.status, missing.status);
    assert.equal(await res.text(), expected);
  }
  assert.equal(state.tokens, 0);
  assert.equal(state.calls.length, 0);
});

test("recheck authorization on every request, even in an already warm worker", async () => {
  const { state, get } = setup();
  assert.equal((await get("bytes=0-1")).status, 206);
  assert.equal((await get(null, book, "GET", false)).status, 401);
  state.row.is_current = false;
  assert.equal((await get("bytes=2-3")).status, 404);
  state.row.student_id = "someone-else";
  assert.equal((await get(null, submission)).status, 404);
  state.profile.role = "mentor_pending";
  assert.equal((await get(null, submission)).status, 403);
  assert.equal(state.calls.length, 1);
  state.rows.length = 0;
  state.profile.role = "mentor";
  assert.equal((await get(null, submission)).status, 200);
  state.profile.role = "admin";
  assert.equal((await get("bytes=1-")).status, 206);
  assert.deepEqual(state.rows, [["submissions", "id", "paper1"], ["workbook_versions", "id", "book1"]]);
  state.row.drive_file_id = null;
  assert.equal((await get()).status, 404);
  state.row = null;
  assert.equal((await get()).status, 404);
  state.error = { message: "private SQL detail" };
  const res = await get();
  assert.equal(res.status, 503);
  assert.doesNotMatch(await res.text(), /SQL/);
  assert.equal(state.calls.length, 3);
});

test("concurrent readers share a service refresh, and a 401 retries once with a new token", async () => {
  const { state, get } = setup();
  state.http = ({ Authorization }) => Authorization === "Bearer service1"
    ? new Response("private details", { status: 401 })
    : new Response(content, { headers: { "Content-Type": "application/pdf" } });
  const results = await Promise.all([get(), get(), get()]);
  assert.deepEqual(results.map(x => x.status), [200, 200, 200]);
  assert.equal(state.tokens, 2);
  assert.equal(state.calls.length, 6);
  state.http = () => new Response("private details", { status: 401 });
  const denied = await get();
  assert.equal(denied.status, 502);
  assert.doesNotMatch(await denied.text(), /private details/);
  assert.equal(state.calls.length, 8);
});

test("do not label ignored ranges, shifted ranges, incorrect lengths or compressed bytes as a working PDF", async () => {
  const { state, get } = setup();
  for (const [status, extra] of [
    [200, {}], [206, { "Content-Range": "bytes 1-3/12" }],
    [206, { "Content-Range": "bytes 0-2/12", "Content-Length": "2" }],
    [206, { "Content-Range": "bytes 0-2/12", "Content-Encoding": "gzip" }],
    [206, { "Content-Range": "bytes 0-2/12", "Content-Type": "text/html" }],
  ]) {
    state.http = () => new Response("abc", { status, headers: { "Content-Type": "application/pdf", ...extra } });
    const res = await get("bytes=0-2");
    assert.equal(res.status, 502);
    assert.doesNotMatch(await res.text(), /abc/);
  }
  state.http = () => new Response("short", { headers: { "Content-Type": "application/pdf" } });
  await assert.rejects((await get()).arrayBuffer(), /interrupted/);
});

test("credential failures recover without leaking details, and Drive timeouts remain retryable", async () => {
  const { state, get } = setup();
  state.tokenError = true;
  const failed = await get();
  assert.equal(failed.status, 502);
  assert.doesNotMatch(await failed.text(), /secret/);
  state.tokenError = false;
  state.http = () => { throw new DOMException("timeout", "TimeoutError"); };
  assert.equal((await get()).status, 504);
  state.http = () => new Response(null, { status: 429 });
  assert.equal((await get()).status, 503);
  state.http = () => new Response(null, { status: 404 });
  assert.equal((await get()).status, 404);
  state.http = null;
  assert.equal((await get()).status, 200);
});
