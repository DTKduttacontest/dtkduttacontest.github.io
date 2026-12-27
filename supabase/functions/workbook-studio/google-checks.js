// Runs only inside a consumed diagnostic ticket. Read metadata for the two
// existing contest folders. Never create a file, send a letter or persist tokens.
const roots = ["google_drive_submissions_root_id", "google_drive_workbooks_root_id"];

async function drive(db, http, env) {
  const client_id = env("GOOGLE_CLIENT_ID"), client_secret = env("GOOGLE_CLIENT_SECRET");
  const refresh_token = env("GOOGLE_REFRESH_TOKEN");
  if (!client_id || !client_secret || !refresh_token) return "configuration";
  const result = await db.from("portal_settings").select("setting_key,setting_value").in("setting_key", roots);
  if (result.error) return "unavailable";
  const ids = roots.map(key => result.data?.find(row => row.setting_key === key)?.setting_value);
  if (new Set(ids).size !== 2 || ids.some(id => !id || !/^[\w-]{1,256}$/.test(id))) return "folders";
  const token = await http("https://oauth2.googleapis.com/token", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
    body: new URLSearchParams({client_id, client_secret, refresh_token, grant_type:"refresh_token"}),
  });
  const auth = await token.json();
  if (!token.ok || !auth.access_token) {
    if (auth.error === "invalid_grant") return "reauthorize";
    if (auth.error === "invalid_client") return "configuration";
    return "unavailable";
  }
  const checked = await Promise.all(ids.map(async id => {
    const response = await http(`https://www.googleapis.com/drive/v3/files/${id}?fields=mimeType,trashed,capabilities(canAddChildren)`, {
      method:"GET", headers: {Authorization: "Bearer " + auth.access_token},
      signal: AbortSignal.timeout(8000), redirect: "error",
    });
    if (response.status === 403 || response.status === 404) return "folders";
    if (!response.ok) return "unavailable";
    const folder = await response.json();
    return folder.mimeType === "application/vnd.google-apps.folder" && folder.trashed === false &&
      folder.capabilities?.canAddChildren === true ? "ready" : "folders";
  }));
  return checked.find(status => status !== "ready") || "ready";
}

async function approvalEndpoint(http, env) {
  const url = env("GOOGLE_APPS_SCRIPT_MAIL_RELAY_URL");
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]{12,250}\/exec$/.test(url || "")) return "configuration";
  // This is only a reachability check. A GET cannot prove actual delivery.
  const response = await http(url, {method:"GET", signal: AbortSignal.timeout(10000)});
  if (!response.ok) return "unavailable";
  const data = await response.json();
  return data.ok === true && data.service === "dtk-mentor-mail-relay" ? "reachable" : "unconfirmed";
}

export async function checkGoogle(db, http = fetch, env = key => globalThis.Deno?.env.get(key)) {
  const [drive_status, approval_status] = await Promise.all([
    drive(db, http, env).catch(() => "unavailable"),
    approvalEndpoint(http, env).catch(() => "unavailable"),
  ]);
  return {drive_status, approval_status, google_checked_at: new Date().toISOString()};
}
