import { error, json, optionsResponse, requestJson } from "../_shared/http.ts";
import { cleanFilename, requirePortalUser } from "../_shared/portal.ts";

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return optionsResponse();
  if (request.method !== "POST") return error("Method not allowed.", 405);
  try {
    const { profile, admin } = await requirePortalUser(request);
    if (profile.role !== "student" || profile.class_level !== 8 || !["pending", "changes_requested"].includes(profile.consent_status)) return error("This account does not need this consent upload.", 403);
    const body = await requestJson(request) as Record<string, unknown>;
    const size = Number(body.byte_size);
    const mime = String(body.mime_type || "");
    if (!Number.isSafeInteger(size) || size < 1 || size > 10 * 1024 * 1024) return error("Choose a PDF no larger than 10 MB.");
    if (mime && mime !== "application/pdf") return error("Please upload a PDF.");
    const id = crypto.randomUUID();
    const { data, error: startError } = await admin.rpc("start_parent_consent", {
      target_student: profile.id, request_id: id, filename: cleanFilename(body.original_filename), size_bytes: size,
    }).single();
    if (startError || !data) throw new Error("Could not start this upload. If a form is already awaiting review, please wait for the mentor.");
    // A superseded incomplete upload is never used for a decision. Remove its file if present.
    const { data: old } = await admin.from("student_consent_requests").select("storage_path").eq("student_id", profile.id).eq("status", "superseded");
    if (old?.length) await admin.storage.from("parent-consents").remove(old.map((x: { storage_path: string }) => x.storage_path));
    return json({ request_id: data.id, storage_path: data.storage_path });
  } catch (caught) {
    return error(caught instanceof Error ? caught.message : "Could not start the upload.", 400);
  }
});
