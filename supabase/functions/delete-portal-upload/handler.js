import { hasStaffSession, staffSessionMessage } from "../_shared/staff-mfa.js";
// Only the server resolves an Auth user and row ID to a specific uploaded PDF.
// SQL re-checks the uploader, role and current version under lock before detach.
const headers = {
  "Access-Control-Allow-Origin": "https://dtkduttacontest.github.io",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-api-version",
  "Cache-Control": "no-store",
  "Vary": "Origin",
};
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const driveId = /^[A-Za-z0-9_-]{1,256}$/;
const reply = (body, status = 200) => Response.json(body, { headers, status });
const success = () => reply({ ok: true });
const pending = () => reply({
  ok: false, pending: true,
  message: "The PDF is hidden in the portal. Retry to finish moving it to Drive trash.",
});
class Failure extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const invalid = () => new Failure(400, "Choose a submission or workbook PDF.");
const conflict = () => new Failure(409, "This upload has changed or is still in progress. Refresh and check the PDF.");
const unavailable = () => new Failure(503, "The request could not be confirmed. Refresh the portal and try again.");

async function accessToken(http, env) {
  const client_id = env("GOOGLE_CLIENT_ID");
  const client_secret = env("GOOGLE_CLIENT_SECRET");
  const refresh_token = env("GOOGLE_REFRESH_TOKEN");
  if (!client_id || !client_secret || !refresh_token) throw unavailable();
  const res = await http("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({ client_id, client_secret, refresh_token, grant_type: "refresh_token" }),
    signal: AbortSignal.timeout(10000), redirect: "error",
  });
  if (!res.ok) throw unavailable();
  const token = (await res.json()).access_token;
  if (typeof token !== "string" || !token) throw unavailable();
  return token;
}

async function checkDriveFile(http, token, item) {
  const url = "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(item.fileId);
  const auth = { Authorization: "Bearer " + token };
  const res = await http(url + "?fields=id,mimeType,parents,size,trashed,capabilities(canTrash)", {
    method: "GET", headers: auth, signal: AbortSignal.timeout(12000), redirect: "error",
  });
  if (!res.ok) throw unavailable();
  const file = await res.json();
  if (file.id !== item.fileId || file.mimeType !== "application/pdf" ||
      !Array.isArray(file.parents) || file.parents.length !== 1 || file.parents[0] !== item.folderId ||
      Number(file.size) !== item.size || typeof file.trashed !== "boolean") {
    throw new Failure(409, "The Drive file does not match this PDF. No file was moved.");
  }
  if (file.trashed) return async () => {};
  if (file.capabilities?.canTrash !== true) throw unavailable();
  return async () => {
    // Never delete a folder, purge a Drive item, or remove the related submission.
    const patch = await http(url + "?fields=id,trashed", {
      method: "PATCH", headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ trashed: true }),
      signal: AbortSignal.timeout(12000), redirect: "error",
    });
    if (!patch.ok) throw unavailable();
    const result = await patch.json();
    if (result.id !== item.fileId || result.trashed !== true) throw unavailable();
  };
}

export async function handle(req, db, http = fetch, env = name => Deno.env.get(name)) {
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return reply({ error: "POST required." }, 405);
  let detached = false;
  try {
    const jwt = req.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
    const auth = jwt && await db.auth.getUser(jwt);
    const actor = auth?.data?.user?.id;
    if (!actor || auth.error) throw new Failure(401, "Sign in again to continue.");
    if (Number(req.headers.get("content-length") || 0) > 1024) throw invalid();
    const payload = await req.json().catch(() => null);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw invalid();
    const { kind, id, current } = payload;
    if (!["workbook", "submission"].includes(kind) || typeof id !== "string" || !uuid.test(id) ||
        Object.keys(payload).some(key => !["kind", "id", "current"].includes(key)) ||
        (kind === "workbook" ? typeof current !== "boolean" : current !== undefined)) throw invalid();

    // The removal RPC accepts only a student's own submission or a staff
    // member's own workbook. Verify the caller before requesting that check.
    if (kind === "workbook" && !(await hasStaffSession(db.auth, jwt, actor))) {
      throw new Failure(403, staffSessionMessage);
    }

    async function rpc(operation, item) {
      const { data, error } = await db.rpc("portal_upload_removal", {
        upload_kind: kind, upload_id: id, actor, expected_current: current ?? null, operation,
        expected_file: item?.fileId ?? null, expected_folder: item?.folderId ?? null,
      });
      if (error) {
        if (["P0002", "42501"].includes(error.code)) {
          throw new Failure(404, "This upload was not found in your account.");
        }
        if (["40001", "23505"].includes(error.code)) throw conflict();
        throw unavailable();
      }
      if (!data?.state) throw unavailable();
      return data;
    }
    const item = await rpc("inspect");
    if (item.state === "done") return success();
    detached = item.state === "pending";
    if ((!detached && item.state !== "active") ||
        typeof item.fileId !== "string" || !driveId.test(item.fileId) ||
        typeof item.folderId !== "string" || !driveId.test(item.folderId) ||
        item.fileId === item.folderId || !Number.isSafeInteger(item.size) || item.size < 1) throw conflict();

    // Verify the PDF first. Then atomically unlink it and promote a fallback
    // if needed. Only then may the matching Drive PDF be moved to trash.
    const trash = await checkDriveFile(http, await accessToken(http, env), item);
    const claim = await rpc("detach", item);
    if (claim.state === "done") return success();
    if (claim.state !== "pending") throw unavailable();
    detached = true;
    await trash();
    const result = await rpc("finish", item);
    return result.state === "done" ? success() : pending();
  } catch (err) {
    if (detached) return pending();
    const failure = err instanceof Failure ? err : unavailable();
    return reply({ error: failure.message }, failure.status);
  }
}
