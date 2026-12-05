import { SharedModule } from "../../../../shared/shared.module";
import { Module } from "@nestjs/common";
import { CredentialController } from "./credential.controller";
import { CredentialService } from "../../services/credentials/credential.service";

@Module({
  imports: [SharedModule],
  controllers: [CredentialController],
  providers: [CredentialService],
  exports: [CredentialService],
})
export class CredentialModule {}
