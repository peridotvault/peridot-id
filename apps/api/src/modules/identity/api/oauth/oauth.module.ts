import { SharedModule } from "../../../../shared/shared.module";
import { Module } from "@nestjs/common";
import { JwtModule } from "@nestjs/jwt";
import { OAuthController, OAuthGrantsController } from "./oauth.controller";
import { OAuthService } from "../../services/oauth/oauth.service";

@Module({
  imports: [JwtModule.register({}), SharedModule],
  controllers: [OAuthController, OAuthGrantsController],
  providers: [OAuthService],
  exports: [OAuthService],
})
export class OAuthModule {}
