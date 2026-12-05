import { SharedModule } from "../../../../shared/shared.module";
import { Module } from "@nestjs/common";
import { BackfillRunService } from "../../services/settings/backfill-run.service";
import { BackfillRunController } from "../settings/settings-admin.controller";
import { SettingsModule } from "../settings/settings.module";
import { AppCredentialGuard } from "../../../../shared/guards/app-credential.guard";
import { AppXpTasksController } from "./app-xp-tasks.controller";
import { IntakeThrottleAlertFilter } from "./intake-throttle.filter";
import { EventsController } from "./events.controller";
import { EventsService } from "../../services/experience/events.service";
import { EvidenceService } from "../../services/experience/evidence.service";
import { ExperienceAdminController } from "./experience-admin.controller";
import { ExperienceAdminService } from "../../services/experience/experience-admin.service";
import { ExperiencePoliciesService } from "../../services/experience/experience-policies.service";
import { ExperienceTasksService } from "../../services/experience/experience-tasks.service";
import { LedgerService } from "../../services/experience/ledger.service";
import { LevelsController } from "./levels.controller";
import { LevelsService } from "../../services/experience/levels.service";
import { PolicyBackfillService } from "../../services/experience/policy-backfill.service";
import { QuotaService } from "../../services/experience/quota.service";
import { VerificationService } from "../../services/experience/verification.service";

/**
 * ANT-89 M1 — Leveling Core. Controllers: read-only Level API.
 * Exported for profile read integration (level summary) and the M3 event
 * pipeline (award primitive + permission/quota checks).
 *
 * M2 adds the admin experience API (Role.admin + audit actor everywhere).
 *
 * M3 adds the event intake pipeline (EventsController/EventsService,
 * server-to-server AppCredentialGuard only — never JwtAuthGuard) plus the
 * R4 policy-backfill tooling. Intake awarding is gated only by the
 * xp.suspend.* kill-switches; migration execution stays behind
 * PID_XP_MIGRATION_ENABLED (exact "true").
 */
@Module({
  imports: [SharedModule, SettingsModule],
  controllers: [LevelsController, ExperienceAdminController, EventsController, BackfillRunController, AppXpTasksController],
  providers: [
    LevelsService,
    LedgerService,
    QuotaService,
    VerificationService,
    EvidenceService,
    EventsService,
    ExperienceAdminService,
    ExperiencePoliciesService,
    ExperienceTasksService,
    PolicyBackfillService,
    BackfillRunService,
    AppCredentialGuard,
    IntakeThrottleAlertFilter,
  ],
  exports: [LevelsService, LedgerService, QuotaService, VerificationService, EvidenceService, EventsService, ExperienceAdminService, PolicyBackfillService, BackfillRunService],
})
export class ExperienceModule {}
