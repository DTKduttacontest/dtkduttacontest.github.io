// Node 24+. Exercise the server entrypoint with synthetic identities and no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
const server = file => stripTypeScriptTypes(
  readFileSync(new URL("../supabase/functions/" + file, import.meta.url), "utf8")
    .replace(/^import .*$/gm, "").replace(/^export /gm, "")
);

const shared = server("_shared/portal.ts");
const start = server("start-submission-upload/index.ts");
const { validateStudentDetails, studentFolders, requireStudent } = runInNewContext(
  shared + "\n({validateStudentDetails, studentFolders, requireStudent})"
);
const school = { school: "Don Bosco Bhagalpur", class_level: 9, section: "H" };
const solo = { school: "Independent participant", class_level: null, section: null };

test("independent and school profiles keep distinct student folders", () => {
  const details = value => validateStudentDetails({display_name: "Example", requested_role: "student", ...value});
  assert.equal(details(solo).classLevel, null);
  assert.equal(details(solo).section, null);
  assert.equal(details(solo).requestedRole, "student");
  assert.deepEqual([...studentFolders(solo)], ["Independent participant"]);
  assert.deepEqual([...studentFolders(school)], ["Don Bosco Bhagalpur", "Class 9", "H"]);
  assert.throws(() => details({...school, class_level: null}));
  assert.throws(() => details({...solo, class_level: 9}));
  assert.throws(() => details({...school, requested_role: "admin"}));
  assert.throws(() => studentFolders({...school, section: null}));
  assert.throws(() => requireStudent({role: "mentor_pending"}));
});

async function begin(affiliation, code, size = 1024) {
  let handle, inserted;
  const profile = { id: "own", display_name: "Example", role: "student", drive_folder_slug: "student-own", ...affiliation };
  const fake = {
    select() { return this; }, eq() { return this; }, maybeSingle: async () => ({data: {id: "active"}}),
    insert(row) { inserted = row; return this; },
    single: async () => code ? {error: {code, message: "Wait before retrying."}} : {data: {id: "upload"}},
  };
  const context = {
    Deno: {serve(fn) { handle = fn; }}, crypto: {randomUUID: () => "unique"},
    requestJson: async () => ({subject_slug: "physics", original_filename: "work.pdf", byte_size: size,
      school: "ignored", student_id: "ignored", drive_path: "ignored"}),
    json: (data, status = 200) => ({data,status}), error: (message, status) => ({message,status}),
    who: async () => ({profile, admin: {from: () => fake}}),
  };
  runInNewContext(shared + "\nrequirePortalUser = who;\n" + start, context);
  const response = await handle({method: "POST"});
  return { inserted, response };
}

test("trusted owner and destination used for both enrollment paths", async () => {
  for (const affiliation of [solo, school]) {
    const {inserted, response} = await begin(affiliation);
    assert.equal(response.status, 200);
    assert.equal(inserted.student_id, "own");
    assert.equal(inserted.staging_path, "own/unique.pdf");
    assert.equal(inserted.class_level, affiliation.class_level);
    assert.equal(inserted.section, affiliation.section);
    assert.ok(inserted.drive_path.startsWith("Physics/" + studentFolders(affiliation).join("/") + "/student-own/"));
  }
  assert.equal((await begin(solo, null, 25 * 1024 * 1024 + 1)).inserted, undefined);
});

test("personal limits do not enter the automatic shared-capacity retry loop", async () => {
  for (const code of ["P4101", "P4102", "P4103", "P4104"]) {
    const {response} = await begin(solo, code);
    assert.equal(response.status, 429);
    assert.equal(response.message, "Wait before retrying.");
  }
  const {response} = await begin(school, "PT429");
  assert.equal(response.status, 202);
  assert.equal(response.data.queued, true);
});
