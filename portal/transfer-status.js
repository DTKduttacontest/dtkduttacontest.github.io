// Pending records come from the signed-in uploader's restricted database
// view. The browser never needs a storage path, OAuth token or backup copy.
function recoveryReport(backup, now) {
  const hour = 3600000;
  const timestamp = value => {
    const time = typeof value === "string" ? Date.parse(value) : NaN;
    return Number.isFinite(time) && time <= now + 5 * 60000 ? new Date(time).toISOString() : null;
  };
  const complete = timestamp(backup?.last_complete);
  const checked = timestamp(backup?.last_check);
  const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
  const total = count(backup?.total), verified = count(backup?.verified);
  const files = total === null || verified === null ? "Count unavailable" : `${verified} of ${total}`;
  const issues = [];
  let status;
  switch (backup?.status) {
    case "running":
      if (!checked || now - Date.parse(checked) > 2 * hour) {
        status = "Possibly interrupted";
        issues.push("The backup stopped reporting progress. Check the scheduled job.");
      } else status = "In progress";
      break;
    case "complete":
      status = "Complete";
      if (verified !== null && total !== null && verified !== total) {
        status = "Check file counts";
        issues.push("The backup file counts disagree. Check the verification results.");
      }
      break;
    case "partial":
      status = "Incomplete";
      issues.push("At least one backup copy is incomplete. Check both copies before relying on them.");
      break;
    case "capacity":
      status = "Storage limit reached";
      issues.push("There is too little space for the backup. Check available storage.");
      break;
    case "failed":
      status = "Failed";
      issues.push("The latest backup failed. Check the scheduled job.");
      break;
    default:
      status = "Unknown";
      issues.push("The latest backup status could not be confirmed.");
  }
  if (!complete) issues.push("No fully verified backup has been reported yet.");
  else if (now - Date.parse(complete) > 36 * hour) issues.push("The last fully verified backup is more than 36 hours old.");
  const mib = 1024 * 1024;
  const threshold = 36 * 5 * mib;
  const free = count(backup?.free_bytes), staging = count(backup?.staging_free_bytes);
  const lowBackup = free !== null && free < threshold;
  const lowStaging = staging !== null && staging < threshold;
  if (lowBackup || lowStaging) {
    const reason = lowBackup && lowStaging
      ? "Encrypted backups and temporary uploads each have less than 180 MiB available."
      : `Less than 180 MiB is available for ${lowBackup ? "encrypted backups" : "temporary uploads"}.`;
    issues.push(reason + " Check storage before the next deadline.");
  }
  const space = free === null ? null : free > 0 && free < mib ? "Under 1 MiB" : `${Math.floor(free / mib)} MiB`;
  return {status, files, complete, checked, issues, space};
}

export function serviceReport(health, now = Date.now()) {
  const issues = [];
  const fresh = date => Number.isFinite(Date.parse(date)) && now - Date.parse(date) < 90 * 60000;
  if (!fresh(health?.checked)) issues.push("The hourly Google check is overdue. Check the scheduled task before relying on these results.");
  const drive = {ready:"Both folders accept uploads", folders:"Check the contest folder permissions",
    reauthorize:"Renew Google Drive authorization", configuration:"Check the Drive credentials"}[health?.drive] || "Drive access could not be confirmed";
  const studio = ["apps_script","gmail","resend"].includes(health?.studio);
  const approvals = health?.approvals === "reachable";
  if (health?.drive !== "ready") issues.push(drive + ".");
  if (!studio || !fresh(health?.mailChecked)) issues.push("Check the Studio email connection and sending quota.");
  if (!approvals) issues.push("Check the mentor approval email service.");
  if (health?.late > 0) issues.push(`Studio emails delayed over 15 minutes · ${health.late}`);
  if (health?.unconfirmed > 0) issues.push(`Unconfirmed emails in the last week · ${health.unconfirmed}. Check delivery before resending.`);
  if (health?.staged > 0) issues.push(`Temporary PDFs older than two hours · ${health.staged}. Check their status before removing any copies.`);
  // Older versions of the admin response only reported Google service health.
  const backup = health?.backup === undefined ? null : recoveryReport(health.backup, now);
  return {issues:issues.concat(backup?.issues || []), googleIssues:issues, backup, rows:[
    ["Google Drive", drive],
    ["Studio email", studio ? "Last check passed" : "Check required"],
    ["Mentor approval email", approvals ? "Endpoint reachable" : "Connection unconfirmed"],
  ]};
}

export function finishRequest(item) {
  if (!item?.id || !["submission","workbook"].includes(item.kind)) throw Error("Unknown upload.");
  const field = item.kind === "workbook" ? "workbook_version_id" : "submission_id";
  return [`finish-${item.kind}-upload`, {[field]:item.id}];
}

export function waitingFor(items, student, subject) {
  const kind = student ? "submission" : "workbook";
  return (Array.isArray(items) ? items : []).filter(item =>
    item?.kind === kind && item.id && item.subject && (!subject || item.subject === subject));
}

export function showServices(panel, warning, health, escape, format) {
  if (!panel?.isConnected || !warning?.isConnected) return;
  if (!health) {
    panel.textContent = "Couldn’t read the latest portal checks. Refresh to try again.";
    warning.textContent = panel.textContent;
    warning.hidden = false;
    return;
  }
  const {issues, googleIssues, rows, backup} = serviceReport(health);
  const details = entries => `<dl>${entries.map(([label,value])=>`<div><dt>${escape(label)}</dt><dd>${escape(value)}</dd></div>`).join("")}</dl>`;
  const alerts = items => items.length ? `<ul>${items.map(item=>`<li>${escape(item)}</li>`).join("")}</ul>` : "";
  panel.innerHTML = `<h3>Google services</h3>
    <p class="portal-muted portal-small">Hourly check · ${health.checked ? escape(format(health.checked,true)) : "Waiting for first check"}</p>
    ${details(rows)}
    <p class="portal-muted portal-small">Checks run without sending email. They cannot confirm inbox delivery.</p>
    ${alerts(googleIssues)}
    ${backup ? `<section aria-label="Recovery">
      <h3>Encrypted backups</h3>
      <p class="portal-muted portal-small">Daily backup · ${backup.checked ? "Last checked " + escape(format(backup.checked,true)) : "Waiting for first check"}</p>
      ${details([
        ["Latest run", backup.status],
        ["Files verified", backup.files],
        ["Last fully verified", backup.complete ? format(backup.complete,true) : "No verified backup yet"],
        ...(backup.space ? [["Backup space left", backup.space]] : []),
      ])}
      ${alerts(backup.issues)}
    </section>` : ""}`;
  warning.hidden = !issues.length;
  warning.textContent = "";
  if (issues.length) {
    warning.innerHTML = `<strong>Portal services need attention</strong>
      <span>${escape(issues[0])}</span><button type="button" class="portal-link-button">View details</button>`;
    warning.querySelector("button").onclick = () => {
      panel.closest("details").open = true;
      panel.focus();
    };
  }
}
