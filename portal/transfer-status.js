// Pending records come from the signed-in uploader's restricted database
// view. The browser never needs a storage path, OAuth token or backup copy.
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
  return {issues, rows:[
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
    panel.textContent = "Couldn’t read the latest Google checks. Refresh to try again.";
    warning.textContent = panel.textContent;
    warning.hidden = false;
    return;
  }
  const {issues,rows} = serviceReport(health);
  panel.innerHTML = `<h3>Google services</h3>
    <p class="portal-muted portal-small">Hourly check · ${health.checked ? escape(format(health.checked,true)) : "Waiting for first check"}</p>
    <dl>${rows.map(([label,value])=>`<div><dt>${escape(label)}</dt><dd>${escape(value)}</dd></div>`).join("")}</dl>
    <p class="portal-muted portal-small">Checks run without sending email. They cannot confirm inbox delivery.</p>
    ${issues.length ? `<ul>${issues.map(item=>`<li>${escape(item)}</li>`).join("")}</ul>` : ""}`;
  if (issues.length) {
    warning.hidden = false;
    warning.innerHTML = `<strong>Google services need attention</strong>
      <span>${escape(issues[0])}</span><button type="button" class="portal-link-button">View details</button>`;
    warning.querySelector("button").onclick = () => {
      panel.closest("details").open = true;
      panel.focus();
    };
  }
}
