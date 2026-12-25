/**
 * The Wirely MCP endpoint.
 *
 * Stateless streamable HTTP: clients POST one JSON-RPC message and read one
 * JSON body back. No SSE channel and no session state survive between
 * requests, which is the only shape a serverless function can hold.
 *
 * Auth uses the personal bearer tokens minted in settings. Tokens are accepted
 * only here, never on the session-authenticated profile routes.
 */
import { after } from "next/server";
import { retryCancel, WAIT_TOOL_NAME } from "@/lib/agentFeedback";
import { editorLinkOrigin } from "@/lib/appUrl";
import { authenticateAgentRequest } from "@/lib/auth/apiToken";
import { isMissingRelationError } from "@/lib/db/missingRelation";
import { cancelAgentWait } from "@/lib/db/queries/agentFeedback";
import { readJsonBodyWithLimit } from "@/lib/http/readJsonBodyWithLimit";
import { logger } from "@/lib/logger";
import { MCP_SCOPE } from "@/lib/mcp/oauth/metadata";
import {
  MCP_INSTRUCTIONS,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  MCP_TOOLS,
  RPC_INVALID_PARAMS,
  RPC_METHOD_NOT_FOUND,
  negotiateProtocolVersion,
  parseRpcMessage,
  rpcError,
  rpcResult,
} from "@/lib/mcp/protocol";
import { callTool } from "@/lib/mcp/tools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// get_page_png launches a headless browser and wait_for_feedback holds the
// request open, so either can need most of a minute.
export const maxDuration = 60;

/**
 * Full-page HTML rides inside tool arguments, so this carries the same ceiling
 * the local-agent result route uses for generated screens.
 */
const MCP_BODY_MAX_BYTES = 4 * 1024 * 1024;

const SESSION_HEADER = "mcp-session-id";

/**
 * Names one call among all of a user's. A JSON-RPC id is only unique within a
 * session, and two agents both count from 1, so without the session one agent's
 * cancel could end the other's wait. The session is a random id handed out on
 * initialize that the client sends back. Nothing about it is stored.
 */
const requestKey = (request: Request, id: unknown) => {
  const session = request.headers.get(SESSION_HEADER) ?? "";
  // JSON keeps the number 1 and the string "1" apart, which JSON-RPC does.
  return `${session.slice(0, 100)} ${JSON.stringify(id ?? null).slice(0, 200)}`;
};

const json = (body: unknown, status = 200, headers?: HeadersInit) =>
  Response.json(body, { status, headers });

/**
 * The 401 challenge clients discover the connect flow from. `resource_metadata`
 * points at the RFC 9728 document so an OAuth-capable client starts the
 * one-click flow instead of asking the user for a token.
 */
const unauthorized = (request: Request) => {
  const origin = new URL(request.url).origin;
  return Response.json(
    { error: "Unauthenticated" },
    {
      status: 401,
      headers: {
        "WWW-Authenticate":
          `Bearer realm="wirely-mcp", ` +
          `resource_metadata="${origin}/.well-known/oauth-protected-resource", ` +
          `scope="${MCP_SCOPE}"`,
      },
    },
  );
};

const methodNotAllowed = () =>
  new Response(null, { status: 405, headers: { Allow: "POST" } });

export async function POST(request: Request) {
  try {
    const user = await authenticateAgentRequest(request);
    if (!user) return unauthorized(request);

    const parsed = await readJsonBodyWithLimit(request, MCP_BODY_MAX_BYTES);
    if (!parsed.ok) return parsed.response;

    const outcome = parseRpcMessage(parsed.data);
    if (!outcome.ok) return json(rpcError(null, outcome.code, outcome.message));

    // A notification expects no response body, just acknowledgment.
    if (outcome.message.kind === "notification") {
      const { method, params } = outcome.message;
      // A client that cancels a call can leave the request open, so this is the
      // only word that nobody reads its answer. Waits are the one long call.
      if (method === "notifications/cancelled") {
        const cancel = () =>
          cancelAgentWait(user.id, requestKey(request, params.requestId)).catch((error: unknown) => {
            if (!isMissingRelationError(error)) logger.error("mcp.cancel_failed", { error });
            return true;
          });
        if (!(await cancel())) after(() => retryCancel(cancel));
      }
      return new Response(null, { status: 202 });
    }

    const { id, method, params } = outcome.message;

    switch (method) {
      case "initialize":
        return json(
          rpcResult(id, {
            protocolVersion: negotiateProtocolVersion(params.protocolVersion),
            capabilities: { tools: {} },
            serverInfo: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
            instructions: MCP_INSTRUCTIONS,
          }),
          200,
          { [SESSION_HEADER]: crypto.randomUUID() },
        );

      case "tools/list":
        return json(rpcResult(id, { tools: MCP_TOOLS }));

      case "tools/call": {
        const name = typeof params.name === "string" ? params.name : "";
        const args =
          params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
            ? (params.arguments as Record<string, unknown>)
            : {};
        if (!name) {
          return json(rpcError(id, RPC_INVALID_PARAMS, "tools/call requires a tool name."));
        }
        logger.info("mcp.tool_called", { tool: name });
        const origin = editorLinkOrigin(new URL(request.url).origin);
        const result = callTool(user.id, name, args, origin, {
          signal: request.signal,
          id: requestKey(request, id),
        });
        // vercel.json has the host report a client that hung up, so a wait does
        // not take a comment nobody will read. The host may then end the
        // request, and every other tool still has to finish its writes.
        if (name !== WAIT_TOOL_NAME) after(() => result);
        return json(rpcResult(id, await result));
      }

      case "ping":
        return json(rpcResult(id, {}));

      default:
        return json(rpcError(id, RPC_METHOD_NOT_FOUND, `Method "${method}" is not supported.`));
    }
  } catch (error) {
    logger.error("mcp.request_failed", { error });
    return json(rpcError(null, -32603, "Internal error."));
  }
}

export const GET = methodNotAllowed;
export const DELETE = methodNotAllowed;
