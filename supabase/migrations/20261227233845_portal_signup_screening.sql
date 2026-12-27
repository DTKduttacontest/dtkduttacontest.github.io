-- This hook runs before signup mail. Check the submitted form only, never
-- issue privileges from its user-editable metadata. Only Supabase Auth may call it.
create or replace function public.portal_before_signup(event jsonb)
returns jsonb language plpgsql stable security invoker set search_path = '' as $hook$
declare
  details jsonb := event->'user'->'user_metadata';
  name_text text := btrim(coalesce(details->>'display_name',''));
  school_text text := coalesce(details->>'school','');
  requested text := coalesce(details->>'requested_role','');
begin
  if coalesce(details->>'website','') <> ''
     or char_length(name_text) not between 2 and 90
     or name_text ~* '(https?://|www[.]|[[:cntrl:]])'
     or requested not in ('student','mentor') then
    return jsonb_build_object('error',jsonb_build_object('http_code',400,
      'message','Please use the portal registration form and enter your name without links.'));
  end if;
  if requested = 'student' then
    if school_text = 'Independent participant' then
      if details->>'class_level' is not null or details->>'section' is not null then
        return jsonb_build_object('error',jsonb_build_object('http_code',400,
          'message','Independent participants can leave class and section blank.'));
      end if;
    elsif school_text not in ('St. Joseph''s Bhagalpur', 'Mt. Carmel Bhagalpur',
            'St. Teresa''s Aligunj', 'St. Teresa''s Bypass', 'St. Paul''s Bhagalpur', 'Don Bosco Bhagalpur')
       or coalesce(details->>'class_level','') not in ('8','9')
       or coalesce(details->>'section','') !~ '^[A-H]$' then
      return jsonb_build_object('error',jsonb_build_object('http_code',400,
        'message','Choose your school, class and section or select Independent participant.'));
    end if;
  end if;
  return '{}'::jsonb;
end;
$hook$;
revoke execute on function public.portal_before_signup(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.portal_before_signup(jsonb) to supabase_auth_admin;

-- No user records or mail. Validate signup behavior and caller permissions.
do $verify_signup$
declare
  sample jsonb;
  output jsonb;
  request jsonb;
begin
  for sample in select value from jsonb_array_elements('[
    {"allow":true, "form":{"display_name":"Student Example","requested_role":"student","school":"Independent participant","class_level":null,"section":null}},
    {"allow":true, "form":{"display_name":"विद्यार्थी","requested_role":"student","school":"Mt. Carmel Bhagalpur","class_level":8,"section":"A"}},
    {"allow":true, "form":{"display_name":"Mentor Example","requested_role":"mentor","school":null}},
    {"allow":false,"form":{"display_name":"No class","requested_role":"student","school":"Mt. Carmel Bhagalpur"}},
    {"allow":false,"form":{"display_name":"Extra fields","requested_role":"student","school":"Independent participant","section":"A"}},
    {"allow":false,"form":{"display_name":"Link https://example.invalid","requested_role":"mentor"}},
    {"allow":false,"form":{"display_name":"Hidden field","requested_role":"mentor","website":"filled"}},
    {"allow":false,"form":{"display_name":"Wrong role","requested_role":"admin"}},
    {"allow":false,"form":{}}
  ]'::jsonb) loop
    request := jsonb_build_object('user', jsonb_build_object('user_metadata',sample->'form'));
    output := public.portal_before_signup(request);
    if (output = '{}'::jsonb) is distinct from (sample->>'allow')::boolean then
      raise exception 'Signup validation mismatch';
    end if;
  end loop;
  if has_function_privilege('authenticated','public.portal_before_signup(jsonb)','EXECUTE')
     or has_function_privilege('anon','public.portal_before_signup(jsonb)','EXECUTE')
     or not has_function_privilege('supabase_auth_admin','public.portal_before_signup(jsonb)','EXECUTE') then
    raise exception 'Check signup hook permissions';
  end if;
end;
$verify_signup$;
