import { error, json, optionsResponse, requestJson } from "../_shared/http.ts";
import { cleanFilename, isoStamp, requirePortalUser, requireStudent, studentFolders, SUBJECT_LABELS, validatePdfRequest } from "../_shared/portal.ts";

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return optionsResponse();
  if (request.method !== "POST") return error("Method not allowed.", 405);
  let createdSubmissionId: string | null = null;
  let cleanupAdmin: any = null;
  try {
    const { profile, admin } = await requirePortalUser(request);
    cleanupAdmin = admin;
    requireStudent(profile);
    const { subjectSlug, originalFilename, byteSize } = validatePdfRequest(await requestJson(request) as Record<string, unknown>);
    const folders = studentFolders(profile);
    if (!profile.drive_folder_slug) throw new Error("Your student profile is incomplete.");
    const { data: workbook, error: workbookError } = await admin.from("workbook_versions").select("id").eq("subject_slug", subjectSlug).eq("is_current", true).maybeSingle();
    if (workbookError || !workbook) throw new Error("A mentor has not uploaded the current workbook for this subject yet.");
    const driveName = `${isoStamp()}__${cleanFilename(originalFilename)}`;
    const stagingPath = `${profile.id}/${crypto.randomUUID()}.pdf`;
    const { data: submission, error: insertError } = await admin.from("submissions").insert({
      student_id: profile.id,
      subject_slug: subjectSlug,
      workbook_version_id: workbook.id,
      drive_path: `${SUBJECT_LABELS[subjectSlug]}/${folders.join("/")}/${profile.drive_folder_slug}/${driveName}`,
      original_filename: originalFilename,
      byte_size: byteSize,
      status: "uploading",
      student_display_name: profile.display_name,
      school: profile.school,
      class_level: profile.class_level,
      section: profile.section,
      staging_path: stagingPath,
    }).select("id").single();
    if (insertError?.code === "PT429") return json({queued:true,retry_after:15},202);
    // Personal limits require a deliberate retry. Only shared capacity
    // failures should enter the automatic queue.
    if (insertError && /^P410[0-4]$/.test(insertError.code)) return error(insertError.message, 429);
    if (insertError || !submission) throw new Error("The submission record could not be started.");
    createdSubmissionId = submission.id;
    return json({ submission_id: submission.id, staging_path: stagingPath });
  } catch (caught) {
    if (createdSubmissionId && cleanupAdmin) {
      try { await cleanupAdmin.from("submissions").delete().eq("id", createdSubmissionId); } catch { /* orphan cleanup is best effort */ }
    }
    return error(caught instanceof Error ? caught.message : "The submission could not be started.", 400);
  }
});
