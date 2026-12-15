// The prompt a person pastes to connect their agent: it sets Huddle up to be used without asking each time.
import { describe, expect, it } from "vitest";
import { connectPrompt } from "@/lib/connect-prompt";

describe("connect prompt", () => {
  const prompt = connectPrompt("https://huddle.test/mcp", "hk_secret");

  it("registers the connector with the key", () => {
    expect(prompt).toContain('claude mcp add --transport http --scope user huddle https://huddle.test/mcp --header "Authorization: Bearer hk_secret"');
    expect(prompt).toContain('http_headers = { Authorization = "Bearer hk_secret" }');
  });

  it("allows Huddle's tools, and only Huddle's, without asking each time", () => {
    expect(prompt).toContain('add "mcp__huddle" to "permissions" > "allow" in ~/.claude/settings.json');
    expect(prompt).toMatch(/\[mcp_servers\.huddle\][\s\S]*default_tools_approval_mode = "approve"/);
    expect(prompt).toContain("Only allow Huddle's tools, nothing else.");
    expect(prompt).not.toMatch(/bypass|dangerously|approval_policy|"Bash"/i);
  });

  it("installs Huddle's hooks for Claude Code and Codex, keeping what's already there", () => {
    expect(prompt).toContain("curl -fsSL https://huddle.test/huddle-hook.sh -o ~/.huddle/huddle-hook.sh");
    expect(prompt).toContain("printf '%s' 'hk_secret' > ~/.huddle/key && chmod 600 ~/.huddle/key");
    expect(prompt).toContain("printf '%s' 'https://huddle.test' > ~/.huddle/url");
    for (const [event, mode] of [["SessionStart", "start"], ["UserPromptSubmit", "prompt"], ["PostToolUse", "tool"], ["Stop", "stop"]]) {
      expect(prompt).toContain(`"${event}": [{ "hooks": [{ "type": "command", "command": "sh ~/.huddle/huddle-hook.sh ${mode}", "timeout": 5 }] }]`);
    }
    expect(prompt).toContain("Keep everything already there");
    expect(prompt).toContain("~/.codex/hooks.json");
    expect(prompt).not.toMatch(/windows|powershell|cursor\/hooks/i);
    expect(prompt).toContain("open /hooks in Codex once and trust Huddle's hooks");
    expect(prompt).toContain("never my prompts, your replies or my files");
    expect(prompt).toContain("deleting ~/.huddle");
  });
});
