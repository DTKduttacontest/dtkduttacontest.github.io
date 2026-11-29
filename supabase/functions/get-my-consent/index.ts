import { error, json, optionsResponse } from "../_shared/http.ts";
import { requirePortalUser } from "../_shared/portal.ts";

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return optionsResponse();
  if (request.method !== "POST") return error("Method not allowed.", 405);
  try {
    const { profile, admin } = await requirePortalUser(request);
    if (profile.role !== "student" || profile.class_level !== 8) return error("Class 8 student access is required.", 403);
    const { data, error: lookupError } = await admin.from("student_consent_requests")
      .select("id,status,review_note,created_at").eq("student_id", profile.id)
      .neq("status", "superseded").order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (lookupError) throw new Error("Could not check your consent form.");
    return json({ request: data });
  } catch (caught) {
    return error(caught instanceof Error ? caught.message : "Could not check your consent form.", 400);
  }
});
