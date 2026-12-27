// UI controls only. The server authenticates the uploader again before removal.
export const hasPdf = (row) => Boolean(row.drive_file_id && !row.pdf_removed_at && !row.pdf_removal_pending);

export function canRemovePdf(profile, kind, row) {
  if (!profile?.id || !row?.id || row.staging_path || (!hasPdf(row) && !row.pdf_removal_pending)) return false;
  if (kind === "submission") {
    return profile.role === "student" && row.student_id === profile.id && row.status !== "uploading";
  }
  return kind === "workbook" && row.uploaded_by === profile.id &&
    (profile.role === "admin" || (profile.role === "mentor" && Boolean(profile.approved_at)));
}

export function removalRequest(profile, kind, row) {
  if (!canRemovePdf(profile, kind, row)) throw new Error("Refresh the page to see your uploads.");
  return kind === "workbook" ? { kind, id: row.id, current: row.is_current === true } : { kind, id: row.id };
}

export function removalWarning(kind, row) {
  if (row.pdf_removal_pending) return "The portal has already hidden this PDF. Retry moving it to Drive trash.";
  if (kind === "submission") return "You and your mentors will lose access to this PDF. The submission date and comments will stay in the portal.";
  if (!row.is_current) return "This removes the archived PDF. The current workbook, student submissions and comments will stay in the portal.";
  return "Students will see the newest remaining version. If none remains, they cannot submit new work until another workbook is uploaded. Existing submissions and comments will stay in the portal.";
}

export function mountUploadControls(panel, {profile, kind, rows, subject, describe, open, download, request, refresh}) {
  const uploads = rows.filter(row => row.subject_slug === subject.slug && canRemovePdf(profile, kind, row));
  if (!uploads.length) return;

  const details = document.createElement("details");
  details.style.marginTop = "1rem";
  const pending = uploads.some(row => row.pdf_removal_pending);
  const summary = document.createElement("summary");
  summary.className = "portal-muted portal-small";
  summary.style.cssText = "cursor:pointer;padding:.65rem 0";
  summary.textContent = pending ? "Manage my PDFs · Deletion pending" : "Manage my PDFs";
  details.append(summary);

  for (const row of uploads) {
    const item = document.createElement("div");
    item.className = "portal-button-row";
    item.style.cssText = "border-top:1px solid var(--portal-line);padding:.6rem 0;margin:0";
    const label = document.createElement("div");
    label.style.cssText = "flex:1 1 11rem;overflow-wrap:anywhere";
    const name = row.original_filename || "Workbook.pdf";
    const filename = document.createElement("strong");
    filename.className = "portal-small";
    filename.textContent = name;
    const meta = document.createElement("div");
    meta.className = "portal-muted portal-small";
    meta.textContent = describe(row);
    label.append(filename, meta);
    item.append(label);
    const action = (text, callback) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "portal-link-button portal-small";
      button.style.minHeight = "44px";
      button.textContent = text;
      button.setAttribute("aria-label", text + " " + name + ", " + meta.textContent);
      button.addEventListener("click", callback);
      item.append(button);
      return button;
    };
    if (hasPdf(row)) {
      action("Open", () => open(kind, row.id));
      if (download) action("Download", () => download(kind, row.id));
    }
    const remove = action(row.pdf_removal_pending ? "Retry deletion" : "Delete PDF", () => {
      const dialog = document.createElement("dialog");
      dialog.className = "portal-modal";
      dialog.style.cssText = "width:min(27rem,92vw);border:none;overflow-wrap:anywhere;color:var(--portal-ink)";
      dialog.setAttribute("aria-labelledby", "portal-remove-heading");
      dialog.setAttribute("aria-describedby", "portal-remove-name portal-remove-warning");
      dialog.innerHTML = `<h2 id="portal-remove-heading"></h2>
        <p id="portal-remove-name"></p>
        <p id="portal-remove-warning" class="portal-small"></p>
        <p role="alert" class="portal-form-message portal-error" hidden></p>
        <div class="portal-button-row">
          <button class="portal-button portal-secondary" type="button" autofocus>Cancel</button>
          <button class="portal-button portal-danger" type="button"></button>
        </div>`;
      const caption = remove.textContent;
      dialog.querySelector("h2").textContent = caption + "?";
      dialog.querySelector("#portal-remove-name").textContent = name + " · " + subject.label + " · " + meta.textContent;
      dialog.querySelector("#portal-remove-warning").textContent = removalWarning(kind, row);
      const [cancel, confirm] = dialog.querySelectorAll("button");
      const error = dialog.querySelector('[role="alert"]');
      confirm.textContent = caption;
      dialog.addEventListener("close", () => dialog.remove(), { once: true });
      dialog.addEventListener("cancel", event => { if (confirm.disabled) event.preventDefault(); });
      cancel.addEventListener("click", () => dialog.close());
      confirm.addEventListener("click", async () => {
        if (confirm.disabled) return;
        confirm.disabled = cancel.disabled = true;
        confirm.textContent = "Deleting…";
        error.hidden = true;
        try {
          const {data, error: failure} = await request(removalRequest(profile, kind, row));
          if (failure || data?.error) throw failure || new Error(data.error);
          if (!data?.ok && !data?.pending) throw new Error("Could not confirm deletion. Refresh to check the file.");
          if (!dialog.isConnected) return;
          await refresh(row, data);
          dialog.close();
        } catch (failure) {
          error.textContent = failure.message || "Could not confirm deletion. Refresh to check the file.";
          error.hidden = false;
          confirm.disabled = cancel.disabled = false;
          confirm.textContent = caption;
          cancel.focus();
        }
      });
      panel.append(dialog);
      dialog.showModal();
    });
    remove.style.color = "var(--portal-muted)";
    details.append(item);
  }
  panel.append(details);
}
