import { error, json, optionsResponse, requestJson } from "../_shared/http.ts";
import { requirePortalUser, requireStaff } from "../_shared/portal.ts";

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return optionsResponse();
  if (request.method !== "POST") return error("Method not allowed.", 405);
  try {
    const { profile, admin } = await requirePortalUser(request);
    requireStaff(profile);
    const body = await requestJson(request) as Record<string, unknown>;
    const requestId = String(body.request_id || "");
    const decision = String(body.decision || "");
    const note = String(body.note || "").trim();
    if (!requestId || !["approved", "changes_requested"].includes(decision)) return error("Choose a valid review decision.");
    if (note.length > 1000) return error("Please keep the review note below 1,000 characters.");
    if (decision === "changes_requested" && !note) return error("Please explain what the student needs to change.");
    const { data, error: reviewError } = await admin.rpc("review_parent_consent", {
      target_request: requestId, reviewer: profile.id, decision, note,
    }).single();
    if (reviewError || !data) return error("This request could not be reviewed. It may already have been reviewed.", 409);
    return json({ status: data.status });
  } catch (caught) {
    return error(caught instanceof Error ? caught.message : "Review failed.", 400);
  }
});
