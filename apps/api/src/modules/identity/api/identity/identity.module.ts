import { Module } from "@nestjs/common";
import { IdentityController } from "./identity.controller";
import { IdentityService } from "../../services/identity/identity.service";

@Module({
  controllers: [IdentityController],
  providers: [IdentityService],
})
export class IdentityModule {}
