# Security

For a suspected vulnerability, use [GitHub’s private reporting form](https://github.com/zimuwang-real/huddle-community/security/advisories/new) where available. If private reporting is unavailable, request a private contact from a maintainer without disclosing the details publicly. Use the operator’s private security channel for a separately hosted instance.

Describe the affected version and expected access, explain the impact, and give minimal reproduction steps using fictional data on an isolated local instance. Do not include tokens, course materials, account data, private links, shared credentials or real user records. Please avoid sending security reports through public issues or the product feedback form.

## Operating your own instance

The local playground permits anyone with access to the local application to choose a simulated identity. Keep it on loopback. Never expose it to the internet. The local database bootstrap is only for disposable local PostgreSQL.

On a hosted instance, configure your own Supabase project, Google sign-in, OAuth redirect allowlist, HTTPS site URL and server credentials. Apply numbered SQL migrations in order. Keep database credentials and the storage secret server-side. Omit all development overrides. Review row-level security, backup recovery, quota alerts and the [availability guide](docs/availability.md). Replace the hosted feedback URL if you collect your own feedback.

Check your course and institution’s policies before using a hosted workspace with coursework or AI tools. Project members and connected agents can read shared content subject to their access. Pausing access cannot retrieve existing copies.
