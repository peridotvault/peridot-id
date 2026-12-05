import { Module } from "@nestjs/common";
import { AgentModule } from "../agent/agent.module";
import { OAuthModule } from "../oauth/oauth.module";
import { McpAuthGuard } from "./mcp-auth.guard";
import { McpController } from "./mcp.controller";
import { McpService } from "../../services/mcp/mcp.service";

@Module({
  imports: [AgentModule, OAuthModule],
  controllers: [McpController],
  providers: [McpService, McpAuthGuard],
})
export class McpModule {}
