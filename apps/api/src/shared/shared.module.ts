import { Global, Module } from "@nestjs/common";
import { PrismaModule } from "./db/prisma.module";
import { SecurityModule } from "./security/security-event.module";
import { RevocationMonitor } from "./revocation-monitor.service";

/**
 * Cross-cutting infrastructure every domain module needs. Global so a module
 * imports infra once and never reaches into another module for it.
 */
@Global()
@Module({
  imports: [PrismaModule, SecurityModule],
  providers: [RevocationMonitor],
  exports: [PrismaModule, SecurityModule, RevocationMonitor],
})
export class SharedModule {}
