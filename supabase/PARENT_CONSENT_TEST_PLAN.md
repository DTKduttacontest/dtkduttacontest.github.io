# Parent consent: integration checks

Run these checks on an isolated Supabase test project with dummy data before any deployment. Do not use real children’s documents for testing.

1. Create an existing student before applying the migration. After applying it, check their status is `legacy` and they can still open a workbook and upload a submission. They must not appear as consent-approved in any review history.
2. Register a new, email-verified Class 8 student. Their status must be `pending`. With their own session, try the direct database endpoints, PDF endpoint, start/finish submission endpoints, and comment insertion. None should allow workbook access or submitted work until a mentor approves.
3. Upload a valid test PDF as that student. A different student, a pending mentor, and an anonymous user must not be able to read it, replace it, approve it, or upload to its allocated path. A mentor can open it; only that student's own session and active mentors/admins can open its protected endpoint.
4. Try upload of a non-PDF with a PDF name, a file exceeding 10 MiB, a size mismatch, and an abandoned upload. These must not enter the mentor review queue. Retry after a failed upload should work.
5. Have a mentor request changes with a message. The student should see the message, remain blocked from workbooks and be able to submit a replacement. The old file must not be reviewed in place of the replacement.
6. Have a mentor approve the current form. Verify the correct student becomes approved and can submit and see workbooks, while other students remain blocked. Competing reviews should result in only one decision and a matching audit event.
7. Race start, finish and review for the same student using separate database sessions, repeating with each operation first. In particular, pause a finish after file validation, begin a replacement, then resume finishing; repeat with finish winning the lock first. Check that one active upload or pending form exists at most, superseded forms cannot finalize, and only the exact validated form is reviewable. Confirm students cannot call the finish RPC directly.
8. Verify consent PDFs are in a private bucket, have no public URL, are excluded from workbook/submission listings, and cannot be fetched or changed through storage APIs by unauthorized sessions.
9. Confirm no existing mentor/admin permissions or student submissions are altered. Test the website on mobile and desktop with a test student and mentor, and check live Drive PDF viewing separately.
10. Register a new Class 9 student: confirm they retain the existing workbook, submission and comment access even though their consent status is `pending`. The Class 8 form must not be shown, and direct Class 8 consent upload, completion and approval attempts must fail. No record may imply Class 9 consent was provided or approved. Test an existing Class 9 account too.

The printed parent signature and mentor review are evidence of consent; they do not on their own establish identity or legal compliance.
