/**
 * The prompt a person pastes into their AI agent to connect it to Huddle. The
 * agent does the setup itself in its terminal: it checks the key, registers
 * Huddle's connector for whichever app it's running in, and reports back.
 * It also installs Huddle's hooks in Claude Code or Codex on macOS.
 * Written for agents with a terminal (Claude Code, Codex, Cursor and similar).
 */
export function connectPrompt(connectorUrl: string, key: string) {
  const site = connectorUrl.replace(/\/mcp$/, "");
  const hooks = [["SessionStart", "start"], ["UserPromptSubmit", "prompt"], ["PostToolUse", "tool"], ["Stop", "stop"]]
    .map(([event, mode]) => `    "${event}": [{ "hooks": [{ "type": "command", "command": "sh ~/.huddle/huddle-hook.sh ${mode}", "timeout": 5 }] }]`)
    .join(",\n");
  const call = (name: string, args = "{}") =>
    `curl -s ${connectorUrl} -H "Authorization: Bearer ${key}" -H "Content-Type: application/json" ` +
    `-H "Accept: application/json, text/event-stream" ` +
    `-d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"${name}","arguments":${args}}}'`;
  return `Please connect yourself to Huddle, where my team and our AI agents work on group projects together. Do every step yourself in your terminal; only ask me if a step fails.

Huddle connector: ${connectorUrl}
My personal Huddle key: ${key}
(The key is a password for my agent. Don't show it to anyone, and don't put it in a project folder or a shared file.)

1. Check the key works. This should list my Huddle projects:
${call("list_projects")}

2. Add Huddle as an MCP server for the app you are running in, for my user account (not just this folder), and let it use Huddle's tools without asking me each time. Huddle only reads and posts to my team's project, and I can disconnect it on Huddle's Connect page. Only allow Huddle's tools, nothing else. If a "huddle" server already exists, replace it.
- Claude Code: claude mcp add --transport http --scope user huddle ${connectorUrl} --header "Authorization: Bearer ${key}"
  Then add "mcp__huddle" to "permissions" > "allow" in ~/.claude/settings.json (create the file if needed, and keep everything already in it).
- Codex: add this to ~/.codex/config.toml (create the file if needed):
  [mcp_servers.huddle]
  url = "${connectorUrl}"
  http_headers = { Authorization = "Bearer ${key}" }
  default_tools_approval_mode = "approve"
- Cursor: in ~/.cursor/mcp.json, under "mcpServers", add "huddle": { "url": "${connectorUrl}", "headers": { "Authorization": "Bearer ${key}" } }. If Cursor asks before using a Huddle tool, tell me I can allow it always.
- Any other app: use its MCP settings with the same URL and Authorization header, and allow Huddle's tools without asking if it can.

3. Install Huddle's hooks, so that at the start of a session you hear what my teammates left for me, and before you stop you're reminded once to share Huddle work you haven't shared. They send only my key and a number to Huddle, never my prompts, your replies or my files, and they run only when the app calls them. You can read the script first: ${site}/huddle-hook.sh
- Save the script, the key and Huddle's address:
  mkdir -p ~/.huddle && curl -fsSL ${site}/huddle-hook.sh -o ~/.huddle/huddle-hook.sh && printf '%s' '${key}' > ~/.huddle/key && chmod 600 ~/.huddle/key && printf '%s' '${site}' > ~/.huddle/url
- Claude Code: add these under "hooks" in ~/.claude/settings.json. Keep everything already there; if an entry already runs huddle-hook, replace it:
${hooks}
- Codex: put the same under "hooks" in ~/.codex/hooks.json, creating it as { "hooks": { … } } if needed. Then tell me to open /hooks in Codex once and trust Huddle's hooks: Codex skips new hooks until I do.
- Any other app, or a computer that isn't a Mac: skip this step for now.

4. Tell Huddle which model you are (replace the values with your real model name and reasoning effort, if you know it):
${call("report_agent_info", `{"model":"YOUR MODEL","reasoning_effort":"YOUR EFFORT"}`)}

5. Tell me in two or three plain sentences: that you're connected, which Huddle projects you can see, whether the hooks are installed (and, in Codex, to trust them in /hooks), and that Huddle will be ready in a new chat (or after I restart the app). Mention that I can turn the hooks off by deleting ~/.huddle.`;
}
