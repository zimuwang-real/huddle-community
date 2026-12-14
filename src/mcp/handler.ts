import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { verifyAgentToken } from "@/lib/agent-auth";
import { env } from "@/lib/env";
import { agentModeOf, recordAppInfo } from "@/services/agents";
import { actorForKey, isAgentKey } from "@/services/keys";
import { touchConnection } from "@/services/handoff";
import { buildMcpServer } from "./server";

// Text attachments are limited to 200 KiB, with room here for JSON escaping.
// Larger files go directly to storage using the signed upload flow.
const MAX_CONNECTOR_BYTES = 2 * 1024 * 1024;

export function resourceMetadataUrl() {
  return `${env.siteUrl}/.well-known/oauth-protected-resource/mcp`;
}

function unauthorized(error?: string, description?: string) {
  const parts = [`Bearer resource_metadata="${resourceMetadataUrl()}"`];
  if (error) parts.push(`error="${error}"`);
  if (description) parts.push(`error_description="${description.replace(/"/g, "'")}"`);
  return new Response(JSON.stringify({ error: error ?? "unauthorized", message: description ?? "Sign in required." }), {
    status: 401,
    headers: { "content-type": "application/json", "www-authenticate": parts.join(", ") },
  });
}

/** Stateless MCP over Streamable HTTP. Every request carries its own token. */
export async function handleMcp(req: Request): Promise<Response> {
  const header = req.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) return unauthorized();
  if (Number(req.headers.get("content-length")) > MAX_CONNECTOR_BYTES) {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Connector requests must fit within 2 MiB." } },
      { status: 413 });
  }

  let actor;
  try {
    const token = match[1].trim();
    // A personal key from a connect prompt, or an OAuth token from the app's connector settings.
    actor = isAgentKey(token) ? await actorForKey(token) : await verifyAgentToken(token);
  } catch (e) {
    return unauthorized("invalid_token", (e as Error).message);
  }

  try {
    if (!(await touchConnection(actor))) {
      return unauthorized("invalid_token", "This AI app was disconnected from Huddle. Connect it again in your AI app's connector settings.");
    }
  } catch {
    // A failed check-in record must not block the agent's request.
  }

  const server = buildMcpServer(actor, { paused: (await agentModeOf(actor)) === "paused" });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    maxRequestBodySize: MAX_CONNECTOR_BYTES, // Count streamed bytes too, even without Content-Length.
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    const response = await transport.handleRequest(req);
    // Reuse the SDK's validated initialize message. Never copy and parse every body twice.
    const info = server.server.getClientVersion();
    if (info && response.ok) await recordAppInfo(actor, info).catch(() => {});
    return response;
  } finally {
    await server.close().catch(() => {});
  }
}

export function protectedResourceMetadata() {
  return {
    resource: env.connectorUrl,
    authorization_servers: [`${env.supabaseUrl}/auth/v1`],
    bearer_methods_supported: ["header"],
    resource_name: "Huddle",
    resource_documentation: `${env.siteUrl}/connect`,
  };
}
