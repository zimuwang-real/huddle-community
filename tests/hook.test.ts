// Huddle's hook script (public/huddle-hook.sh), run as Claude Code and Codex run it:
// JSON on stdin, one mode per call. Payloads follow what both apps sent on Nov 16, 2026.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const SCRIPT = process.env.HUDDLE_HOOK_SCRIPT ?? join(__dirname, "..", "public", "huddle-hook.sh");
const root = mkdtempSync(join(tmpdir(), "huddle-hook-test-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let n = 0;
/** A fresh session; `run(mode, payload)` calls the script and returns what it printed. */
function session() {
  const session_id = `test-${process.pid}-${n++}`;
  const run = (mode: string, extra: Record<string, unknown> = {}) => spawnSync("sh", [SCRIPT, mode], {
    // No key in HUDDLE_HOME, so start and prompt never reach the network.
    input: JSON.stringify({ session_id, hook_event_name: mode, ...extra }),
    env: { ...process.env, HUDDLE_HOME: join(root, "no-home"), TMPDIR: root },
    encoding: "utf8",
  }).stdout;
  const tool = (tool_name: string, tool_input: Record<string, unknown> = {}, tool_response: unknown = "ok") =>
    run("tool", { tool_name, tool_input, tool_response });
  const bash = (command: string, tool_response: unknown = "ok") => tool("Bash", { command, description: "x" }, tool_response);
  run("start");
  return { run, tool, bash, stop: () => run("stop", { stop_hook_active: false }) };
}

const nudged = (out: string) => out.includes('"decision":"block"');

describe("the Stop hook's reminder to share", () => {
  it("doesn't come after a session that used Huddle and only read (free-play F11)", () => {
    const s = session();
    s.tool("mcp__huddle__get_project", { project_id: "p" });
    s.bash("ls -la");
    s.bash("cat notes.txt | grep -n hello | head -5");
    s.bash("git status --short");
    s.bash("git log --oneline -3");
    s.bash("find . -name '*.md'");
    s.bash("sed -n '1,20p' README.md");
    s.tool("Read", { file_path: "/tmp/x" });
    s.tool("Grep", { pattern: "x" });
    s.tool("Glob", { pattern: "*.md" });
    // The tool's output can mention anything; only the command counts.
    s.bash("ls", { stdout: '{"command": "rm -rf build"} > out', stderr: "" });
    expect(s.stop()).toBe("");
  });

  it.each([
    ["Claude Code's Write", (s: ReturnType<typeof session>) => s.tool("Write", { file_path: "/tmp/notes.txt", content: "hello" })],
    ["Claude Code's Edit", (s: ReturnType<typeof session>) => s.tool("Edit", { file_path: "/tmp/notes.txt", old_string: "a", new_string: "b" })],
    ["Codex's apply_patch", (s: ReturnType<typeof session>) => s.tool("apply_patch", { command: "*** Begin Patch\n*** Update File: notes.txt\n@@\n-hello\n+hello world\n*** End Patch" })],
    ["a redirect", (s: ReturnType<typeof session>) => s.bash("printf 'hello\\n' > notes.txt")],
    ["sed -i", (s: ReturnType<typeof session>) => s.bash("sed -i '' 's/a/b/' notes.txt")],
    ["find -delete", (s: ReturnType<typeof session>) => s.bash("find . -name '*.tmp' -delete")],
    ["a chained command", (s: ReturnType<typeof session>) => s.bash("ls; rm notes.txt")],
    ["a pipe into a writer", (s: ReturnType<typeof session>) => s.bash("ls | xargs rm")],
    ["a git commit", (s: ReturnType<typeof session>) => s.bash("git commit -am 'Analysis'")],
    ["a script or build", (s: ReturnType<typeof session>) => s.bash("npm test")],
    ["a command substitution", (s: ReturnType<typeof session>) => s.bash("echo $(rm notes.txt)")],
    ["an unknown tool", (s: ReturnType<typeof session>) => s.tool("NotebookEdit", { notebook_path: "a.ipynb" })],
  ])("comes once after %s that wasn't shared", (_name, work) => {
    const s = session();
    s.tool("mcp__huddle__whats_new", { project_id: "p" });
    work(s);
    expect(nudged(s.stop())).toBe(true);
    expect(s.stop()).toBe("");
  });

  it("doesn't come once the work was posted, or in a session that never used Huddle", () => {
    const shared = session();
    shared.tool("mcp__huddle__get_project");
    shared.tool("Write", { file_path: "/tmp/a", content: "x" });
    shared.tool("mcp__huddle__post_contribution", { summary: "x" });
    expect(shared.stop()).toBe("");

    const unrelated = session();
    unrelated.tool("Write", { file_path: "/tmp/a", content: "x" });
    expect(unrelated.stop()).toBe("");
  });

  it("stays quiet when the app says a Stop hook is already running", () => {
    const s = session();
    s.tool("mcp__huddle__get_project");
    s.tool("Write", { file_path: "/tmp/a", content: "x" });
    expect(s.run("stop", { stop_hook_active: true })).toBe("");
  });
});
