// The MCP resource endpoint (apps/docs/insight.mdx).
//
// POST only, one JSON-RPC message per request, JSON response mode. GET and
// DELETE answer 405 because this server is stateless: there is no SSE stream to
// open and no session to terminate.
import { Body, Controller, Delete, Get, Post, Req, Res, UseGuards } from "@nestjs/common";
import { Request, Response } from "express";
import { McpAuthGuard, type McpAuth } from "./mcp-auth.guard";
import { MainnetOnlyGuard } from "../../../../shared/mainnet-only.guard";
import { McpService } from "../../services/mcp/mcp.service";

type McpRequest = Request & { mcpAuth?: McpAuth };

@Controller("mcp")
@UseGuards(MainnetOnlyGuard, McpAuthGuard)
export class McpController {
  constructor(private readonly mcp: McpService) {}

  @Post()
  async post(@Req() req: McpRequest, @Body() body: unknown, @Res() res: Response): Promise<void> {
    res.setHeader("Cache-Control", "no-store");
    const outcome = await this.mcp.handle(body, req.mcpAuth as McpAuth);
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
