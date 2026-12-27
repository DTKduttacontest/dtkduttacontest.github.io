-- Independent participants have student permissions. No changes to existing
-- accounts, files, feedback, or staff access are needed.
set local lock_timeout = '4s';
alter table public.profiles
  drop constraint profile_school_check,
  drop constraint student_profile_details_check,
  add constraint profile_school_check check (school is null or school in (
    'St. Joseph''s Bhagalpur', 'Mt. Carmel Bhagalpur', 'St. Teresa''s Aligunj',
    'St. Teresa''s Bypass', 'St. Paul''s Bhagalpur', 'Don Bosco Bhagalpur',
    'Independent participant'
  )),
  add constraint student_profile_details_check check (
    role <> 'student' or (school is not null and case
      when school = 'Independent participant' then class_level is null and section is null
      else class_level is not null and section is not null end)
  );

alter table public.submissions
  alter column class_level drop not null,
  alter column section drop not null,
  add constraint submission_participation_check check (case
    when school = 'Independent participant' then class_level is null and section is null
    else class_level is not null and section is not null end);
