import { error, json, optionsResponse, requestJson } from "../_shared/http.ts";
import { requirePortalUser } from "../_shared/portal.ts";

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return optionsResponse();
  if (request.method !== "POST") return error("Method not allowed.", 405);
  try {
    const { profile, admin } = await requirePortalUser(request);
    if (profile.role !== "student" || profile.class_level !== 8 || !["pending", "changes_requested"].includes(profile.consent_status)) return error("Student approval is not pending.", 403);
    const body = await requestJson(request) as Record<string, unknown>;
    const id = String(body.request_id || "");
    const { data: row, error: lookupError } = await admin.from("student_consent_requests").select("*").eq("id", id).eq("student_id", profile.id).eq("status", "uploading").maybeSingle();
    if (lookupError || !row) return error("That upload is no longer active. Please try again.", 404);
    const { data: file, error: downloadError } = await admin.storage.from("parent-consents").download(row.storage_path);
    if (downloadError || !file) return error("The PDF did not finish uploading. Please try again.", 400);
    const header = new TextDecoder().decode(await file.slice(0, 5).arrayBuffer());
    if (file.size !== row.byte_size || header !== "%PDF-") {
      await admin.storage.from("parent-consents").remove([row.storage_path]);
      return error("Please upload a complete, valid PDF file.", 400);
    }
    // The database serializes this transition with replacement and review.
    // A validated file can only be finalized while its exact request is active.
    const { data: saved, error: saveError } = await admin.rpc("finish_parent_consent", {
      target_request: row.id, target_student: profile.id,
    }).single();
    if (saveError || !saved) return error("This upload was replaced. Please try again.", 409);
    return json({ submitted: true });
  } catch (caught) {
    return error(caught instanceof Error ? caught.message : "Could not complete the upload.", 400);
  }
});
