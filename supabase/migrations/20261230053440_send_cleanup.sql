-- Explicit service policies keep account rows closed to web clients.
create policy backend_only on send_private.members for all to service_role using (true) with check (true);
create policy backend_only on send_private.sessions for all to service_role using (true) with check (true);
create policy backend_only on send_private.invites for all to service_role using (true) with check (true);
create policy backend_only on send_private.attempts for all to service_role using (true) with check (true);

-- Access expires in the worker immediately. This job reclaims the backing objects.
select cron.schedule('send-expiry','*/15 * * * *',$job$
  delete from send_private.invites where expires<=now();
  delete from send_private.sessions where expires<=now();
  delete from send_private.attempts where since<now()-interval '10 minutes';
  select net.http_post(
    url:='https://justloofy-send-files.playfulminnow2.chatgpt.site/v1/cleanup',
    body:='{}'::jsonb, timeout_milliseconds:=30000
  );
$job$);
