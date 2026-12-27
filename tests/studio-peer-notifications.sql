-- Run after the migration as the normal SQL migration owner. All changes roll
-- back, even if the query runner wraps the script in an outer transaction.
-- No sender, provider probe, cron run, or storage API is called here.
begin;
set local lock_timeout = '3s';
do $qa$
declare
  book_id uuid := gen_random_uuid();
  owner_id uuid;
  peer_a uuid;
  peer_b uuid;
  people uuid[];
  friday timestamptz := (date_trunc('week', now() at time zone 'UTC') + interval '11 days 22 hours') at time zone 'UTC';
  qa_path text := 'synthetic/' || book_id || '/';
begin
  select id into strict owner_id from public.profiles where role='admin' order by id limit 1;
  select array_agg(p.id order by p.id) into people from public.profiles p
    where p.id<>owner_id and (p.role='admin' or (p.role='mentor' and p.approved_at is not null));
  peer_a := people[1];
  peer_b := people[2];
  if peer_b is null then raise exception 'Need 2 approved peers and an admin to run this smoke test'; end if;
  begin
    alter table public.studio_mail disable trigger studio_notify;
    alter table public.studio_projects disable trigger studio_cleanup_notify;
    -- The Friday helper scans all projects. Only this synthetic book is
    -- permitted to generate rows in this test, even inside its transaction.
    perform set_config('dtk_qa.project',book_id::text,true);
    execute $def$
      create function private.dtk_qa_only_synthetic_mail() returns trigger language plpgsql as $fn$
      begin
        if new.project = current_setting('dtk_qa.project')::uuid then return new; end if;
        return null;
      end $fn$
    $def$;
    create trigger studio_000_qa_only_synthetic_mail before insert on public.studio_mail
      for each row execute function private.dtk_qa_only_synthetic_mail();

    insert into public.studio_projects (id,owner,title,i,chapter,weeks,starts,ends,topic,idea,target)
    values (book_id,owner_id,'QA-'||book_id,0,'Synthetic',1,date '2080-01-01',date '2080-01-07','Test','Test',2);
    insert into public.studio_reviewers (project,reviewer) values (book_id,peer_a),(book_id,peer_b);
    update public.studio_reviewers set status='approved' where project=book_id and reviewer=peer_a;
    if exists (select from public.studio_mail where project=book_id) then
      raise exception 'Approval before a handoff must not queue mail'; end if;
    insert into public.studio_documents (project,n,actor,name,label,path)
    values (book_id,0,owner_id,'questions.pdf','Questionnaire',qa_path||'q');
    if (select count(*) from public.studio_mail where project=book_id and turn=1 and kind='Ready' and status='queued')<>2
      or not exists(select from public.studio_mail where project=book_id and turn=1 and reviewer is null)
      or not exists(select from public.studio_mail where project=book_id and turn=1 and reviewer=peer_a)
      or exists(select from public.studio_mail where project=book_id and reviewer=peer_b)
      then raise exception 'Questionnaire recipients must be owner and approved peer only'; end if;

    update public.studio_reviewers set status='approved' where project=book_id and reviewer=peer_b;
    if (select count(*) from public.studio_mail where project=book_id and reviewer=peer_b and turn=1 and kind='Ready' and status='queued')<>1
      then raise exception 'Late approval did not queue the current questionnaire once'; end if;
    insert into public.studio_mail(project,turn,kind,body) values(book_id,1,'Personal','For the owner');
    begin
      insert into public.studio_mail(project,turn,kind,body,reviewer) values(book_id,1,'Personal','Should be blocked',peer_a);
      raise exception 'A peer could be addressed on Personal mail';
    exception when check_violation or insufficient_privilege then null; end;
    if (select count(*) from public.studio_mail where project=book_id and kind='Personal' and reviewer is null)<>1
      or exists(select from public.studio_mail where project=book_id and reviewer is not null and body is not null)
      then raise exception 'Personal message leaked'; end if;

    update public.studio_mail set status='sent',sent_at=now() where project=book_id;
    perform private.studio_queue_reminders(friday - interval '1 hour');
    if exists(select from public.studio_mail where project=book_id and kind='Reminder') then
      raise exception 'Non-Friday 22 UTC reminder'; end if;
    perform private.studio_queue_reminders(friday);
    perform private.studio_queue_reminders(friday);
    if (select count(*) from public.studio_mail where project=book_id and turn=1 and kind='Reminder' and status='queued')<>3
      then raise exception 'Expected exactly one Friday reminder per recipient'; end if;

    insert into public.studio_feedback(project,draft,author,body) values(book_id,0,peer_a,'Questionnaire feedback');
    if exists(select from public.studio_mail where project=book_id and reviewer=peer_a and status in ('queued','sending'))
      or (select count(*) from public.studio_mail where project=book_id and kind='Reminder' and status='queued')<>2
      then raise exception 'Questionnaire feedback must stop reminders for that peer only'; end if;
    perform private.studio_queue_reminders(friday + interval '7 days');
    if (select count(*) from public.studio_mail where project=book_id and kind='Reminder' and status='queued')<>4
      or exists(select from public.studio_mail where project=book_id and reviewer=peer_a and status='queued')
      then raise exception 'Next Friday should target owner and second peer only'; end if;

    insert into public.studio_documents(project,n,actor,name,label,path)
      values(book_id,1,owner_id,'answers.pdf','Completed questionnaire',qa_path||'a');
    if exists(select from public.studio_mail where project=book_id and status in ('queued','sending'))
      then raise exception 'Owner response did not close current queued reminders'; end if;
    insert into public.studio_documents(project,n,actor,name,label,path)
      values(book_id,2,owner_id,'first.pdf','Draft 1',qa_path||'d1');
    if (select count(*) from public.studio_mail where project=book_id and turn=3 and kind='Ready' and status='queued')<>3
      then raise exception 'New draft must notify owner plus both approved reviewers'; end if;
    update public.studio_mail set status='sending',relay_token=gen_random_uuid(),last_attempt=now()
      where project=book_id and turn=3 and reviewer=peer_b;
    update public.studio_reviewers set status='withdrawn' where project=book_id and reviewer=peer_b;
    if exists(select from public.studio_mail where project=book_id and reviewer=peer_b
        and (status in ('queued','sending') or relay_token is not null))
      then raise exception 'Withdrawn reviewer still has an active delivery'; end if;
    perform private.studio_queue_reminders(friday + interval '14 days');
    if (select count(*) from public.studio_mail where project=book_id and turn=3 and kind='Reminder' and status='queued')<>2
      then raise exception 'Only the owner and remaining reviewer should be reminded'; end if;
    insert into public.studio_feedback(project,draft,author,body) values(book_id,2,peer_a,'First draft feedback');
    if exists(select from public.studio_mail where project=book_id and turn=3 and kind='Reminder' and reviewer is not null and status='queued')
      then raise exception 'Feedback did not cancel the draft reminder'; end if;

    perform public.studio_delete_upload(book_id,owner_id,3,0,2,null);
    if exists(select from public.studio_mail where project=book_id and turn=3 and status in ('queued','sending'))
      then raise exception 'Withdrawn draft had a live delivery'; end if;
    insert into public.studio_documents(project,n,actor,name,label,path,project_rev)
      values(book_id,2,owner_id,'replaced.pdf','Draft 1',qa_path||'replacement',1);
    if (select count(*) from public.studio_mail where project=book_id and turn=3 and kind='Ready' and status='queued')<>2
      or not exists(select from public.studio_mail where project=book_id and turn=3 and reviewer=peer_a and status='queued')
      then raise exception 'Replacement must not inherit withdrawn feedback or trigger an opted-out peer'; end if;
    update public.studio_reviewers set status='removed',project_rev=1 where project=book_id and reviewer=peer_a;
    if exists(select from public.studio_mail where project=book_id and reviewer=peer_a and status in ('queued','sending'))
      then raise exception 'Owner removal left a peer delivery active'; end if;
    if (select count(*) from public.studio_mail where project=book_id and turn=3 and reviewer is null and status='queued')<>1
      then raise exception 'Owner delivery affected by peer removal'; end if;
    raise sqlstate 'ZX901' using message='Roll back synthetic rows and DDL';
  exception when sqlstate 'ZX901' then null;
  end;
  if exists (select from public.studio_projects where id=book_id)
    or exists (select from public.studio_mail where project=book_id)
    or exists (select from public.studio_cleanup where path like qa_path||'%')
    or to_regprocedure('private.dtk_qa_only_synthetic_mail()') is not null
    then raise exception 'Rollback failed'; end if;
end $qa$;
select 'PASS: owner, multiple peers, questionnaire, late approval, private notes, Friday deduplication, individual feedback, opt-out, replacement and rollback' as checks;
rollback;
