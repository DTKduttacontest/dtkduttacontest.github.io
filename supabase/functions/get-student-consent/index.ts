import { corsHeaders, error, optionsResponse } from "../_shared/http.ts";
import { requirePortalUser } from "../_shared/portal.ts";

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return optionsResponse();
  if (request.method !== "GET") return error("Method not allowed.", 405);
  try {
    const { profile, admin } = await requirePortalUser(request);
    const id = new URL(request.url).searchParams.get("request_id") || "";
    const { data: row, error: lookupError } = await admin.from("student_consent_requests")
      .select("student_id,storage_path,status").eq("id", id).maybeSingle();
    if (lookupError || !row || !["pending", "approved", "changes_requested"].includes(row.status)) return error("Consent form not found.", 404);
    if (!["mentor", "admin"].includes(profile.role) && !(profile.role === "student" && row.student_id === profile.id)) {
      return error("You cannot open this consent form.", 403);
    }
    const { data: file, error: downloadError } = await admin.storage.from("parent-consents").download(row.storage_path);
    if (downloadError || !file) throw new Error("This consent form could not be opened.");
    const headers = new Headers(corsHeaders);
    headers.set("Content-Type", "application/pdf");
    headers.set("Content-Disposition", 'inline; filename="parent-consent.pdf"');
    headers.set("Cache-Control", "private, no-store");
    return new Response(file, { status: 200, headers });
  } catch (caught) {
    return error(caught instanceof Error ? caught.message : "Consent form could not be opened.", 400);
  }
});
