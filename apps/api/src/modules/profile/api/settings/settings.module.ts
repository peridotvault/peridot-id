import { SharedModule } from "../../../../shared/shared.module";
// ANT-456 — settings module: SystemSetting reads/writes + XP domain
// accessors + admin settings routes. Imported by ExperienceModule (which
// additionally hosts the backfill-run controller/service next to the
// PolicyBackfillService it orchestrates) and by AppModule (admin routes).

import { Module } from "@nestjs/common";
import { SettingsAdminController } from "./settings-admin.controller";
import { SettingsService } from "../../services/settings/settings.service";
import { XpSettingsService } from "../../services/settings/xp-settings.service";

@Module({
  imports: [SharedModule],
  controllers: [SettingsAdminController],
  providers: [SettingsService, XpSettingsService],
  exports: [SettingsService, XpSettingsService],
})
export class SettingsModule {}
