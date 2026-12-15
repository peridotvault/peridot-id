// The MCP tool surface (apps/docs/insight.mdx).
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

export const MCP_TOOLS: McpTool[] = [
  {
    name: "peridot.get_identity",
    title: "Get PeridotID identity",
    description:
      "Read the identity this grant belongs to: PID, display name and linked credential providers. Never returns emails, keys or balances of other identities.",
    scope: "wallet:read",
    readOnly: true,
    inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
  },
  {
    name: "peridot.get_class_recommendations",
    title: "Get asset class recommendations",
    description:
      "Read PeridotID's Asset Classification research v1: risk presets, historical holding-period evidence and the top catalog tokens per asset class. Use it to explain allocation and suggest tokens; it never reads balances or executes trades. Link the user to the wallet to review a personal rebalance plan.",
    scope: "wallet:read",
    readOnly: true,
    inputSchema: {
      type: "object",
      properties: {
        class: {
          type: "string",
          description: "Optional asset class key, e.g. cryptoLarge, cryptoEtf, gold, stable.",
          pattern: "^[A-Za-z0-9]{1,32}$",
        },
        limit: {
          type: "string",
          description: "Top tokens per class, 1–10 (default 3).",
          pattern: "^[0-9]{1,2}$",
        },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: "peridot.get_rebalance_preferences",
    title: "Get rebalance preferences",
    description:
      "Read the user's saved Insight rebalance preferences: risk level (1–10) and per-asset-class target token symbols (e.g. Stablecoins: [USDC, USDT]). Includes a wallet link for review.",
    scope: "wallet:read",
    readOnly: true,
    inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
  },
  {
    name: "peridot.set_rebalance_preferences",
    title: "Update rebalance preferences",
    description:
      "Update the user's saved rebalance preferences. Only preferences are written — this tool cannot move funds, sign, or execute swaps. The user still reviews and signs every trade in the PeridotID wallet.",
    scope: "rebalance:write",
    readOnly: false,
    inputSchema: {
      type: "object",
      properties: {
        risk_level: {
          type: "string",
          description: "Optional risk level 1–10, half steps allowed (e.g. 6 or 6.5).",
          pattern: "^[1-9](\\.[05])?$|^10(\\.0)?$",
        },
        targets: {
          type: "string",
          description: "Optional JSON object mapping bucket to symbols, e.g. {\"Stablecoins\":[\"USDC\",\"USDT\"]}.",
          maxLength: 4000,
        },
      },
      required: [],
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
