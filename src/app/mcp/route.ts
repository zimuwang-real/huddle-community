import { handleMcp } from "@/mcp/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return handleMcp(req);
}

// Stateless server: no server-initiated stream and no sessions to end.
function notAllowed() {
  return new Response(null, { status: 405, headers: { allow: "POST" } });
}
export const GET = notAllowed;
export const DELETE = notAllowed;
