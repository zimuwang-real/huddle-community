import { expect, it } from "vitest";
import { clientSettings, privateSettings, isClient, type ClientId } from "@/lib/mcp-clients";
import { appLabel } from "@/services/agents";

const url = "https://huddle.example.org/mcp";
const key = "fictional";
const headers = { Authorization: "Bearer fictional" };

it("uses the native Streamable HTTP format of each client and omits credentials by default", () => {
  const profiles = {
    gemini: { httpUrl: url }, kimi: { url }, muse: { transport: "streamable_http", mode: "optional", url },
    trae: { url }, workbuddy: { type: "streamableHttp", url },
  } as const;
  for (const id of Object.keys(profiles) as (keyof typeof profiles)[]) {
    const root = id === "muse" ? "mcp_servers" : "mcpServers";
    expect(JSON.parse(clientSettings(id, url))).toEqual({ [root]: { huddle: profiles[id] } });
    expect(JSON.parse(privateSettings(id, url, key))).toEqual({ [root]: { huddle: { ...profiles[id], headers } } });
  }
});

it("leaves DSH credentials in its provider and separates generic headers from URLs", () => {
  const patch = clientSettings("dsh", url, key);
  expect(patch).toContain("- insert:");
  expect(patch).toContain("transport: streamable-http");
  expect(patch).toContain("Bearer ${credential:HUDDLE_KEY}");
  expect(patch).not.toContain(key);
  expect(privateSettings("dsh", url, key)).toBe(key);
  expect(clientSettings("other", url, key)).toBe(url);
  expect(privateSettings("other", url, key)).toBe(headers.Authorization);
});

it("recognizes client app names and rejects arbitrary settings profiles", () => {
  for (const name of ["__proto__", "constructor", "madeup", undefined, ["gemini"]]) expect(isClient(name)).toBe(false);
  const names: [ClientId, string, string][] = [
    ["gemini", "gemini-cli", "Gemini CLI"], ["kimi", "kimi-code-cli", "Kimi Code CLI"],
    ["muse", "muse_code", "Muse Code"], ["workbuddy", "workbuddy", "WorkBuddy"],
    ["trae", "trae-ide", "TRAE"], ["dsh", "dsh-mcp-client", "DeepSeek Harness (DSH)"],
  ];
  for (const [id, name, label] of names) {
    expect(isClient(id)).toBe(true);
    expect(appLabel(name)).toBe(label);
  }
  expect(appLabel("Custom writing assistant")).toBe("Custom writing assistant");
});
