// Offline contract tests for both Supabase finish handlers. Run on Node 24.
// All Auth, storage, database and Google calls are replaced with in-memory adapters.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";

const {studentFolders} = Function(stripTypeScriptTypes(
  readFileSync(new URL("../supabase/functions/_shared/portal.ts", import.meta.url), "utf8")
    .replace(/^import .*$/gm, "").replace(/^export /gm, "")
) + "\nreturn {studentFolders}")();


const ok = data => ({data, error:null});
const uid = () => crypto.randomUUID();
const stamp = "2026-12-27T12:00:00Z";
const driveId = "verified-pdf";
const path = "test/staged.pdf";
const bytes = new TextEncoder().encode("%PDF-1.4");

function handlerFor(kind, dependencies) {
  const file = new URL(`../supabase/functions/finish-${kind}-upload/index.ts`, import.meta.url);
  const source = readFileSync(file, "utf8").replace(/^import .*$/gm,"");
  let handler;
  const deno = {serve(fn){ handler = fn; }};
  Function("Deno", "fetch", ...Object.keys(dependencies), stripTypeScriptTypes(source))(
    deno, () => { throw Error("Offline only"); }, ...Object.values(dependencies));
  return handler;
}

function setup(kind, {completed = false, archived = false, own = true} = {}) {
  const student = kind === "submission";
  const table = student ? "submissions" : "workbook_versions";
  const owner = student ? "student_id" : "uploaded_by";
  const field = student ? "submission_id" : "workbook_version_id";
  const profile = {id:uid(), role:student ? "student" : "mentor", approved_at:stamp,
    school:"Don Bosco Bhagalpur", class_level:8, section:"A", drive_folder_slug:"student"};
  const row = {id:uid(), [owner]:own ? profile.id : uid(), subject_slug:"history",
    original_filename:"test.pdf", byte_size:bytes.length, created_at:stamp,
    staging_path:completed ? null : path, drive_file_id:completed ? driveId : null,
    drive_folder_id:completed ? "folder" : null, pdf_removed_at:null, pdf_removal_pending:false,
    ...(student ? {school:profile.school, class_level:8, section:"A", workbook_version_id:uid(),
      status:completed ? "submitted" : "uploading", submitted_at:completed ? stamp : null}
      : {version_number:2, is_current:completed && !archived, uploaded_at:completed ? stamp : null})};
  const calls = [];
  const state = {oauth:true, uncertain:null, staged:!completed, row, calls};
  const admin = {
    from(name) {
      if (name === "audit_events") return {insert:async () => { calls.push("audit"); return ok(null); }};
      assert.equal(name,table);
      const conditions = [];
      let patch;
      async function execute() {
        if (!conditions.every(fn => fn())) return ok(null);
        if (patch) {
          Object.assign(row,patch);
          if (patch.drive_file_id) {
            calls.push("record");
            // The server committed, but the caller never received confirmation.
            const fault = state.uncertain;
            state.uncertain = null;
            if (fault === "throw") throw Error("Database response lost");
            if (fault === "error") return {data:null, error:{message:"Uncertain result"}};
          }
        }
        return ok({...row});
      }
      return {
        select(){return this;},
        update(values){patch = values; return this;},
        eq(column,value){conditions.push(() => row[column] === value); return this;},
        is(column,value){return this.eq(column,value);},
        maybeSingle:execute,
        then(resolve,reject){return execute().then(resolve,reject);},
      };
    },
    async rpc(name, args) {
      calls.push("publish");
      assert.equal(name,"publish_workbook_version");
      assert.equal(args.target_workbook_id,row.id);
      assert.equal(args.actor_profile_id,profile.id);
      if (state.newerVersion) return {error:{code:"PT409"}};
      row.is_current = true;
      row.uploaded_at = stamp;
      return ok({...row});
    },
    storage:{from:bucket => ({
      async remove(paths) {
        calls.push("remove-stage");
        assert.equal(bucket,"portal-staging");
        assert.deepEqual(paths,[path]);
        state.staged = false;
        return ok([]);
      },
    })},
  };
  const handle = handlerFor(kind, {
    error:(message,status = 400) => Response.json({error:message},{status}),
    json:(body,status = 200) => Response.json(body,{status}),
    requestJson:req => req.json(),
    requirePortalUser:async () => ({admin,profile}),
    requireStudent:p => assert.equal(p.role,"student"),
    requireStaff:p => assert.equal(p.role,"mentor"),
    studentFolders, SUBJECT_LABELS:{history:"History"}, cleanFilename:name => name, isoStamp:() => stamp,
    readAndValidateStagingPdf:async (_,key,size) => {
      calls.push("read-stage");
      assert.equal(key,path);
      assert.equal(size,bytes.length);
      assert.ok(state.staged);
      return bytes;
    },
    googleAccessToken:async () => {
      calls.push("oauth");
      if (!state.oauth) throw Error("Google Drive authorization could not be refreshed.");
      return "mock";
    },
    getDriveRootId:async () => "root",
    getOrCreateFolderPath:async () => "folder",
    createPdfFile:async () => {calls.push("create"); return {id:driveId};},
    uploadPdfContent:async (_,id,data) => {
      calls.push("upload");
      assert.equal(id,driveId);
      assert.deepEqual(data,bytes);
    },
    verifyPdfFile:async (_,id) => {calls.push("verify"); assert.equal(id,driveId);},
    deleteDriveFile:async () => {calls.push("delete-drive");},
  });
  state.finish = async () => handle(new Request("https://portal.invalid/finish", {
    method:"POST", body:JSON.stringify({[field]:row.id}),
  }));
  state.count = action => calls.filter(item => item === action).length;
  return state;
}

for (const kind of ["submission","workbook"]) {
  const flag = kind === "submission" ? "submitted" : "published";
  async function success(response) {
    const body = await response.json();
    assert.equal(response.ok,true,JSON.stringify(body));
    assert.equal(body[flag],true);
  }

  test(kind + " repeated completion acknowledges the existing PDF without publishing or uploading it again", async () => {
    for (const archived of kind === "submission" ? [false] : [false,true]) {
      const f = setup(kind,{completed:true,archived});
      const before = {...f.row};
      await success(await f.finish());
      assert.deepEqual(f.row,before);
      assert.deepEqual(f.calls,[]);
    }
  });

  test(kind + " completion cannot be replayed by a different uploader", async () => {
    for (const completed of [false,true]) {
      const f = setup(kind,{completed,own:false});
      assert.ok([403,404].includes((await f.finish()).status));
      assert.deepEqual(f.calls,[]);
    }
  });

  test(kind + " removed PDFs are never reported as successful on replay", async () => {
    for (const removal of [{pdf_removed_at:stamp,drive_file_id:null},{pdf_removal_pending:true}]) {
      const f = setup(kind,{completed:true});
      Object.assign(f.row,removal);
      assert.equal((await f.finish()).ok,false);
      assert.deepEqual(f.calls,[]);
    }
  });

  test(kind + " Google authorization failure retains the staged PDF for a same-ID retry", async () => {
    const f = setup(kind);
    f.oauth = false;
    const before = {...f.row};
    assert.equal((await f.finish()).ok,false);
    assert.equal(f.count("oauth"),1);
    assert.equal(f.staged,true);
    assert.deepEqual(f.row,before);
    assert.equal(f.count("remove-stage"),0);
    assert.equal(f.count("create"),0);
    f.oauth = true;
    await success(await f.finish());
    await success(await f.finish());
    assert.equal(f.count("upload"),1);
    assert.equal(f.count("record"),1);
    assert.equal(f.count("publish"),kind === "workbook" ? 1 : 0);
    assert.equal(f.count("remove-stage"),1);
    assert.equal(f.staged,false);
    assert.equal(f.row.drive_file_id,driveId);
    assert.equal(f.count("delete-drive"),0);
  });

  test(kind + " uncertain database acknowledgement never deletes the recorded Drive file", async () => {
    for (const fault of ["error","throw"]) {
      const f = setup(kind);
      f.uncertain = fault;
      await f.finish();
      assert.equal(f.count("record"),1);
      assert.equal(f.row.drive_file_id,driveId);
      assert.equal(f.count("delete-drive"),0);
      await success(await f.finish());
      assert.equal(f.count("create"),1);
      assert.equal(f.count("upload"),1);
      assert.equal(f.count("delete-drive"),0);
    }
  });
}

test("workbook recovery refuses to supersede a newer version", async () => {
  const f = setup("workbook");
  f.newerVersion = true;
  for (let attempt=0; attempt<2; attempt++) {
    const result = await f.finish();
    assert.equal(result.status,409);
    assert.match((await result.json()).error,/newer workbook/i);
  }
  assert.equal(f.count("publish"),2);
  assert.equal(f.count("upload"),1);
  assert.equal(f.count("delete-drive"),0);
  assert.equal(f.row.is_current,false);
  assert.equal(f.staged,true);
});
