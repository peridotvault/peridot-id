// The MCP resource endpoint (apps/docs/insight.mdx).
//
// POST only, one JSON-RPC message per request, JSON response mode. GET and
// DELETE answer 405 because this server is stateless: there is no SSE stream to
// open and no session to terminate.
import { Body, Controller, Delete, Get, Post, Req, Res, UseGuards } from "@nestjs/common";
import { Request, Response } from "express";
import { McpAuthGuard, type McpAuth } from "./mcp-auth.guard";
import { MainnetOnlyGuard } from "../../../../shared/mainnet-only.guard";
import {
  DEFAULT_MCP_PROTOCOL_VERSION,
  McpService,
  SUPPORTED_MCP_PROTOCOL_VERSIONS,
} from "../../services/mcp/mcp.service";

type McpRequest = Request & { mcpAuth?: McpAuth };

const SUPPORTED_VERSIONS: readonly string[] = SUPPORTED_MCP_PROTOCOL_VERSIONS;

/** Streamable HTTP: the client must accept JSON (or a wildcard). */
function acceptsJson(header: string | undefined): boolean {
  if (!header) return false;
  return header.split(",").some((part) => {
    const mediaType = part.split(";")[0].trim().toLowerCase();
    return mediaType === "application/json" || mediaType === "application/*" || mediaType === "*/*";
  });
}

@Controller("mcp")
@UseGuards(MainnetOnlyGuard)
export class McpController {
  constructor(private readonly mcp: McpService) {}

  @Post()
  @UseGuards(McpAuthGuard)
  async post(@Req() req: McpRequest, @Body() body: unknown, @Res() res: Response): Promise<void> {
    res.setHeader("Cache-Control", "no-store");
    // Transport checks (Streamable HTTP): 415 wrong media type, 406 unacceptable
    // Accept, 400 an MCP-Protocol-Version this server does not support.
    const contentType = String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
    if (contentType !== "application/json") {
      res.status(415).json({ error: "unsupported_media_type" });
      return;
    }
    if (!acceptsJson(req.headers.accept)) {
      res.status(406).json({ error: "not_acceptable" });
      return;
    }
    const rawVersion = req.headers["mcp-protocol-version"];
    const headerVersion = (Array.isArray(rawVersion) ? rawVersion[0] : rawVersion)?.trim();
    const protocolVersion =
      headerVersion === undefined || headerVersion === "" ? DEFAULT_MCP_PROTOCOL_VERSION : headerVersion;
    if (!SUPPORTED_VERSIONS.includes(protocolVersion)) {
      res.status(400).json({ error: "unsupported_protocol_version" });
      return;
    }
    const outcome = await this.mcp.handle(body, req.mcpAuth as McpAuth, protocolVersion);
    if (outcome.body === undefined) {
      res.status(outcome.status).end();
      return;
    }
    res.status(outcome.status).json(outcome.body);
  }

  @Get()
  get(@Res() res: Response): void {
    res.setHeader("Allow", "POST").status(405).json({ error: "method_not_allowed" });
  }

  @Delete()
  remove(@Res() res: Response): void {
    res.setHeader("Allow", "POST").status(405).json({ error: "method_not_allowed" });
  }
}
