# Class 8 workbook studio

Open /portal/?workbook=studio with an approved mentor or administrator account. Administrators use Manage all for the super mentor tasks and My workbooks to make their own proposals.

## Handoffs

A proposal reserves a student date range across subjects. The server accepts only combinations in slots.json. Keep this file in sync with the chapter data and school breaks in portal/workbook-studio.js. The dates are 2027–28 teaching estimates. Students can work through vacations. Exams block workbook dates. The database rejects concurrent overlapping reservations.

The super mentor copies the questionnaire prompt into ChatGPT and returns the questionnaire to the portal. The mentor's one to four week return target starts when the questionnaire arrives. The super mentor uses the completed answers with Claude outside the portal, then uploads the first draft. Two rounds of mentor feedback lead to a final draft. The mentor can approve or request further changes. Only explicit approval finishes the workflow. Student publication is a separate action.

Mentor schedule shows the dates in Indian Standard Time. Allow the chosen 1–4 weeks for the questionnaire, 7 days for Draft 1, 4 days for Draft 2, and 2 days for the final review or each corrected final draft. Count calendar days from the actual delivery of each document. A missed date does not close a task. Student dates are independent of these deadlines.

## Peer reviews

Approved mentors can open Peer reviews and select Join review for another active workbook. The directory shows the subject, chapter and student dates. The owner handles requests under My workbooks → Peer reviews. Approval lets the reviewer see the topic and download the latest draft, including later revisions until they leave, lose access or the workbook is approved.

Reviewers share the owner’s deadline. They can send written feedback or attach a marked-up document while that draft is current. Feedback is visible to its author, the workbook owner and the super mentor. A peer cannot advance the workflow or give final approval. Peer requests and decisions appear in the portal. Only the owner's official tasks trigger email.

Deleting a prompt or message hides its portal copy. Deleting the entire project also releases dates, cancels pending mail and queues the private documents for removal. It cannot recall email already sent.

## Backend

Apply the studio migrations in order, including studio_peer_reviews. Deploy supabase/functions/workbook-studio with gateway JWT verification disabled for this function only. It validates portal JWTs using Auth and checks roles and ownership against profiles. The internal worker uses one-time database tickets. Direct browser access to tables and files is disabled.

Ready messages are queued on handoff. The reminder job runs at 22:00 UTC on Fridays, fixed 5 pm EST throughout the year. It checks for an open mentor task. A five-minute worker retries outstanding deliveries. Responses cancel pending mail for that task. The destination always comes from the approved owner's verified account.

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
node --test tests/studio.test.mjs
```
