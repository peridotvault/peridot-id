// `/mcp` JSON-RPC dispatch + tool execution (docs/plan/07-agent-integration.md S3).
//
// Hand-rolled on purpose: the SDK transport would be a second protocol
// implementation to keep in step with `apps/mcp/src/protocol.rs`, while the
// surface here is four methods and one JSON response per POST. Stateless JSON
// mode only — no SSE, no sessions, batches rejected.
//
// A tool's declared scope is checked per call. The token says what the owner
// consented to; the grant is the live truth; neither replaces the check.
import { HttpException, Injectable, Logger } from "@nestjs/common";
import { AgentLinkService, type AgentLinkView } from "../agent/agent-link.service";
import { PrismaService } from "../../../../shared/db/prisma.service";
import type { McpAuth } from "./mcp-auth.types";
import { MCP_TOOLS, ToolInputError, validateToolArgs, type McpTool } from "./mcp-tools";

const SUPPORTED_VERSIONS = ["2025-03-26", "2025-06-18", "2025-11-25"];
const SERVER_INFO = { name: "peridot-mcp", version: "0.1.0" };
const INSTRUCTIONS =
  "PeridotID wallet access for this identity. Read your identity and Agent ID attachment status, or start/finish an Agent ID link. Nothing here can move funds or sign a transaction.";

export interface McpOutcome {
  status: number;
  /** Undefined for 202/204 — the transport sends an empty body. */
  body?: unknown;
}

type RpcId = string | number | null;

@Injectable()
export class McpService {
  private readonly logger = new Logger(McpService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly links: AgentLinkService,
  ) {}

  async handle(raw: unknown, auth: McpAuth): Promise<McpOutcome> {
    if (Array.isArray(raw)) return this.error(null, -32600, "Invalid Request", "batch_not_supported");
    if (!raw || typeof raw !== "object") return this.error(null, -32600, "Invalid Request");
    const msg = raw as Record<string, unknown>;

    // Notifications carry no `id` and are never answered.
    if (!("id" in msg) || typeof msg.method !== "string" || msg.method.startsWith("notifications/")) {
      return { status: 202 };
    }
    const id = msg.id as RpcId;
    if (!(typeof id === "string" || typeof id === "number" || id === null)) {
      return this.error(null, -32600, "Invalid Request", "id");
    }
    const params = msg.params;
    switch (msg.method) {
      case "initialize":
        return this.initialize(id, params);
      case "ping":
        return { status: 200, body: { jsonrpc: "2.0", id, result: {} } };
      case "tools/list":
        return { status: 200, body: { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS.map(toolEntry) } } };
      case "tools/call":
        return this.call(id, params, auth);
      default:
        return this.error(id, -32601, "Method not found", msg.method);
    }
  }

  private initialize(id: RpcId, params: unknown): McpOutcome {
    const version = (params as { protocolVersion?: unknown } | null)?.protocolVersion;
    if (typeof version !== "string") return this.error(id, -32602, "Invalid params", "protocolVersion");
    if (!SUPPORTED_VERSIONS.includes(version)) {
      return this.error(id, -32602, "Invalid params", { supportedVersions: SUPPORTED_VERSIONS });
    }
    return {
      status: 200,
      body: {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: version,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
          instructions: INSTRUCTIONS,
        },
      },
    };
  }

  private async call(id: RpcId, params: unknown, auth: McpAuth): Promise<McpOutcome> {
    const input = params as { name?: unknown; arguments?: unknown } | null;
    const tool = MCP_TOOLS.find((t) => t.name === input?.name);
    if (!tool) return this.error(id, -32602, "Invalid params", "name");
    if (!auth.scopes.includes(tool.scope)) {
      return this.toolResult(id, `This grant does not carry the ${tool.scope} scope`, true);
    }
    let args: Record<string, string>;
    try {
      args = validateToolArgs(tool, input?.arguments);
    } catch (err) {
      if (err instanceof ToolInputError) return this.toolResult(id, err.message, true);
      throw err;
    }
    try {
      return this.toolResult(id, JSON.stringify(await this.run(tool, args, auth)), false);
    } catch (err) {
      // Only deliberate, user-facing failures cross the boundary; anything else
      // is logged and answered generically so an internal error can't leak.
      if (err instanceof HttpException) {
        const body = err.getResponse();
        const message = typeof body === "string" ? body : (body as { message?: unknown }).message;
        return this.toolResult(id, typeof message === "string" ? message : err.message, true);
      }
      this.logger.warn(`tool ${tool.name} failed: ${(err as Error)?.message ?? "unknown"}`);
      return this.toolResult(id, "The tool could not complete this request", true);
    }
  }

  private run(tool: McpTool, args: Record<string, string>, auth: McpAuth): Promise<unknown> {
    switch (tool.name) {
      case "peridot.get_identity":
        return this.identity(auth.pid);
      case "agent_id.link_start":
        return this.links.start(auth.pid, { holderAddress: args.holderAddress, reportedName: args.reportedName });
      case "agent_id.link_finish":
        return this.links.finish(auth.pid, {
          challengeId: args.challengeId,
          signature: args.signature,
          registryTxHash: args.registryTxHash,
        });
      default:
        throw new ToolInputError("unknown tool");
    }
  }

  /** Bounded on purpose: no emails, no keys, no other identities, capped lists. */
  private async identity(pid: string): Promise<{
    pid: string;
    displayName: string | null;
    providers: string[];
    agentLinks: AgentLinkView[];
  }> {
    const [profile, credentials, agentLinks] = await Promise.all([
      this.prisma.profile.findUnique({ where: { pid }, select: { displayName: true } }),
      this.prisma.identityCredential.findMany({ where: { pid }, select: { provider: true }, take: 20 }),
      this.links.list(pid),
    ]);
    return {
      pid,
      displayName: profile?.displayName ?? null,
      providers: credentials.map((c) => c.provider),
      agentLinks: agentLinks.slice(0, 10),
    };
  }

  private toolResult(id: RpcId, text: string, isError: boolean): McpOutcome {
    return {
      status: 200,
      body: {
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) },
      },
    };
  }

  private error(id: RpcId, code: number, message: string, data?: unknown): McpOutcome {
    return { status: 200, body: { jsonrpc: "2.0", id, error: { code, message, ...(data === undefined ? {} : { data }) } } };
  }
}

function toolEntry(tool: McpTool): Record<string, unknown> {
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: { readOnlyHint: tool.readOnly, destructiveHint: false, openWorldHint: false },
  };
}
