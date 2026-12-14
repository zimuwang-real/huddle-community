# Huddle availability and abuse response

## What is covered

[Vercel’s network](https://vercel.com/docs/vercel-firewall/ddos-mitigation) automatically mitigates DDoS traffic on all plans. Traffic the platform blocks under that mitigation is free. Legitimate-looking requests can still reach the app and consume compute, bandwidth and database capacity. The [WAF pricing page](https://vercel.com/docs/vercel-firewall/vercel-waf/usage-and-pricing) distinguishes included features from paid controls.

[Supabase shares responsibility for API limits](https://supabase.com/docs/guides/deployment/shared-responsibility-model). [Auth rate limits](https://supabase.com/docs/guides/auth/rate-limits) cover particular identity operations. The database, object storage and OAuth provider have their own capacity limits. Huddle’s SQL traffic goes through a Postgres connection pool. Five connections per app instance is not a global cap.

## What v0.1 does

- Project changes subject to the event quota share 60 events per minute and 600 per day between each person and their agents. Reads, authentication and some operations that do not log a project event are outside that count.
- Each open, visible project page checks for changes about four times per minute. One check runs at a time. Busy servers can ask clients to wait longer. Temporary errors slow subsequent retries, and access errors stop the loop.
- The agent connector accepts up to 2 MiB of JSON per request, including bodies sent without a length header. It uses the SDK’s single parse. Shared files use their separate upload flow.
- Real users on one campus can share an IP. Measure traffic per route and account before imposing broad limits. Use a shared store for any future account-wide read budget. A per-process counter resets and multiplies when the site scales.

## If availability drops

1. Check Vercel Firewall and Usage alongside Supabase metrics. Compare allowed and blocked request volumes, paths, errors, Postgres connections, query latency, egress and storage growth. Keep tokens, private URL paths, request bodies and member information out of shared reports.
2. Compare the change against recent releases and normal team behavior. Slow queries, bad client retries and a class starting a session together can look like a traffic incident. Check provider status before changing anything.
3. If abuse is confirmed, use the narrowest temporary provider mitigation available. Record the rule, an owner, an expiry and how to revert it. Keep sign-in, OAuth discovery, agent access controls and non-browser clients working. Test from separate accounts. Do not run a traffic test on the shared service.
4. Verify changes, sign-in and connector recovery before lifting a mitigation. Review usage and cost, then add a regression test for any application problem.

## Before expanding hosted use

Verify the actual hosting plan, current usage notifications, backups and restoration procedure, read traffic at expected class size, and deletion and privacy practices. The [Hobby plan terms](https://vercel.com/legal/terms) restrict commercial use. Choose suitable hosting before offering a commercial service. Do not assume a database expiry date deletes stored data. Review incomplete uploads and access to external Drive files separately.
