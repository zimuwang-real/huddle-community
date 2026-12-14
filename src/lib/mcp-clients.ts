// These clients all use Huddle's existing Streamable HTTP endpoint. Only the settings format varies.
export const clients = {
  gemini: { name: "Gemini CLI", path: "~/.gemini/settings.json", login: "/mcp auth huddle", docs: "https://geminicli.com/docs/tools/mcp-server/" },
  kimi: { name: "Kimi Code CLI", path: "~/.kimi-code/mcp.json", login: "/mcp-config login huddle", docs: "https://moonshotai.github.io/kimi-code/en/customization/mcp.html" },
  muse: { name: "Muse Code", path: "~/.config/muse/settings.json", login: "muse mcp login huddle", docs: "https://dev.meta.ai/docs/muse-code/extending" },
  workbuddy: { name: "WorkBuddy", docs: "https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Connector" },
  trae: { name: "TRAE", docs: "https://docs.trae.cn/ide_add-mcp-servers" },
  dsh: { name: "DeepSeek Harness (DSH)", docs: "https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/mcp/mcp-manager/README.md#declaring-a-server-as-its-own-row" },
  other: { name: "MCP", docs: "" },
} as const;
export type ClientId = keyof typeof clients;
export function isClient(value: unknown): value is ClientId {
  return typeof value === "string" && Object.hasOwn(clients, value);
}

/** For public instructions omit the key. DSH resolves the credential in its own store. */
export function clientSettings(client: ClientId, url: string, key?: string) {
  if (client === "dsh") {
    return `- insert:
    - id: mcp-server-huddle
      name: '@deepseek-ai/dsh-mcp-manager/server'
      config:
        serverName: huddle
        transport: streamable-http
        url: ${JSON.stringify(url)}
        headers:
          Authorization: 'Bearer \${credential:HUDDLE_KEY}'`;
  }
  if (client === "other") return url;
  const options = {
    ...(client === "muse" && { transport: "streamable_http", mode: "optional" }),
    ...(client === "workbuddy" && { type: "streamableHttp" }),
    [client === "gemini" ? "httpUrl" : "url"]: url,
    ...(key && { headers: { Authorization: `Bearer ${key}` } }),
  };
  return JSON.stringify({ [client === "muse" ? "mcp_servers" : "mcpServers"]: { huddle: options } }, null, 2);
}

/** This value belongs only in the client's private settings. */
export function privateSettings(client: ClientId, url: string, key: string) {
  if (client === "dsh") return key;
  if (client === "other") return `Bearer ${key}`;
  return clientSettings(client, url, key);
}
