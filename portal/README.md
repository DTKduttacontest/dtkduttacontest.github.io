# D.T.K. Dutta Contest portal — deployment checklist

This folder is an isolated addition to the existing GitHub Pages site. It does
not replace `index.html`, `contest.html`, `mentors.html`, or `archives.html`.
The four existing menus only gain a link to `/portal/`.

The public page is intentionally in **setup mode** until the three public
values in `portal/portal-config.js` are added:

```js
supabaseUrl: "https://YOUR-PROJECT.supabase.co",
supabaseAnonKey: "YOUR_PUBLIC_ANON_KEY",
functionsUrl: "https://YOUR-PROJECT.supabase.co/functions/v1",
```

The anon key is designed to be public. Never put a Supabase service-role key,
Google OAuth secret or refresh token, Apps Script relay secret, or approval-code
pepper in this repository or in `portal-config.js`.

## School networks

For the hosted portal, allow HTTPS to `dtkduttacontest.github.io` for the site, `nkxfrjmutoqlcqxubctr.supabase.co` for sign-in, records and file requests, and `nkxfrjmutoqlcqxubctr.storage.supabase.co` for resumable uploads. Students need access to email for confirmation and password recovery. The portal still needs an internet connection.

The login and upload scripts are served from `portal/vendor/`. PDF.js and its worker, fonts, character maps, colour profiles and decoders load from the same site when a PDF is opened. No separate JavaScript CDN needs to be allowed.

When updating a library, verify the package archive against the npm registry integrity value, keep the browser files and their licenses together in a new versioned directory, and refresh `vendor/integrity.json`. Update the script paths and integrity attributes in `index.html`, or the PDF asset directory in `pdf-reader.js`. Update the affected module URLs to avoid stale browser caches. Run `node --test tests/portal-hosting.test.mjs` from the repository root with Node 24. Check that Pages serves both PDF modules as JavaScript and that a sample PDF opens.

## Staff sign-in

Approved mentors and the super mentor use an authenticator app. Students
and pending applicants keep their existing sign-in. After a pending mentor
is approved, signing in again opens setup. Use the portal to verify before
opening private flower reviews. The public Tree stays available.

1. Open the portal, sign in with your own account and choose **Set up authenticator**.
2. Scan the QR code in your authenticator. On one phone, expand the setup
   key and choose a time-based entry. Keep the key and QR code private.
3. Enter the current six digits and choose **Finish setup**. Check that the
   workspace opens. Keep a protected backup using the app's recovery feature.
4. On a new sign-in, enter the current code. If it fails, enable automatic
   device time and try the next code. A password reset still asks for an
   enrolled authenticator.

For a lost device, use the owner's protected backup first. If that fails,
a trusted Supabase project administrator must verify the person's identity
independently through an established contact, confirm the correct account
and remove only the lost factor via Auth administration. Have the owner
secure their email and password, revoke old sessions and re-enroll promptly.
A portal role alone does not grant factor reset access. The sole super
mentor should check independent project administrator access before setup.
Never collect a QR code, key, password or authenticator code in support messages.

Keep TOTP enrollment and verification enabled in Supabase Auth. Deploy
the versioned portal assets before enforcing new session requirements.
The staff MFA migration and the server functions both check the signed
session assurance level. An authenticated profile lookup must continue
to work before verification. Run the rollback-only checks in
`tests/portal-pending-tasks.sql` as the migration owner, plus the offline
tests in `tests/*.test.mjs`, after changes to staff access.

## One-time server setup

1. Create a Supabase project and run
   `supabase/migrations/202611120001_portal_schema.sql` in its SQL editor.
2. Enable email/password sign-up and require email confirmation. The portal
   uses Supabase's confirmation link: a student opens the link in the email,
   returns to the portal, and the profile is created automatically. A custom
   email template is optional; it must preserve Supabase's confirmation URL.
3. Add `https://dtkduttacontest.github.io/portal/` as an allowed redirect URL.
   Before inviting students, check Authentication → Email → SMTP settings
   and Authentication → Hooks → Send Email. Supabase's built-in sender
   only serves project team members. Use a configured external sender for
   school addresses. Under Authentication → Rate Limits, check the hourly
   email quota and the per-IP limits for a class sharing one network. Check
   the sender's own limits too. See [Supabase Auth rate limits](https://supabase.com/docs/guides/auth/rate-limits).
   The Studio and mentor email checks do not test account email delivery.

   Run `node --test tests/auth-email.test.mjs tests/staff-mfa.test.mjs` from
   the repository root for offline checks. These tests use simulated requests
   and never send email. The one-minute countdown in the portal helps avoid
   duplicate requests. Supabase enforces the actual limits.
4. Deploy every function under `supabase/functions/`, including shared files:
   `complete-profile`, `list-mentor-approvals`, `approve-mentor`,
   `resend-mentor-approval`, `bootstrap-drive`, `start-submission-upload`,
   `finish-submission-upload`, `start-workbook-upload`,
   `finish-workbook-upload`, `mark-submission-reviewed`, and `get-drive-pdf`.
5. Set these Edge Function secrets. Supabase provides its own URL, anon key,
   and service-role key to functions; verify their names match the code if
   your project uses custom secret names.

   ```text
   SUPABASE_URL
   SUPABASE_ANON_KEY
   SUPABASE_SERVICE_ROLE_KEY
   GOOGLE_CLIENT_ID
   GOOGLE_CLIENT_SECRET
   GOOGLE_REFRESH_TOKEN
   MENTOR_APPROVER_EMAIL=dtkduttacontest@gmail.com
   APPROVAL_CODE_PEPPER=<a long random value>
   GOOGLE_APPS_SCRIPT_MAIL_RELAY_URL=<the deployed Apps Script /exec URL>
   GOOGLE_APPS_SCRIPT_MAIL_RELAY_SECRET=<the same long random value stored in Apps Script>
   ```

6. In Google Cloud, create OAuth credentials and authorize an **offline**
   Google Drive refresh token while signed in as `dtkduttacontest@gmail.com`.
   Use the narrow `drive.file` scope. Store the refresh token only as the
   `GOOGLE_REFRESH_TOKEN` Edge Function secret. The portal uses that account
   to own the private Drive files.
7. Deploy `apps-script/mentor-mail-relay/Code.gs` as a Web app owned by
   `dtkduttacontest@gmail.com`, running as that account and available to
   anyone. Set its `DTK_MAIL_RELAY_SECRET_V2` Script Property to the same
   value as `GOOGLE_APPS_SCRIPT_MAIL_RELAY_SECRET`. The separate mentor-
   approval code is sent only to that contest Gmail through this protected
   relay; ordinary student verification emails are sent through Supabase's
   configured SMTP.

## Open participation and abuse prevention

Select **Student** and choose **Independent participant** under School to register without a class or section. The account uses the same student permissions. The server keeps both fields null. Independent PDFs use the folder layout `Subject / Independent participant / Student name--short-ID`. Staff still review all submissions after approval and two-step sign-in.

Apply the open participation migration, then deploy complete-profile, start-submission-upload, finish-submission-upload and any installed portal-upload-drain worker with the matching shared modules before publishing the signup page. Enable **Authentication → Auth Hooks → Before User Created** with the Postgres function `public.portal_before_signup`. It checks the registration fields before email goes out and grants no role. The website field is a trap for simple form bots. These checks complement Auth's email and network limits. They do not prove a visitor is human.

The limits apply separately to each student, including independent participants. Allow three active slots, six starts per ten minutes, three submissions per workbook per hour, and 12 PDFs or 100 MB per rolling day. Finished uploads count even if removed. An unfinished reservation expires after two hours. Retrying the same staged file uses its existing row. A full global queue may retry automatically. An individual quota returns an explanation. Student comments are limited to five per minute, with a two-minute pause for identical feedback on one submission.

## First use

1. Add the three public Supabase values to `portal/portal-config.js` and
   publish the repository.
2. Create and verify an account using exactly
   `dtkduttacontest@gmail.com`. It becomes the only initial super-admin.
3. On the super-admin dashboard, select **Connect Google Drive folders**.
   This creates (or reuses) two private folders in that Gmail account:

   ```text
   DTK Dutta Contest Workbooks
   DTK Dutta Contest Submissions
   ```

   Their IDs are stored server-side; no folder ID needs to be copied into the
   web page or exposed to students.
4. Upload each blank workbook from its subject workspace. The portal currently
   contains no workbook PDFs, so the super-admin or an approved mentor uploads
   the Physics and History versions when ready.
5. New mentors verify their own email, then remain pending until the signed-in
   super-admin enters the separate eight-digit code delivered to the contest
   Gmail. Students never receive that approval code.

## What the portal protects

- Student PDFs can only be uploaded as PDFs of 25 MB or smaller. The server
  checks the final Drive file's parent folder, size, MIME type, and `%PDF-`
  signature before recording the submission time.
- Student files are placed under:
  `Subject / School / Class / Section / Student name--short-ID`.
- Student submissions remain private. A student can view only their own PDFs;
  active mentors can view all submissions; students see only a subject's
  current workbook.
- Student email addresses stay in Supabase Auth and are not stored in the
  browser-readable profile table. The super-admin sees a mentor applicant's
  email only in the approval screen.

Before going live, test with one student account and one mentor account:
verify sign-up, mentor approval, Drive setup, a PDF upload, a comment, PDF
viewing permissions, and workbook replacement.

## Tree of Inquiry reviews

The portal's approved mentor dashboard includes **Flower reviews**. The link opens
`/tree-of-inquiry/?review=1` in the existing portal session. Only an approved
mentor can open private notes or save a decision. Submission review and flower review
have different permissions. Student, pending and admin-only profiles cannot
review flowers.

On a new installation apply the portal schema and the flower review,
reading-list, comment visibility and fallen flower migrations in version order. Visitors
read the `flower_statuses` projection and request `flower_comments` for the
selected flower. Neither returns private notes. Keep the schemas `private` and `flower_access`
outside the exposed API schemas. The contest reading list starts with 34
accepted flowers and no individual reviewer or claimed review date. Their
history shows the import date. A later mentor review supersedes the prior
decision. The other 1,000 questions start unreviewed.

- Pink marks questions awaiting review. Yellow marks approved questions.
- A rejected flower lands on the ground. Visitors see only a short message.
  The question and comments stay hidden. Rejection notes are always private. The published research metadata is
  still in the static HTML. Keep confidential material out of the HTML.
- A mentor can reopen the question from the Rejected list. The earlier
  decisions remain in the review history. If two people submit decisions at
  once, the second mentor needs to review the change and choose again.
- Each new review defaults to a private comment. Sharing publishes the
  comment with the author’s display name and date, while the flower is on the tree.
  Reopening restores earlier shared notes from non-rejection reviews. My comments lists flowers with a comment by the signed-in mentor.
  Edit a comment in Review history to change its text or visibility without
  changing the decision. Superseded text stays in a private audit table.
  Comments on student workbooks remain separate.
- Browser dictation can use a remote speech service. Keep student details out
  of notes. A mentor can type or use device dictation when the browser cannot
  access speech recognition.

To add or change questions, update the HTML and add a migration for their
catalogue keys. Keep the original numeric ID. Use a new key when content
changes so the revised question starts pink. The suffix is the first 16 hex
digits of SHA-256 over UTF-8 compact JSON for the ordered array of DOI or
source URL, title, question, synopsis, author, year and journal. Preserve the
existing 1,034 keys. Those used an additional local suggestion after the
synopsis. Removing that optional field does not change a question's identity.
Retire superseded keys by setting their catalogue entry inactive.

From the repository root, run `node _tests/check-tree.cjs`,
`node _tests/check-dictation.cjs` and `node _tests/check-adapter.cjs`.
The isolated database test in `_tests/check-flower-db.mjs` uses PGlite and
requires the three SQL file paths above. It creates no real accounts.

Run `_tests/check-flower-comments.mjs` with the same three SQL paths followed by the visibility and fallen flower migrations. The UI test in `_tests/check-comment-ui.cjs` runs locally with Playwright and mocked data.
