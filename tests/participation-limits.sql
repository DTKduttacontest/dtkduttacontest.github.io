-- Exercise both trigger bodies on generated rows only. No writes or upload slots.
do $exercise$
declare scenario record; incoming record; got text;
begin
 for scenario in select * from (values
   (0,0,0,'uploading',interval '1 min',0,26214401,'P4100'),
   (2,2,2,'uploading',interval '1 min',220,512,'ok'),
   (3,3,3,'uploading',interval '1 min',220,512,'P4101'),
   (3,3,3,'uploading',interval '2 hours',220,512,'ok'),
   (6,6,0,'submitted',interval '9 min',220,512,'P4102'),
   (6,6,0,'submitted',interval '10 min',220,512,'ok'),
   (3,3,3,'submitted',interval '59 min',220,512,'P4103'),
   (3,3,3,'submitted',interval '60 min',220,512,'ok'),
   (12,12,0,'submitted',interval '23 hours',220,512,'P4104'),
   (12,12,0,'submitted',interval '24 hours',220,512,'ok'),
   (12,0,12,'submitted',interval '1 min',220,512,'ok'),
   (11,11,0,'submitted',interval '2 hours',220,512,'ok'),
   (3,3,0,'submitted',interval '2 hours',26214400,26214400,'ok'),
   (4,4,0,'submitted',interval '2 hours',26214400,1,'P4104')
 ) as cases(total,own_n,same,phase,age,bytes,desired,expected) loop
   select 100 student_id, 10 workbook_version_id,'uploading'::text status, 'abc'::text staging_path,scenario.desired byte_size into incoming;
   got:='ok';
   begin
     <<checks>> 
declare
  starts integer;
  active integer;
  recent_workbook integer;
  day_count integer;
  day_bytes bigint;
begin
  if incoming.status <> 'uploading' or incoming.staging_path is null then exit checks; end if;
  if incoming.byte_size is null or incoming.byte_size not between 1 and 26214400 then
    raise exception 'Choose a PDF of up to 25 MB.' using errcode='P4100';
  end if;
  select
    count(*) filter(where created_at > now() - interval '10 minutes'),
    count(*) filter(where status = 'uploading' and staging_path is not null
                     and created_at > now() - interval '2 hours'),
    count(*) filter(where workbook_version_id = incoming.workbook_version_id and (status <> 'uploading' or staging_path is not null)
                     and created_at > now() - interval '1 hour'),
    count(*) filter(where status <> 'uploading' or (staging_path is not null and created_at > now() - interval '2 hours')),
    coalesce(sum(byte_size) filter(where status <> 'uploading' or (staging_path is not null and created_at > now() - interval '2 hours')),0)
  into starts, active, recent_workbook, day_count, day_bytes
  from (
      select case when i <= scenario.own_n then 100 else 200 end as student_id,
        case when i <= scenario.same then 10 else i + 20 end as workbook_version_id,
        scenario.phase as status, 'abc' as staging_path, scenario.bytes as byte_size,
        now() - scenario.age as created_at from generate_series(1,scenario.total) as g(i)
    ) as fake_uploads
  where student_id = incoming.student_id and created_at > now() - interval '24 hours';
  if active >= 3 then
    raise exception 'Three uploads are already in progress. Finish a pending PDF or wait up to two hours for unused slots to expire.' using errcode='P4101';
  elsif starts >= 6 then
    raise exception 'You started six uploads in ten minutes. Wait a few minutes before starting another.' using errcode='P4102';
  elsif recent_workbook >= 3 then
    raise exception 'This workbook has three submissions or pending uploads in the last hour. Finish any pending file or try again later.' using errcode='P4103';
  elsif day_count >= 12 or day_bytes + incoming.byte_size > 104857600 then
    raise exception 'Your limit is 12 PDFs or 100 MB in 24 hours, including pending files. Try again as earlier uploads leave that window.' using errcode='P4104';
  end if;
  exit checks;
end checks;
   exception when others then got:=sqlstate;
   end;
   if got <> scenario.expected then raise exception 'Upload expected %, got %',scenario.expected,got; end if;
 end loop;
 for scenario in select * from (values
   (0,interval '2 sec','student','  ','P4107'),
   (1,interval '119 sec','student',' NICE   work  ','P4105'),
   (1,interval '120 sec','student','Nice work','ok'),
   (4,interval '1 sec','student','Other','ok'),
   (5,interval '59 sec','student','Other','P4106'),
   (5,interval '60 sec','student','Other','ok'),
   (6,interval '5 sec','mentor','Nice work','ok')
 ) as cases(total,age,role_name,txt,expected) loop
   select 100 author_id, 10 submission_id,scenario.role_name author_role,scenario.txt body into incoming;
   got:='ok';
   begin
    <<checks>> 
begin
  if incoming.author_role <> 'student' then exit checks; end if;
  if incoming.body !~ '[^[:space:]]' then
    raise exception 'Write a comment before posting it.' using errcode='P4107';
  end if;
  if exists (
    select 1 from (
       select 100 as author_id, 10 as submission_id, 'Nice work' as body,
         now() - scenario.age as created_at from generate_series(1,scenario.total)
    ) as fake_comments
    where author_id=incoming.author_id and submission_id=incoming.submission_id
      and created_at > now() - interval '2 minutes'
      and lower(btrim(regexp_replace(body,'[[:space:]]+',' ','g'))) =
          lower(btrim(regexp_replace(incoming.body,'[[:space:]]+',' ','g')))
  ) then
    raise exception 'That comment was just posted. Refresh to see it.' using errcode='P4105';
  end if;
  if (select count(*) from (
       select 100 as author_id, 10 as submission_id, 'Nice work' as body,
         now() - scenario.age as created_at from generate_series(1,scenario.total)
    ) as fake_comments
      where author_id=incoming.author_id and created_at > now() - interval '1 minute') >= 5 then
    raise exception 'You posted five comments in a minute. Please wait a minute before posting again.' using errcode='P4106';
  end if;
  exit checks;
end checks;
   exception when others then got:=sqlstate;
   end;
   if got <> scenario.expected then raise exception 'Comment expected %, got %',scenario.expected,got; end if;
 end loop;
end;
$exercise$;
select 14 as uploads_passed,7 as comments_passed;
