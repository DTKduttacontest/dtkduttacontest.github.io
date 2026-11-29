// Temporary, admin-only credential exchange. Remove or disable after use.
import { createClient } from "npm:@supabase/supabase-js@2.112.2";

const ORIGIN = "https://dtkduttacontest.github.io";
const REDIRECT = "http://127.0.0.1:53682/oauth2callback";
const ACCOUNT = "dtkduttacontest@gmail.com";
const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const headers = {
  "Access-Control-Allow-Origin": ORIGIN,
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store, private",
  "Pragma": "no-cache",
  "Vary": "Origin",
  "X-Content-Type-Options": "nosniff",
};
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers });
const fail = (status: number, message: string) => reply(status, { error: message });

Deno.serve(async (request: Request) => {
  if (request.headers.get("Origin") !== ORIGIN) return fail(403, "This request is not permitted.");
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return fail(405, "Method not allowed.");
  try {
    const bearer = request.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!bearer) return fail(401, "Administrator sign-in is required.");
    const url = Deno.env.get("SUPABASE_URL") || "";
    const anon = Deno.env.get("SUPABASE_ANON_KEY") || "";
    const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    const clientId = Deno.env.get("GOOGLE_CLIENT_ID") || "";
    const clientSecret = Deno.env.get("GOOGLE_CLIENT_SECRET") || "";
    if (!url || !anon || !service || !clientId || !clientSecret) return fail(503, "The reconnect service is not configured.");
    const userClient = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: authData, error: authError } = await userClient.auth.getUser(bearer);
    const user = authData?.user;
    if (authError || !user || user.email?.toLowerCase() !== ACCOUNT || !user.email_confirmed_at) return fail(403, "Verified contest administrator access is required.");
    const privileged = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: profile, error: profileError } = await privileged.from("profiles").select("role").eq("id", user.id).maybeSingle();
    if (profileError || profile?.role !== "admin") return fail(403, "Verified contest administrator access is required.");
    let body: Record<string, unknown>;
    try { body = await request.json(); } catch { return fail(400, "Invalid request."); }
    if (body.action === "begin") return reply(200, { client_id: clientId, redirect_uri: REDIRECT });
    if (body.action !== "exchange") return fail(400, "Invalid request.");
    const code = typeof body.code === "string" ? body.code : "";
    const verifier = typeof body.verifier === "string" ? body.verifier : "";
    if (!/^[^\x00-\x1f\x7f]{20,2048}$/.test(code) || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return fail(400, "Invalid authorization request. Start again.");
    const exchange = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code, code_verifier: verifier, redirect_uri: REDIRECT, grant_type: "authorization_code" }),
    });
    if (!exchange.ok) return fail(400, "Google could not complete the authorization. Start again.");
    const tokens = await exchange.json();
    if (typeof tokens.refresh_token !== "string" || !tokens.refresh_token || typeof tokens.access_token !== "string") return fail(400, "Google did not return a replacement credential. Start again.");
    if (tokens.refresh_token_expires_in != null) return fail(400, "Google returned a time-limited credential; it was not installed.");
    if (!String(tokens.scope || "").split(/\s+/).includes(DRIVE_SCOPE)) return fail(400, "Google did not grant the required Drive permission.");
    // Test the replacement by using it; keep the current credential untouched.
    const refresh = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: tokens.refresh_token, grant_type: "refresh_token" }),
    });
    if (!refresh.ok) return fail(400, "The replacement credential could not be verified; the current connection was not changed.");
    const fresh = await refresh.json();
    if (typeof fresh.access_token !== "string") return fail(400, "The replacement credential could not be verified; the current connection was not changed.");
    const about = await fetch("https://www.googleapis.com/drive/v3/about?fields=user%28emailAddress%29", {
      headers: { Authorization: `Bearer ${fresh.access_token}` },
    });
    if (!about.ok) return fail(400, "The Google Drive account could not be verified; the current connection was not changed.");
    const account = await about.json();
    if (String(account?.user?.emailAddress || "").toLowerCase() !== ACCOUNT) return fail(403, "This is not the contest Google Drive account. Start again with the contest account.");
    // The Drive per-file grant must also cover a current workbook already in use.
    const { data: existing, error: workbookError } = await privileged.from("workbook_versions")
      .select("drive_file_id").eq("is_current", true).not("drive_file_id", "is", null).limit(1).maybeSingle();
    if (workbookError || !existing?.drive_file_id || typeof existing.drive_file_id !== "string") {
      return fail(400, "No current workbook was available to verify. The current connection was not changed.");
    }
    const existingFile = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(existing.drive_file_id)}?alt=media`, {
      headers: { Authorization: `Bearer ${fresh.access_token}`, Range: "bytes=0-4" },
    });
    // Do not download an entire PDF if the server ignores the range request.
    const contentRange = existingFile.headers.get("content-range") || "";
    if (existingFile.status !== 206 || !/^bytes 0-4\/\d+$/i.test(contentRange) || !existingFile.body) {
      await existingFile.body?.cancel();
      return fail(400, "The replacement could not be verified against an existing workbook. The current connection was not changed.");
    }
    const reader = existingFile.body.getReader();
    let prefix = new Uint8Array(0);
    try {
      while (prefix.length < 5) {
        const part = await reader.read();
        if (part.done) break;
        const add = part.value.subarray(0, 5 - prefix.length);
        const combined = new Uint8Array(prefix.length + add.length); combined.set(prefix); combined.set(add, prefix.length); prefix = combined;
      }
    } finally { await reader.cancel(); }
    if (new TextDecoder().decode(prefix) !== "%PDF-") {
      return fail(400, "The replacement could not read the existing workbook. The current connection was not changed.");
    }
    return reply(200, { refresh_token: tokens.refresh_token });
  } catch {
    // Never log request bodies, auth codes, tokens, or provider responses.
    return fail(500, "The connection could not be completed. Start again.");
  }
});
