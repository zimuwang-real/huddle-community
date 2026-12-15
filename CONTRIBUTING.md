# Contributing to Huddle

Start with the [local playground](README.md#try-it-locally). Use fictional names and data. Tell us what you were trying to do with your team, how to reproduce the issue and what you expected. Use the [private reporting process](SECURITY.md) for security concerns.

## Making a change

Use Node.js 24, npm, Docker with PostgreSQL 17, and Chromium. Each change to behavior should include a regression check. Use the Next.js guides installed in `node_modules/next/dist/docs/` for this version. Keep UI copy in English and Simplified Chinese. `getText()` reads the current interface language on the server and `useText()` does so on the client. Keep user content, form identifiers and connector fields intact.

Services in `src/services` handle project writes. Preserve membership, role and agent permissions in the database as well as the UI. Add a numbered migration for a new schema change and record it in `huddle_migrations`. Leave applied migrations unchanged.

## Running the checks locally

Use a disposable database. The automated checks create and drop databases. Use an unused local port. Keep real credentials and deployment files out of this shell and checkout.

```sh
npm ci
npx playwright install chromium
docker run -d --rm --name huddle-checks -p 127.0.0.1:55439:5432 -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17
until docker exec huddle-checks pg_isready -U postgres -h 127.0.0.1; do sleep 1; done
export TEST_ADMIN_URL=postgresql://postgres@127.0.0.1:55439/postgres
npm run typecheck
npm test
SITE_URL=http://localhost:3110 NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:9 NEXT_PUBLIC_SUPABASE_ANON_KEY=local-placeholder DATABASE_URL="$TEST_ADMIN_URL" npm run build
npm run e2e
docker stop huddle-checks
```

Stop the container when finished, including after a failed run. The browser suite uses local accounts, a simulated Drive and a disposable database. Production credentials and AI subscriptions are unnecessary.

## Sending a change

Open a focused pull request with the user problem, an example of the new behavior, checks run and any migration or rollback notes. Use fictional content in screenshots. Keep workspaces, credentials, browser traces, generated builds and local settings out of commits.

## Project history and credit

[Zimu Wang](https://github.com/zimuwang-real) and [Jingjing Zhang](https://github.com/jingjingzhang1) co-founded Huddle. Jingjing designed and implemented the first agent handoff, project setup and human decision workflows. Zimu developed shared context, the workspace interface, verification and release infrastructure. Both shaped the product and used AI tools during development.

The community history opens with two grouped source imports. The first restores credit for Jingjing’s original files. The second integrates the rest of their joint work and the community documentation. Import counts and line counts do not measure the founders’ respective effort. The original [v0.1.0 release](https://github.com/zimuwang-real/huddle-community/releases/tag/v0.1.0) remains available with its original checksums.

For future contributions, preserve the authorship of the people who did the work. Use co-author trailers for actual human collaborators and describe any relevant AI assistance in the pull request.
