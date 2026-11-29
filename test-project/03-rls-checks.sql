-- ISOLATED TEST PROJECT ONLY. Run after 01 and 02; all changes in this test roll back.
begin;
do $$
begin
  if (select count(*) from auth.users where email like '%@example.invalid') <> 6
     or (select count(*) from auth.users) <> 6
     or (select count(*) from public.profiles) <> 6
     or to_regclass('public.student_consent_requests') is null then
    raise exception 'STOP: expected the six dummy test identities only.';
  end if;
  if (select consent_status from public.profiles where id='00000000-0000-4000-8000-000000000001') <> 'legacy'
     or (select consent_status from public.profiles where id='00000000-0000-4000-8000-000000000002') <> 'pending' then
    raise exception 'Legacy/new consent defaults are incorrect.';
  end if;
  if (select public from storage.buckets where id='parent-consents') is distinct from false then
    raise exception 'Consent bucket is missing or public.';
  end if;
  if has_table_privilege('authenticated','public.student_consent_requests','select')
     or has_table_privilege('authenticated','public.student_consent_requests','insert')
     or has_table_privilege('authenticated','public.student_consent_requests','update')
     or has_table_privilege('authenticated','public.student_consent_requests','delete')
     or has_table_privilege('authenticated','public.student_consent_requests','truncate')
     or has_function_privilege('authenticated','public.start_parent_consent(uuid,uuid,text,bigint)','execute')
     or has_function_privilege('authenticated','public.finish_parent_consent(uuid,uuid)','execute')
     or has_function_privilege('authenticated','public.review_parent_consent(uuid,uuid,text,text)','execute') then
    raise exception 'Consent records or privileged functions are accessible to clients.';
  end if;
end $$;

-- Temporary, test-only grants simulate the basic API grants needed by the existing portal.
-- Compare with production grants separately; this is not evidence of production configuration.
grant usage on schema public to authenticated;
grant select on public.subjects, public.profiles, public.workbook_versions, public.submissions, public.submission_comments to authenticated;
grant insert on public.submission_comments to authenticated;

select public.start_parent_consent('00000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000002','dummy.pdf',5);

-- Pending Class 8 cannot access workbook, own submission, comments, or another student's allocated upload.
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
do $$ begin
  if (select count(*) from public.workbook_versions) <> 0 or (select count(*) from public.submissions) <> 0 then
    raise exception 'Pending Class 8 account can see protected workbook/submission.';
  end if;
  begin
    insert into public.submission_comments(submission_id,body) values ('20000000-0000-4000-8000-000000000002','Dummy comment');
    raise exception 'Pending Class 8 account could comment.';
  exception when insufficient_privilege then null; end;
  if not private.can_upload_parent_consent('00000000-0000-4000-8000-000000000002/30000000-0000-4000-8000-000000000002.pdf')
     or private.can_upload_parent_consent('00000000-0000-4000-8000-000000000005/not-allocated.pdf') then
    raise exception 'Consent upload predicate is incorrect.';
  end if;
end $$;
insert into storage.objects(bucket_id,name,owner_id)
values ('parent-consents','00000000-0000-4000-8000-000000000002/30000000-0000-4000-8000-000000000002.pdf','00000000-0000-4000-8000-000000000002');
do $$ begin
  begin
    insert into storage.objects(bucket_id,name,owner_id)
    values ('parent-consents','00000000-0000-4000-8000-000000000002/not-allocated.pdf','00000000-0000-4000-8000-000000000002');
    raise exception 'Unallocated consent storage path was accepted.';
  exception when insufficient_privilege then null; end;
end $$;

-- Existing Class 8 and new Class 9 accounts keep access; neither is falsely consent-approved.
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
do $$ begin
  if (select count(*) from public.workbook_versions) <> 1 then raise exception 'Legacy student lost access.'; end if;
end $$;
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000003","role":"authenticated"}',true);
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
do $$ begin
  if (select count(*) from public.workbook_versions) <> 1 or (select count(*) from public.submissions) <> 1
     or private.can_upload_parent_consent('00000000-0000-4000-8000-000000000002/30000000-0000-4000-8000-000000000002.pdf') then
    raise exception 'Class 9 access or form isolation is incorrect.';
  end if;
end $$;

-- Real mentors can see work; pending mentors cannot. Other students cannot upload another student's form.
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000004","role":"authenticated"}',true);
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000004',true);
do $$ begin
  if (select count(*) from public.workbook_versions) <> 1 or (select count(*) from public.submissions) <> 2 then
    raise exception 'Approved mentor cannot access expected test work.';
  end if;
end $$;
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000006","role":"authenticated"}',true);
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000006',true);
do $$ begin
  if (select count(*) from public.workbook_versions) <> 0 or (select count(*) from public.submissions) <> 0 then
    raise exception 'Pending mentor can see protected work.';
  end if;
end $$;
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000005","role":"authenticated"}',true);
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000005',true);
do $$ begin
  if private.can_upload_parent_consent('00000000-0000-4000-8000-000000000002/30000000-0000-4000-8000-000000000002.pdf') then
    raise exception 'Another student can use the allocated path.';
  end if;
end $$;

reset role;
do $$ begin
  begin
    perform public.review_parent_consent('30000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000006','approved','');
    raise exception 'A pending mentor could review a consent form.';
  exception when raise_exception then
    if sqlerrm <> 'Mentor access required' then raise; end if;
  end;
end $$;
select public.finish_parent_consent('30000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000002');
select public.review_parent_consent('30000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000004','approved','');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
do $$ begin
  if (select count(*) from public.workbook_versions) <> 1 or (select count(*) from public.submissions) <> 1 then
    raise exception 'Approved student cannot access their workbook/submission.';
  end if;
end $$;
insert into public.submission_comments(submission_id,body) values ('20000000-0000-4000-8000-000000000002','Dummy approved comment');
reset role;
select 'All isolated SQL checks passed; test changes will now roll back.' as result;
rollback;
