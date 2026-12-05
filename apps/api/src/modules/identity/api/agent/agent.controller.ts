// Browser-side Agent ID attachment. Machine (MCP) tokens reach only the scoped
// agent tools added in a later stage — never these user-session writes.
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, UseGuards } from "@nestjs/common";
import { ThrottlerGuard } from "@nestjs/throttler";
import { AuthenticatedUser, CurrentUser } from "../../../../shared/current-user.decorator";
import { JwtAuthGuard } from "../../../../shared/jwt-auth.guard";
import { UserTokenGuard } from "../../../../shared/user-token.guard";
import { AgentLinkService, type AgentLinkStartView, type AgentLinkView } from "../../services/agent/agent-link.service";
import { AgentLinkFinishDto, AgentLinkStartDto, AgentRegistryCheckDto } from "../../schemas/agent/dto/agent-link.dto";

@Controller("v1/agent")
@UseGuards(ThrottlerGuard)
export class AgentController {
  constructor(private readonly links: AgentLinkService) {}

  @Get("links")
  @UseGuards(JwtAuthGuard)
  list(@CurrentUser() user: AuthenticatedUser): Promise<AgentLinkView[]> {
    return this.links.list(user.pid);
  }

  @Post("links/challenges")
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  start(@CurrentUser() user: AuthenticatedUser, @Body() dto: AgentLinkStartDto): Promise<AgentLinkStartView> {
    return this.links.start(user.pid, dto);
  }

  @Post("links")
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  finish(@CurrentUser() user: AuthenticatedUser, @Body() dto: AgentLinkFinishDto): Promise<AgentLinkView> {
    return this.links.finish(user.pid, dto);
  }

  /** Re-check the holder's registry transaction, e.g. after it confirms. */
  @Post("links/:id/registry")
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  checkRegistry(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: AgentRegistryCheckDto,
  ): Promise<AgentLinkView> {
    return this.links.checkRegistry(user.pid, id, dto.registryTxHash);
  }

  @Delete("links/:id")
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  unlink(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
  ): Promise<{ revoked: boolean }> {
    return this.links.unlink(user.pid, id);
  }
}
