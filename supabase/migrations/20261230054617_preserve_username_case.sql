-- Keep the stored spelling when a name is changed. Lookups and uniqueness
-- remain case-insensitive, including for names supplied by the admin UI.
alter table send_private.members
  drop constraint members_username_check,
  add constraint members_username_check check (username ~ '^[A-Za-z0-9_]{3,24}$');
create unique index members_username_folded on send_private.members (lower(username));

CREATE OR REPLACE FUNCTION public.send_account(op text, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql SECURITY INVOKER
 SET search_path TO ''
AS $function$
declare
  member send_private.members%rowtype;
  invitation send_private.invites%rowtype;
  uname text := lower(p->>'username');
  tries integer;
begin
  if op = 'prepare' then
    delete from send_private.attempts where since < now() - interval '10 minutes';
    insert into send_private.attempts as a(client,attempts) values (p->>'client',1)
      on conflict (client) do update set attempts=a.attempts+1 returning attempts into tries;
    if tries > 24 then return '{"status":429,"error":"Try again in 10 minutes."}'; end if;
    return jsonb_build_object('salt',(select salt from send_private.members where lower(username)=uname));
  end if;
  if op in ('register','login') then
    if op='register' then
      select * into invitation from send_private.invites
        where code_hash=p->>'invite' and expires>now() for update;
      if not found then return '{"status":400,"error":"This invite code is invalid, used or expired."}'; end if;
      insert into send_private.members(username,password_hash,salt,admin)
        values(uname,p->>'password',p->>'salt',invitation.admin)
        on conflict do nothing returning * into member;
      if not found then return '{"status":409,"error":"That username is taken."}'; end if;
      delete from send_private.invites where id=invitation.id;
    else
      select * into member from send_private.members where lower(username)=uname and enabled
        and password_hash=p->>'password' for update;
      if not found then return '{"status":401,"error":"Check your username and password, or ask the admin for access."}'; end if;
    end if;
    delete from send_private.sessions where expires<=now();
    insert into send_private.sessions(token_hash,username) values(p->>'token',member.username);
  else
    select m.* into member from send_private.members m
      join send_private.sessions s on s.username=m.username
      where s.token_hash=p->>'token' and s.expires>now() and m.enabled;
    if not found then return '{"status":401,"error":"Please sign in again."}'; end if;
  end if;
  if op in ('register','login','me') then
    return jsonb_build_object('username',member.username,'admin',member.admin);
  elsif op='logout' then
    delete from send_private.sessions where token_hash=p->>'token';
    return '{"ok":true}';
  elsif op='password' then
    update send_private.members set salt=p->>'salt', password_hash=p->>'password'
      where username=member.username and lower(username)=uname and password_hash=p->>'current';
    if not found then return '{"status":403,"error":"Your current password is incorrect."}'; end if;
    delete from send_private.sessions where username=member.username and token_hash<>p->>'token';
    return '{"ok":true}';
  end if;
  if not member.admin then return '{"status":403,"error":"Admin access required."}'; end if;
  if op='dashboard' then
    delete from send_private.invites where expires<=now();
    return jsonb_build_object(
      'users',coalesce((select jsonb_agg(jsonb_build_object('username',username,'admin',admin,
         'enabled',enabled,'created',created) order by created desc) from send_private.members),'[]'),
      'invites',coalesce((select jsonb_agg(jsonb_build_object('id',id,'hint',hint,'expires',expires)
         order by created desc) from send_private.invites where not admin),'[]'));
  elsif op='invite' then
    insert into send_private.invites(code_hash,hint) values (p->>'invite',p->>'hint') returning * into invitation;
    return jsonb_build_object('id',invitation.id,'expires',invitation.expires);
  elsif op='revoke' then
    delete from send_private.invites where id::text=p->>'id' and not admin;
  elsif op='set-enabled' then
    update send_private.members set enabled=(p->>'enabled')::boolean where lower(username)=uname and not admin;
    if not found then return '{"status":400,"error":"Unable to change this account."}'; end if;
    if not (p->>'enabled')::boolean then delete from send_private.sessions where lower(username)=uname; end if;
  else
    return '{"status":400,"error":"Unknown action."}';
  end if;
  return '{"ok":true}';
end;
$function$;

revoke all on function public.send_account(text,jsonb) from public, anon, authenticated;
grant execute on function public.send_account(text,jsonb) to service_role;
