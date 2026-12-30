# Send

[Open Send](https://send.justloofy.dev/) · [Admin dashboard](https://send.justloofy.dev/admin/)

Send shares a single file of up to 5 GiB with anyone who has its link. Only invited members can upload. Links expire after 1 hour, 24 hours, 3 days or 7 days. The default is 24 hours.

## Inviting someone

1. Sign in at **/admin** and select **Generate code**.
2. Copy the one-time code or the invite link before closing the window. It expires in seven days. The dashboard retains only the last four characters to help identify outstanding codes.
3. Your friend can follow the invite link or select **Use invite** on Send to choose a username and password.

Use **Members** to disable or re-enable an account. Disabling a member invalidates their sessions. Existing file links keep working until they expire or you delete them from **Files**. The account menu lets members change their own password.

## Sharing a file

Choose, paste or drop one file. Set the lifetime, select **Create link**, and keep the tab open until it finishes. Use **Copy link** to share it. **My files** lets you find active links or delete a transfer early.

Treat the URL as a key. Anyone who gets it can download the file, including someone it's forwarded to. The site administrator can manage all transfers. Files are not end-to-end encrypted or scanned for malware. Only open downloads you trust.

## How it runs

- GitHub Pages serves `docs/` on the custom domain. The URL fragment carries a random file identifier. The original file never goes through GitHub.
- `backend/index.js` is the Cloudflare Worker deployed separately through Sites. It streams downloads from a private R2 bucket, supports HTTP ranges, and checks membership before accepting or completing an upload. Three concurrent 8 MiB parts are sent with bounded retries. Keep the original tab open during the upload.
- `supabase/functions/send-accounts/index.ts` handles invitation redemption, sign-in, session checks, password changes and admin actions. The function authenticates requests itself and uses the server-side service role. All Send data is isolated in `send_private`. The SQL in `supabase/migrations/` defines the tables, service-only RPC, and cleanup job.
- The Worker denies expired links immediately. Supabase Cron requests cleanup every 15 minutes, up to 12 expired transfers per pass. Incomplete transfers expire after 24 hours. Starts also trigger opportunistic cleanup.
- Guardrails at upload start check for 25 GiB total active or reserved, 250 active transfers and 40 recent active uploads per member within an hour. They use a snapshot, so simultaneous reservations can temporarily exceed these thresholds. Provider quotas can apply independently.

## Development

Use Node 22.12 or newer for the local test suite.

```sh
node --test tests/*.test.mjs
python -m http.server 4281 --bind 127.0.0.1 --directory docs
```

The tests use an in-memory bucket and mocked network requests. The local UI uses the deployed services, so uploads and admin actions there affect live data. Use an isolated test account. Site source commits update GitHub Pages only. Deploy the Worker and Edge Function separately when their code changes.

No passwords, admin credentials or server keys belong in the repository. The pixel and body fonts are self-hosted, with their licenses in `docs/fonts/`.
