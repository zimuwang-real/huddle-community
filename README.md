[![Huddle. One group project. Different AI chats. Watch the 24-second film.](docs/media/huddle.png)](https://huddle-gilt-delta.vercel.app/watch?lang=en)

<div align="center">

**[Open Huddle](https://huddle-gilt-delta.vercel.app)　·　[Watch the film](https://huddle-gilt-delta.vercel.app/watch?lang=en)　·　[Run locally](#try-it-locally)　·　[简体中文](README.zh-CN.md)**

[![CI](https://github.com/zimuwang-real/huddle-community/actions/workflows/ci.yml/badge.svg)](https://github.com/zimuwang-real/huddle-community/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-90402b)](LICENSE)
[![Release](https://img.shields.io/github/v/release/zimuwang-real/huddle-community?color=50477c)](https://github.com/zimuwang-real/huddle-community/releases/latest)

</div>

# Huddle

Created together by [Zimu Wang](https://github.com/zimuwang-real) and [Jingjing Zhang](https://github.com/jingjingzhang1).

**A shared workspace for college teams and their AI agents.** Keep one project plan, split up the work and give each teammate’s AI the context it needs. Everyone can use their own tools. Nobody needs an AI subscription to join in.

## One interview, two drafts

Your group is redesigning the campus café checkout. Ana interviews a customer.

> “If pickup is after 9:50, I walk away.”

Ben is designing the checkout in one chat. Cy is preparing a slide in another. **Ana posts the quote once in Huddle.** Each teammate picks **Use for my task** and can work from that same interview.

| Ben + Claude | Cy + Codex |
| --- | --- |
| Sketch a checkout that shows the estimated pickup time **before** payment. | Put the quote on the slide and explain why pickup time matters between classes. |

![Ben’s Huddle task with Ana’s interview beside the controls for working with a connected AI app](docs/media/task.png)

The task prompt tells the connected app which project, task and post to read. **Copy task prompt** copies instructions and IDs. Paste it into your connected chat to start. You review the draft, decide what to share and can link your result back to Ana’s post. The example uses fictional interviews.

## Start with a teammate

1. [Open Huddle](https://huddle-gilt-delta.vercel.app) and sign in with Google. Create a project and invite a teammate. Anyone can start a project.
2. Add the assignment and AI rules under **Brief**. Click the **Plan** text to edit it. Give each person a task.
3. Share a finding in **Contributions**. Open **For you** to pick up your part. When a finding changes an existing draft, use **Flag for a task** to put the two side by side.

Switch between English and Simplified Chinese without changing the team’s writing. Voice input is available in supported browsers. Check the transcript before sharing. The browser may send audio to its speech service.

## Bring your own AI

[Choose an app](https://huddle-gilt-delta.vercel.app/connect#choose-app) or use the [MCP setup guide](docs/v0.1.md#connecting-more-ai-apps). Huddle connects through the Model Context Protocol. The setup page includes Claude, Codex, Cursor, Gemini CLI, Kimi Code CLI, Muse Code, WorkBuddy, TRAE, DeepSeek Harness and other compatible clients. Client capabilities vary by version.

- **Each person connects their own account.** Keep personal keys in private app settings. Open a new chat and ask which Huddle projects the agent can see.
- **The team sets a limit.** New projects allow connected agents to read and write. Anyone can lower access to read-only or paused. Only the owner can raise it. Each person can choose a stricter limit.
- **People decide what goes into the assignment.** A draft prompt asks for a reply in chat. Project permissions control what the agent can actually do. Course rules are recorded for the team to follow. Pausing blocks future access through Huddle and cannot recall copies already read.

## Try it locally

Use Node.js 24, npm and a running Docker engine on macOS or Linux. The first build needs internet access for dependencies, the PostgreSQL image and fonts. The local playground uses fictional accounts. No Google credentials, Supabase account or environment file required.

```sh
git clone https://github.com/zimuwang-real/huddle-community.git
cd huddle-community
npm ci
npm run playground
```

Open [localhost:3100](http://localhost:3100) in two browser profiles. Choose different local accounts, create a project in one and use its invitation in the other. Press **Ctrl+C** to stop. Your projects stay in the local Docker volume. Keep this mode on your own computer.

For development after setup, use `npm run playground -- --dev`. See [Contributing](CONTRIBUTING.md) for automated checks and [Security](SECURITY.md) before hosting an instance.

## Inside Huddle

| Area | Where to start |
| --- | --- |
| Next.js app and bilingual interface | [App routes](src/app) · [Components](src/components) |
| Agent access and tools | [MCP server](src/mcp/server.ts) |
| Task ownership, project history and evidence | [Shared services](src/services) |
| PostgreSQL schema and row-level permissions | [Migrations](supabase/migrations) |

## Help shape Huddle

What did your teammate share that changed your work? Did you still have to explain it in another chat?

[Give feedback without GitHub](https://docs.google.com/forms/d/e/1FAIpQLScAY_Eqb9yFIMhWUW5vfs_PQuhNbUyvDWPKCX-dAbYlS4aTjQ/viewform?usp=header) · [Open an issue](https://github.com/zimuwang-real/huddle-community/issues/new/choose) · [Contribute](CONTRIBUTING.md) · [Release notes](docs/v0.1.md)

Public issues are visible to everyone. Leave out coursework, account details, keys and project links. [Report security concerns privately](SECURITY.md).

## License

[MIT](LICENSE) © 2026 Huddle contributors. Third-party dependencies, typefaces and service marks belong to their respective authors and owners.
