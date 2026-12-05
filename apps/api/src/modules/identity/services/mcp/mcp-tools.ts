// The MCP tool surface (docs/plan/07-agent-integration.md S3).
//
// Declared as data, not as code paths: the name, the scope it needs and the
// argument schema live in one place, so a tool cannot be added without stating
// what it costs the user. Only tools that exist are listed — the payment tools
// arrive with the payment stage, not before.
import type { McpScope } from "../oauth/mcp-clients";

interface StringProp {
  type: "string";
  description: string;
  pattern?: string;
  maxLength?: number;
}

export interface McpTool {
  name: string;
  title: string;
  description: string;
  /** Scope the grant must carry. Checked per call, never inferred from the token alone. */
  scope: McpScope;
  readOnly: boolean;
  inputSchema: {
    type: "object";
    properties: Record<string, StringProp>;
    required: string[];
    additionalProperties: false;
  };
}

const HOLDER = "^0x[0-9a-fA-F]{40}$";
const HASH32 = "^0x[0-9a-fA-F]{64}$";
const UUID = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";

export const MCP_TOOLS: McpTool[] = [
  {
    name: "peridot.get_identity",
    title: "Get PeridotID identity",
    description:
      "Read the identity this grant belongs to: PID, display name, linked credential providers and Agent ID attachment status. Never returns emails, keys or balances of other identities.",
    scope: "wallet:read",
    readOnly: true,
    inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
  },
  {
    name: "agent_id.link_start",
    title: "Start Agent ID link",
    description:
      "Create a single-use EIP-712 signing request that attaches a Binance Agent ID holder address to this identity. Returns the typed data to sign in the holder's own wallet; nothing is linked yet.",
    scope: "agent:link",
    readOnly: false,
    inputSchema: {
      type: "object",
      properties: {
        reportedName: {
          type: "string",
          description: "The Agent ID name as the owner claims it. Display metadata only — nothing resolves it.",
          maxLength: 64,
        },
        holderAddress: { type: "string", description: "Agent ID holder address (0x…).", pattern: HOLDER },
      },
      required: ["reportedName", "holderAddress"],
      additionalProperties: false,
    },
  },
  {
    name: "agent_id.link_finish",
    title: "Finish Agent ID link",
    description:
      "Submit the holder's EIP-712 signature for a pending request. The server verifies the signature and re-reads holder status on chain; the link stays proof_verified until the registry transaction confirms.",
    scope: "agent:link",
    readOnly: false,
    inputSchema: {
      type: "object",
      properties: {
        challengeId: { type: "string", description: "Challenge id returned by agent_id.link_start.", pattern: UUID },
        signature: { type: "string", description: "EIP-712 signature (0x…), EOA or ERC-1271.", pattern: "^0x[0-9a-fA-F]{2,4096}$" },
        registryTxHash: {
          type: "string",
          description: "Optional hash of the holder's PeridotAgentRegistry.link transaction.",
          pattern: HASH32,
        },
      },
      required: ["challengeId", "signature"],
      additionalProperties: false,
    },
  },
];

/** Invalid arguments. A tool error (isError), never a protocol error. */
export class ToolInputError extends Error {}

/**
 * Enforce the declared schema server-side. The JSON Schema is a promise to the
 * client; this is the check that keeps it. Unknown keys are rejected so a tool
 * argument can never be smuggled past the definition.
 */
export function validateToolArgs(tool: McpTool, raw: unknown): Record<string, string> {
  if (raw === undefined || raw === null) raw = {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new ToolInputError("arguments must be an object");
  const args = raw as Record<string, unknown>;
  for (const key of Object.keys(args)) {
    if (!(key in tool.inputSchema.properties)) throw new ToolInputError(`unknown argument: ${key}`);
  }
  const out: Record<string, string> = {};
  for (const key of tool.inputSchema.required) {
    if (typeof args[key] !== "string" || !(args[key] as string).length) {
      throw new ToolInputError(`${key} is required`);
    }
  }
  for (const [key, prop] of Object.entries(tool.inputSchema.properties)) {
    const value = args[key];
    if (value === undefined) continue;
    if (typeof value !== "string") throw new ToolInputError(`${key} must be a string`);
    if (prop.maxLength !== undefined && value.length > prop.maxLength) {
      throw new ToolInputError(`${key} is longer than ${prop.maxLength} characters`);
    }
    if (prop.pattern !== undefined && !new RegExp(prop.pattern).test(value)) {
      throw new ToolInputError(`${key} is malformed`);
    }
    out[key] = value;
  }
  return out;
}
