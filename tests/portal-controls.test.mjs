import { test } from "node:test";
import assert from "node:assert/strict";
import { canRemovePdf, hasPdf, mountUploadControls, removalRequest, removalWarning } from "../portal/upload-controls.js";

const student = { id: "student-1", role: "student" };
const mentor = { id: "mentor-1", role: "mentor", approved_at: "2026-12-01" };
const admin = { id: "admin-1", role: "admin" };
const workbook = { id: "version-1", is_current: true, uploaded_by: mentor.id, drive_file_id: "pdf" };
const submission = { id: "report-1", student_id: student.id, status: "reviewed", drive_file_id: "scan" };

test("students can remove only their own completed PDF, including after feedback", () => {
  for (const status of ["submitted", "reviewed", "needs_revision"]) {
    assert.deepEqual(removalRequest(student, "submission", { ...submission, status }), {
      kind: "submission", id: submission.id,
    });
  }
  assert.equal(canRemovePdf(student, "submission", { ...submission, status: "uploading" }), false);
  assert.equal(canRemovePdf(student, "submission", { ...submission, staging_path: "pending" }), false);
  for (const other of [mentor, admin, { ...student, id: "student-2" }, null]) {
    assert.throws(() => removalRequest(other, "submission", submission));
  }
  assert.match(removalWarning("submission", submission), /comments will stay/);
});

test("workbook controls require the actual uploader and specify which version is current", () => {
  for (const is_current of [true, false]) {
    const row = { ...workbook, is_current };
    for (const profile of [admin, student, { ...mentor, id: "mentor-2" }, { ...mentor, approved_at: null }]) {
      assert.equal(canRemovePdf(profile, "workbook", row), false);
    }
    for (const profile of [admin, mentor]) {
      assert.deepEqual(removalRequest(profile, "workbook", { ...row, uploaded_by: profile.id }), {
        kind: "workbook", id: row.id, current: is_current,
      });
    }
    assert.match(removalWarning("workbook", row), is_current ? /newest remaining/ : /archived PDF/);
  }
  assert.equal(canRemovePdf(mentor, "workbook", { ...workbook, staging_path: "not-finished" }), false);
  assert.equal(canRemovePdf(mentor, "workbook", { ...workbook, drive_file_id: null }), false);
  assert.equal(canRemovePdf(mentor, "unknown", workbook), false);
});

test("removed PDFs are not readable and pending Drive cleanup can only be retried by the uploader", () => {
  for (const [profile, kind, original] of [[student, "submission", submission], [mentor, "workbook", workbook]]) {
    const removed = { ...original, drive_file_id: null, pdf_removed_at: "2027-01-01", is_current: false };
    const retry = { ...removed, pdf_removal_pending: true };
    assert.equal(hasPdf(original), true);
    assert.equal(hasPdf(removed), false);
    assert.equal(hasPdf(retry), false);
    assert.equal(canRemovePdf(profile, kind, removed), false);
    assert.equal(canRemovePdf(profile, kind, retry), true);
    assert.equal(canRemovePdf(admin, kind, retry), false);
    assert.match(removalWarning(kind, retry), /Retry/);
    assert.deepEqual(removalRequest(profile, kind, retry), {
      id: removed.id, kind, ...(kind === "workbook" ? { current: false } : {}),
    });
  }
});

// Minimal DOM surface used by the upload disclosure and confirmation dialog.
class Control {
  children = [];
  events = {};
  style = {};
  fields = {};
  isConnected = true;
  constructor(tag) { this.tag = tag; }
  append(...nodes) { this.children.push(...nodes); }
  setAttribute(k, v) { this[k] = v; }
  addEventListener(k, fn) { this.events[k] = fn; }
  click() { return this.events.click(); }
  showModal() { this.open = true; }
  close() { this.open = false; this.events.close(); }
  remove() { this.isConnected = false; }
  focus() {}
  querySelector(key) { return this.fields[key] ??= new Control(key); }
  querySelectorAll() { return [this.querySelector("cancel"), this.querySelector("confirm")]; }
}

test("the private file list is collapsed, names the exact file, and waits for confirmation", async () => {
  const panel = new Control("div");
  const record = { ...workbook, subject_slug: "history", original_filename: "<script>annotated.pdf" };
  const archive = { ...record, id: "version-2", is_current: false };
  const calls = [], refreshed = [];
  const previous = globalThis.document;
  globalThis.document = { createElement: tag => new Control(tag) };
  try {
    mountUploadControls(panel, {
      profile: mentor, kind: "workbook", subject: { slug: "history", label: "History" },
      rows: [record, archive, { ...record, uploaded_by: admin.id }, { ...record, subject_slug: "physics" }],
      describe: row => row.is_current ? "Current" : "Archived",
      request: async body => {
        calls.push(body);
        return calls.length === 1 ? {error: new Error("Refresh first")} : {data:{ok:true}};
      },
      refresh: async row => { refreshed.push(row.id); },
    });
    const list = panel.children[0];
    assert.equal(list.tag, "details");
    assert.ok(!list.open);
    assert.equal(list.children.length, 3);
    const button = list.children[2].children.at(-1);
    button.click();
    const initial = panel.children.at(-1);
    assert.match(initial.querySelector("#portal-remove-name").textContent, /<script>annotated.pdf · History · Archived/);
    assert.doesNotMatch(initial.innerHTML, /<script>/);
    initial.querySelector("cancel").click();
    assert.equal(calls.length, 0);
    button.click();
    const prompt = panel.children.at(-1);
    await prompt.querySelector("confirm").click();
    assert.equal(prompt.querySelector('[role="alert"]').textContent, "Refresh first");
    assert.ok(prompt.open);
    assert.deepEqual(refreshed, []);
    await Promise.all([prompt.querySelector("confirm").click(), prompt.querySelector("confirm").click()]);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1], {kind: "workbook", id: archive.id, current: false});
    assert.deepEqual(refreshed, [archive.id]);
    assert.equal(prompt.open, false);
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
});
