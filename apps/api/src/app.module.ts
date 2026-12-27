import { MarketModule } from "./modules/money/api/market/market.module";
import { Global, Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { EtagInterceptor } from "./shared/etag.interceptor";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { BoundedThrottlerStorage } from "./shared/throttler-storage";
import { AUTH_THROTTLER, authThrottleTracker, skipIfAnon, skipIfAuthed, skipUnlessAuthThrottle, USER_THROTTLER, userThrottleTracker } from "./shared/user-throttle";
import { AccountModule } from "./modules/money/api/account/account.module";
import { AdminModule } from "./modules/money/api/admin/admin.module";
import { AuthModule } from "./modules/identity/api/auth/auth.module";
import { BatchQueueModule } from "./modules/money/api/batch-queue/batch-queue.module";
import { CredentialModule } from "./modules/identity/api/credentials/credential.module";
import { EnvModule } from "./modules/platform/api/env/env.module";
import { ExperienceModule } from "./modules/profile/api/experience/experience.module";
import { FeeModule } from "./modules/money/api/fee/fee.module";
import { XP_INTAKE_APP_PID_THROTTLER, XP_INTAKE_APP_THROTTLER, skipUnlessIntake, xpIntakeAppPidTracker, xpIntakeAppTracker } from "./modules/profile/services/experience/rate-limit";
import { FiatModule } from "./modules/money/api/fiat/fiat.module";
import { IdentityModule } from "./modules/identity/api/identity/identity.module";
import { IntentModule } from "./modules/money/api/intent/intent.module";
import { OpenApiModule } from "./modules/platform/api/openapi/openapi.module";
import { PermissionsModule } from "./modules/identity/api/permissions/permissions.module";
import { PidsModule } from "./modules/identity/api/pids/pids.module";
import { ProfileModule } from "./modules/profile/api/profile/profile.module";
import { PrismaModule } from "./shared/db/prisma.module";
import { SecurityModule } from "./shared/security/security-event.module";
import { SessionKeysModule } from "./modules/identity/api/session-keys/session-keys.module";
import { WalletModule } from "./modules/money/api/wallet/wallet.module";
import { HealthModule } from "./modules/platform/api/health/health.module";
import { McpModule } from "./modules/identity/api/mcp/mcp.module";
import { OAuthModule } from "./modules/identity/api/oauth/oauth.module";
import { AgentPaymentsModule } from "./modules/money/api/agent-payments/agent-payments.module";
import { AgentPaymentsService } from "./modules/money/services/agent-payments/agent-payments.service";
import { AGENT_PAYMENTS_PORT } from "./shared/agent-payments";
import { WALLET_PORTFOLIO_PORT } from "./shared/portfolio";
import { PortfolioProvidersModule } from "./modules/money/api/portfolio/portfolio.module";
import { WalletPortfolioService } from "./modules/money/services/wallet/portfolio.service";

/** Global throttler tiers (exported so HTTP tests exercise the real policy). */
export const THROTTLER_CONFIG = [
  { name: "default", ttl: 60000, limit: 300, skipIf: skipIfAuthed },
  { ...USER_THROTTLER, skipIf: skipIfAnon, getTracker: userThrottleTracker },
  // M2: auth/OTP routes carry a dedicated tier that no authenticated session
  // can skip (`skipIfAuthed` only governs the default tier).
  { ...AUTH_THROTTLER, skipIf: skipUnlessAuthThrottle, getTracker: authThrottleTracker },
  { ...XP_INTAKE_APP_THROTTLER, skipIf: skipUnlessIntake, getTracker: xpIntakeAppTracker },
  { ...XP_INTAKE_APP_PID_THROTTLER, skipIf: skipUnlessIntake, getTracker: xpIntakeAppPidTracker },
];

/**
 * Composition-root wiring for the narrow Agent Payments seam (PRD §3):
 * identity MCP injects the shared token, money provides the implementation.
 * Neither module imports the other.
 */
@Global()
@Module({
  imports: [AgentPaymentsModule],
  providers: [{ provide: AGENT_PAYMENTS_PORT, useExisting: AgentPaymentsService }],
  exports: [AGENT_PAYMENTS_PORT],
})
class AgentPaymentsBridgeModule {}

/**
 * Composition-root wiring for the read-only portfolio seam: identity MCP
 * injects the shared token, money provides the implementation.
 */
@Global()
@Module({
  imports: [PortfolioProvidersModule],
  providers: [{ provide: WALLET_PORTFOLIO_PORT, useExisting: WalletPortfolioService }],
  exports: [WALLET_PORTFOLIO_PORT],
})
class WalletPortfolioBridgeModule {}

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    // ANT-441 M3 (Tobias F5): intake inner tiers below the global default —
    // per-app (60/min) and per-app+subject (30/min), keyed by rate-limit.ts
    // trackers (client_id from the body, IP fallback when absent).
    // Per-user vs anonymous buckets: a verified session/app token skips the
    // per-IP bucket and counts against its own PID bucket (1500/min) instead;
    // anonymous requests keep the per-IP 300/min bucket. Page-flipping while
    // logged in can never trip the anonymous budget, and a forged `sub`
    // falls back to the IP bucket (see user-throttle.ts).
    ThrottlerModule.forRoot({ throttlers: THROTTLER_CONFIG, storage: new BoundedThrottlerStorage() }),
    PrismaModule,
    MarketModule,
    HealthModule,
    AuthModule,
    IdentityModule,
    ProfileModule,
    WalletModule,
    AccountModule,
    AdminModule,
    BatchQueueModule,
    CredentialModule,
    EnvModule,
    ExperienceModule,
    FeeModule,
    FiatModule,
    IntentModule,
    PermissionsModule,
    PidsModule,
    SessionKeysModule,
    SecurityModule,
    OpenApiModule,
    OAuthModule,
    McpModule,
    AgentPaymentsBridgeModule,
    WalletPortfolioBridgeModule,
  ],
  providers: [
    // ANT-285(a): the ThrottlerModule limit (300/min default) is inert without
    // a guard. Global guard = secure by default; per-route @Throttle()
    // overrides (e.g. 10/min on OTP/auth) still apply. Least-privilege:
    // every route is rate-limited unless explicitly skipped.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    // GET reads answer `304 Not Modified` when the caller already holds the
    // body (ETag). Cheap bandwidth win for every client, no per-route work.
    { provide: APP_INTERCEPTOR, useClass: EtagInterceptor },
  ],
})
export class AppModule {}
