// Run offline with Node >=22.13. Inject a scripted transport into the exact
// TypeScript helper used in both finish handlers. No Google credentials or I/O.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";

const source = readFileSync(new URL("../supabase/functions/_shared/drive.ts", import.meta.url), "utf8");
const js = stripTypeScriptTypes(source.replace(/^import .*$/gm, "").replace(/^export /gm, ""));
const build = Function("fetch", "setTimeout", "requiredEnv", "AbortSignal",
  js + "\nreturn {googleAccessToken, getOrCreateFolder, createPdfFile, uploadPdfContent, verifyPdfFile, deleteDriveFile};");
const reply = (status, headers) => new Response(null, {status, headers});
const begin = () => reply(200, {Location:"https://example.invalid/opaque-session"});
const ack = count => reply(308, count ? {Range:"bytes=0-" + (count - 1)} : {});
const metadata = {id:"doc", mimeType:"application/pdf", size:"8", parents:["folder"]};
const pdf = new TextEncoder().encode("%PDF-1.4");

function fixture(...script) {
  const calls = [], pauses = [], timers = [];
  const api = build(async (url, init) => {
    calls.push({url, ...init});
    const step = script.shift();
    if (step instanceof Error) throw step;
    if (!step) throw Error("Unexpected request");
    return step;
  }, (resolve, ms) => { pauses.push(ms); resolve(); }, () => "test",
  { timeout(ms) { timers.push(ms); return AbortSignal.timeout(ms); } });
  const send = (bytes = pdf) => api.uploadPdfContent("token", "doc", bytes);
  const ranges = () => calls.slice(1).map(call => call.headers["Content-Range"]);
  return {api, send, calls, pauses, ranges, timers};
}

test("Drive GET retries rate limits and network errors within bounds", async () => {
  const {api,calls,pauses,timers} = fixture(reply(429, {"Retry-After":"1"}), new TypeError("offline"),
    Response.json({files:[{id:"folder"}]}));
  assert.equal(await api.getOrCreateFolder("token", "parent", "History"), "folder");
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => call.signal instanceof AbortSignal && !call.method));
  assert.ok(timers.every(ms => ms > 0 && ms <= 8000));
  assert.equal(pauses.length, 2);
  assert.ok(pauses[0] >= 1000);
  for (const [steps, count] of [[[reply(403)],1], [[reply(429,{"Retry-After":"60"})],1],
    [[reply(500),reply(502),reply(503)],3]]) {
    const f = fixture(...steps);
    await assert.rejects(f.api.getOrCreateFolder("token","parent","History"));
    assert.equal(f.calls.length, count);
  }
});

test("Drive never replays creation, initiation, deletion or token POST after uncertain errors", async () => {
  const f = fixture(reply(400), reply(503), new Error("private-url"), reply(502), reply(503));
  await assert.rejects(f.api.googleAccessToken(), /authorization/);
  await assert.rejects(f.api.createPdfFile("token","parent","file"));
  await assert.rejects(f.api.createPdfFile("token","parent","file"), e => !e.message.includes("private-url"));
  await assert.rejects(f.send());
  await f.api.deleteDriveFile("token","doc");
  assert.deepEqual(f.calls.map(c=>c.method), ["POST","POST","POST","PATCH","DELETE"]);
  assert.equal(f.timers.length, 5);
  assert.equal(f.pauses.length, 0);
});

test("Drive status is checked after uncertain chunk delivery and only remaining bytes are sent", async () => {
  for (const uncertain of [reply(503), reply(429), new DOMException("timeout","TimeoutError")]) {
    const f = fixture(begin(), uncertain, reply(502), ack(4), Response.json(metadata));
    assert.deepEqual(await f.send(), metadata);
    assert.deepEqual(f.ranges(), ["bytes 0-7/8","bytes */8","bytes */8","bytes 4-7/8"]);
    assert.deepEqual(f.calls[4].body, pdf.slice(4));
    assert.equal(f.calls[2].body, undefined);
    assert.ok(f.timers.every(ms => ms > 0 && ms <= 20000));
  }
});

test("Drive confirms a completed final chunk without a second upload after a lost acknowledgement", async () => {
  const f = fixture(begin(), new TypeError("offline"), reply(200), Response.json(metadata));
  assert.deepEqual(await f.send(), metadata);
  assert.deepEqual(f.ranges().slice(0,2), ["bytes 0-7/8", "bytes */8"]);
  assert.match(f.calls[3].url, /files\/doc\?/);
  assert.equal(f.calls.length, 4);
});

test("Drive rejects unconfirmed ranges, permanent errors and expired sessions", async () => {
  for (const error of [reply(308,{Range:"invalid"}), ack(9), reply(404), reply(401)]) {
    const f = fixture(begin(), error);
    await assert.rejects(f.send());
    assert.equal(f.calls.length, 2);
  }
  const f = fixture(begin(), ack(4), ack(3));
  await assert.rejects(f.send(), /range/);
  assert.deepEqual(f.ranges(), ["bytes 0-7/8", "bytes 4-7/8"]);
});

test("Drive limits repeated 308s with no progress and trickles of tiny advances", async () => {
  for (const [steps,count] of [[[ack(0),ack(0),ack(0)],3], [[ack(3),ack(3),ack(3),ack(3)],4],
    [Array.from({length:7},(_,i)=>ack(i+1)),7]]) {
    const f = fixture(begin(), ...steps);
    await assert.rejects(f.send());
    assert.equal(f.calls.length, count + 1);
  }
});

test("Drive still sends multi-chunk PDFs and verifies folder, size and prefix", async () => {
  const chunk = 4 * 1024 * 1024;
  const f = fixture(begin(), ack(chunk), Response.json({id:"doc"}), Response.json(metadata),
    new Response(pdf.slice(0,5),{status:206}));
  assert.equal((await f.send(new Uint8Array(chunk + 5))).id, "doc");
  assert.deepEqual(f.ranges(), ["bytes 0-4194303/4194309","bytes 4194304-4194308/4194309"]);
  assert.deepEqual(await f.api.verifyPdfFile("token","doc","folder",8), metadata);
  assert.equal(f.calls.at(-1).headers.get("Range"),"bytes=0-4");
});
