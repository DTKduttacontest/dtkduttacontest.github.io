import { error, json, optionsResponse } from "../_shared/http.ts";
import { requirePortalUser, requireStaff } from "../_shared/portal.ts";

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return optionsResponse();
  if (request.method !== "POST") return error("Method not allowed.", 405);
  try {
    const { profile, admin } = await requirePortalUser(request);
    requireStaff(profile);
    const { data, error: lookupError } = await admin.from("student_consent_requests")
      .select("id,student_id,status,created_at,submitted_at,review_note,profile:profiles!student_consent_requests_student_id_fkey!inner(display_name,school,class_level,section)")
      .eq("status", "pending").eq("profile.class_level", 8).order("submitted_at", { ascending: true }).limit(200);
    if (lookupError) throw new Error("Could not load consent requests.");
    return json({ requests: data || [] });
  } catch (caught) {
    return error(caught instanceof Error ? caught.message : "Could not load consent requests.", 400);
  }
});
