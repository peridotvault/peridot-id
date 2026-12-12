import { Module } from "@nestjs/common";
import { OAuthModule } from "../oauth/oauth.module";
import { McpAuthGuard } from "./mcp-auth.guard";
import { McpController } from "./mcp.controller";
import { McpService } from "../../services/mcp/mcp.service";

@Module({
  imports: [OAuthModule],
  controllers: [McpController],
  providers: [McpService, McpAuthGuard],
})
export class McpModule {}
