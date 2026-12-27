# Class 8 workbook studio

Open /portal/?workbook=studio with an approved mentor or administrator account. Administrators use Manage all for the super mentor tasks and My workbooks to make their own proposals.

## Finding and removing a file

Select a workbook in the list or use the workbook picker on a phone. Current task shows the next action and any deadline. Schedule contains the student dates, handoff timeline and school calendar. Check the subject, chapter and filename in the confirmation before uploading.

Open Files, locate your upload, and choose Delete file. Confirm the subject and filename. Deleting the latest upload reopens the step for a replacement. Withdrawing an older upload keeps later work and the booked dates. Peer reviewers can use Peer reviews → My review uploads to remove an attachment. Written feedback stays with the review.

On the main portal, open the subject and expand Manage my PDFs. Students can remove their own submissions and staff can remove workbook PDFs they uploaded. If the current workbook is removed, the newest remaining version becomes current. The portal keeps submission dates and comments. It moves individual PDFs to Drive trash and leaves shared folders intact.

## Handoffs

Each subject can have one workbook, including approved work. History and Civics share a reservation. The calendar uses a different colour for each subject and lists the chapter and dates alongside it. Student dates cannot overlap across subjects.

Class dates are estimates for 2027–28. A workbook starts after the last class, skipping Sunday as a start day. A vacation can be used for workbook tasks. If an exam interrupts either week, the complete period moves past the exam. The two durations are checked independently. A period extending beyond 31 January is unavailable. Only recorded textbook pages appear. A known first page can be shown even when the last page is unknown.

Use portal/workbook-calendar.js for teaching dates and breaks. Run `node tests/calendar.test.mjs --write-slots` to refresh the server’s allowed dates after changing the school calendar. Check any existing bookings before publishing a new calendar.

## Changing a proposal

Open My workbooks, choose the workbook and select Edit proposal. Changing the topic, description, chapter, student duration or return target keeps existing files unless the proposer confirms a restart. Switching subject ends previous peer access. Dates and subject change together, so a conflict leaves the original reservation intact.

Request another questionnaire lets the proposer explain what should change. After later stages this action is labelled Start over. It keeps the proposal and dates, clears the old documents and reviews, and returns the task to the super mentor. Under Files → Manage proposal, reopening a response keeps the document it answers and its original deadline. All later work is removed on confirmation. Delete proposal releases the subject and the dates. Download any files you want to keep before confirming removal.

## Preparing the workbook

The super mentor copies the questionnaire prompt into ChatGPT and returns the questionnaire to the portal. The mentor's one to four week return target starts when the questionnaire arrives. The super mentor uses the completed answers with Claude outside the portal, then uploads the first draft. Two rounds of mentor feedback lead to a final draft. The mentor can approve or request further changes. Only explicit approval finishes the workflow. Student publication is a separate action.

Schedule shows the dates in Indian Standard Time. Allow the chosen 1–4 weeks for the questionnaire, 7 days for Draft 1, 4 days for Draft 2, and 2 days for the final review or each corrected final draft. Count calendar days from the actual delivery of each document. A missed date does not close a task. Student dates are independent of these deadlines.

## Peer reviews

Approved mentors can open Peer reviews and select Join review for another active workbook. The directory shows the subject, chapter and student dates. The owner handles requests under My workbooks → Peer reviews. Approved reviewers see the topic. They can comment on the blank questionnaire while the owner is filling it out, then review the latest draft and revisions. The owner’s completed answers and personal messages stay private.

Reviewers share the owner’s deadline. They can send written feedback or attach a marked-up document. Feedback is visible to its author, the workbook owner and the super mentor. Only the owner can submit answers and official reviews or approve the workbook.

Each approved reviewer gets a separate email when the super mentor releases a questionnaire, draft, final draft or correction. If they join during an open task, they receive its notice on approval. The link opens their Peer reviews section for that workbook. Friday reminders stop separately for each reviewer when they give feedback on the current version. The owner’s response closes reminders for the whole team. Leaving the review or losing access stops that reviewer’s notifications.

Deleting a prompt or message hides its portal copy. Deleting the entire project also releases dates, cancels pending mail and queues the private documents for removal. It cannot recall email already sent.

## Backend

When upgrading an existing installation, deploy the reviewer-aware workbook-studio worker before applying studio_peer_notifications. Older workers assume every queue entry goes to the lead designer.

Apply the studio migrations in order, including studio_peer_reviews, studio_proposal_changes and uploader_file_controls. Deploy delete-portal-upload and get-drive-pdf with gateway JWT verification enabled. Deploy supabase/functions/workbook-studio with gateway JWT verification disabled for this function only. It validates portal JWTs using Auth and checks roles and ownership against profiles. The internal worker uses one-time database tickets. Direct browser access to tables and files is disabled.

Ready messages are queued on handoff. The reminder job runs at 22:00 UTC on Fridays, fixed 5 pm EST throughout the year. It checks for an open mentor task. A five-minute worker retries outstanding deliveries. Responses cancel pending mail for that task. Each recipient’s address comes from their own verified account. The worker and single-use callback recheck outstanding reviews against studio_peer_tasks. The super mentor’s private notes go only to the lead designer.

The dedicated workbook-mail Apps Script runs as the contest account. Set its /exec address in the private studio_relay configuration after deploying the script. Only a server-issued delivery ticket is accepted. The script claims it once within 90 seconds using the fixed studio endpoint. The portal verifies the task and recipient again before returning a letter. A provider check asks for quota only. No mail is sent by this check.

When no relay is configured, use a sender authorised for the contest. For Gmail, enable the Gmail API and set WORKBOOK_GOOGLE_REFRESH_TOKEN with offline gmail.send consent for the existing Google OAuth client. Leave the Drive credential unchanged. Alternatively configure RESEND_API_KEY and WORKBOOK_FROM_EMAIL for a verified sender. Keep credentials in Edge Function secrets only. The existing approval-code relay is independent.

Check the configured sender without sending a message. Run the first statement in the Supabase SQL editor, then run the second after the worker responds.

```sql
select private.studio_dispatch(true);
select provider, checked_at from public.studio_health;
```

The studio shows a paused notice while there is no sender. A configured provider indicates that its credentials are available. Check actual delivery status in the super mentor's messages after a real handoff.

Run the offline tests with Node 24 from the repository root.

```sh
node --test tests/*.test.mjs
```
