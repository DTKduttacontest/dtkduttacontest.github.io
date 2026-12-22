-- Public notes only accompany visible questions. Check the current decision
-- as well as each note's own decision, including rows saved by older clients.
create or replace function flower_access.visible_comments(p_key text)
returns jsonb language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'reviewer', e.mentor_name, 'comment', e.mentor_comment,
    'at', e.reviewed_at, 'edited_at', e.comment_edited_at
  ) order by e.revision desc), '[]'::jsonb)
  from private.flower_review_events as e
  join private.flower_catalogue as c on c.flower_key = e.flower_key and c.active
  join public.profiles as p on p.id = e.mentor_id
    and p.role = 'mentor' and p.approved_at is not null
  where e.flower_key = p_key and e.review_origin = 'mentor'
    and e.comment_public and e.mentor_comment ~ '[^[:space:]]'
    and e.decision <> 'rejected'
    and (select latest.decision from private.flower_review_events as latest
         where latest.flower_key = p_key order by latest.revision desc limit 1) <> 'rejected';
$$;

-- Keep existing records intact. The effective share setting of a rejection
-- is always off, even if its author opted in under the earlier policy.
create or replace function private.flower_review_payload(e private.flower_review_events)
returns jsonb language sql stable security invoker set search_path = ''
as $$
  select jsonb_build_object(
    'key', (e).flower_key, 'status', (e).decision, 'reviewer', (e).mentor_name,
    'at', (e).reviewed_at, 'rev', (e).revision, 'origin', (e).review_origin,
    'comment', (e).mentor_comment, 'is_public', (e).decision <> 'rejected' and (e).comment_public,
    'mine', (e).review_origin = 'mentor' and coalesce((e).mentor_id = auth.uid(), false),
    'version', (e).comment_version, 'edited_at', (e).comment_edited_at
  );
$$;

-- Ignore sharing attempts on new rejection notes and edits, including when
-- an older page is open. All existing role and ownership checks still apply.
create or replace function private.keep_rejection_note_private()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  new.comment_public := false;
  return new;
end;
$$;
revoke all on function private.keep_rejection_note_private(),
  private.flower_review_payload(private.flower_review_events) from public, anon, authenticated;
create or replace trigger keep_rejection_note_private
  before insert or update of decision, comment_public on private.flower_review_events
  for each row when (new.decision = 'rejected' and new.comment_public)
  execute function private.keep_rejection_note_private();

revoke all on function flower_access.visible_comments(text) from public;
grant execute on function flower_access.visible_comments(text) to anon, authenticated;
notify pgrst, 'reload schema';
