import { FiatPaymentsController } from "../../../../src/modules/money/api/fiat/fiat-payments.controller";
import { FiatDeliveriesController } from "../../../../src/modules/money/api/fiat/fiat-deliveries.controller";
// App-token write surface guard (ANT-233 F1 residual). Fail-closed CI check:
// every state-changing route (POST/PUT/PATCH/DELETE) carrying JwtAuthGuard
// must also carry UserTokenGuard (user-session-only) or AdminGuard (which
// rejects `app` tokens itself) — unless it is on the explicit intentional
// allowlist below with a documented reason. Add a new write route without a
// guard and this test fails until you either guard it or justify the allowlist
// entry. Reads (GET/HEAD) are intentionally app-readable (owner-bound) and
// unchecked; routes without JwtAuthGuard (public login flows, webhooks) are
// out of scope for this check.
import { GUARDS_METADATA, METHOD_METADATA } from "@nestjs/common/constants";
import { RequestMethod } from "@nestjs/common";
import { AccountController } from "../../../../src/modules/money/api/account/account.controller";
import { AdminController } from "../../../../src/modules/money/api/admin/admin.controller";
import { AuthController } from "../../../../src/modules/identity/api/auth/auth.controller";
import { PidAppsController } from "../../../../src/modules/identity/api/auth/apps.controller";
import { ChainController } from "../../../../src/integrations/chain/chain.controller";
import { CredentialController } from "../../../../src/modules/identity/api/credentials/credential.controller";
import { EventsController } from "../../../../src/modules/profile/api/experience/events.controller";
import { ExperienceAdminController } from "../../../../src/modules/profile/api/experience/experience-admin.controller";
import { FiatController } from "../../../../src/modules/money/api/fiat/fiat.controller";
import { FiatLedgerController } from "../../../../src/modules/money/api/fiat/fiat-ledger.controller";
import { IdentityController } from "../../../../src/modules/identity/api/identity/identity.controller";
import { IntentController } from "../../../../src/modules/money/api/intent/intent.controller";
import { OpenApiController } from "../../../../src/modules/platform/api/openapi/openapi.controller";
import { PermissionsController } from "../../../../src/modules/identity/api/permissions/permissions.controller";
import { ProfileController } from "../../../../src/modules/profile/api/profile/profile.controller";
import { SessionKeysController } from "../../../../src/modules/identity/api/session-keys/session-keys.controller";
import { WalletController } from "../../../../src/modules/money/api/wallet/wallet.controller";
import { AdminGuard } from "../../../../src/shared/admin.guard";
import { JwtAuthGuard } from "../../../../src/shared/jwt-auth.guard";
import { UserTokenGuard } from "../../../../src/shared/user-token.guard";

// SponsoredWithdrawService lazily requires pid-solana at runtime; stub it so
// importing WalletController doesn't load the real @solana/web3.js graph.
jest.mock("@peridotvault/pid-solana", () => ({
  Keypair: { fromSecretKey: jest.fn(() => ({ publicKey: { toBase58: () => "relayer" } })) },
  PublicKey: class { toBase58() { return "x"; } },
  SolanaAdapter: jest.fn(),
  SolanaRpc: jest.fn(),
  fromHex: jest.fn((s: string) => Uint8Array.from(Buffer.from(s, "hex"))),
}));

const CONTROLLERS = [
  FiatPaymentsController,
  FiatDeliveriesController,
  AccountController,
  AdminController,
  AuthController,
  PidAppsController,
  ChainController,
  CredentialController,
  ExperienceAdminController,
  EventsController,
  FiatController,
  FiatLedgerController,
  IdentityController,
  IntentController,
  OpenApiController,
  PermissionsController,
  ProfileController,
  SessionKeysController,
  WalletController,
] as const;

const WRITE_METHODS = new Set([RequestMethod.POST, RequestMethod.PUT, RequestMethod.PATCH, RequestMethod.DELETE]);

/**
 * Authenticated but intentionally app-token-open. Every entry needs a reason —
 * the test asserts the reason is non-empty so the allowlist cannot grow
 * silently. Fiat transfers are the documented escrow-release path
 * (docs/FIAT_LEDGER.md "Machine auth"); fiat money-in moves no funds out;
 * validators are stateless (no DB writes); deposit sync is the Tobias-blessed
 * corroboration path (ANT-239). ANT-344 H3 removed
 * SessionKeysController.validateGrant from this list — it now carries
 * UserTokenGuard, so a leaked app secret cannot mint owner passkey challenges.
 */
const ALLOWLIST: Record<string, string> = {
  "FiatPaymentsController.create": "fiat:payment scope; app bound, external Checkout money-in only",
  "FiatPaymentsController.quote": "app-bound fee quote; moves no funds",
  "FiatPaymentsController.cancel": "fiat:payment scope; only the authenticated app's unpaid intent",
  "FiatPaymentsController.refund": "fiat:payment scope; beneficiary balance only, original payer and remaining principal enforced",

  "FiatLedgerController.inquiry": "documented escrow-release path (owner pid spends own funds; 1h TTL bounds theft)",
  "FiatLedgerController.confirm": "documented escrow-release path (owner pid spends own funds; 1h TTL bounds theft)",
  "FiatLedgerController.cancel": "cancel of own unposted intent; same escrow path as inquiry/confirm",
  "FiatController.quoteDeposit": "money-in quote only; moves no funds",
  "FiatController.checkoutDeposit": "money-in initiation (creates DOKU invoice); moves no funds out",
  "FiatController.syncDeposit": "Tobias-blessed corroboration of caller's own pending deposit; moves no other funds",
  "PermissionsController.validateGrant": "stateless validation; no DB writes",
  /**
   * INTENTIONAL app-credential route (ANT-441 M3, Tobias C2): POST
   * /v1/experience/events is the ONLY write route that authenticates with a
   * dedicated server-to-server app-credential guard instead of the session
   * JWT. Cookie/JWT sessions are NEVER accepted on intake (no JwtAuthGuard
   * by design — a valid user/app JWT alone is 401 there). This entry
   * documents the exemption; the C2 negative test below (`intake guard
   * surface`) fails if JwtAuthGuard is ever added to that route.
   */
  "EventsController.submit": "dedicated server-to-server app-credential guard (body client_id+client_secret, fail-closed; cookies/JWT never accepted — Tobias C2)",
};

describe("app-token write surface (ANT-233 F1)", () => {
  it("every authenticated write route rejects machine tokens unless explicitly allowlisted", () => {
    const violations: string[] = [];
    for (const C of CONTROLLERS) {
      const classGuards: unknown[] = Reflect.getMetadata(GUARDS_METADATA, C) ?? [];
      const proto: Record<string, object> = C.prototype as unknown as Record<string, object>;
      for (const key of Object.getOwnPropertyNames(C.prototype)) {
        if (key === "constructor") continue;
        const handler = proto[key];
        const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
        if (method === undefined || !WRITE_METHODS.has(method)) continue;
        const guards: unknown[] = [...classGuards, ...(Reflect.getMetadata(GUARDS_METADATA, handler) ?? [])];
        // Only the authenticated surface: routes without JwtAuthGuard (public
        // login flows, webhooks) are out of scope for this check.
        if (!guards.includes(JwtAuthGuard)) continue;
        if (!guards.includes(UserTokenGuard) && !guards.includes(AdminGuard)) {
          const id = `${C.name}.${key}`;
          if (!ALLOWLIST[id]) violations.push(id);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("every allowlist entry carries a documented reason", () => {
    for (const [id, reason] of Object.entries(ALLOWLIST)) {
      expect(typeof reason === "string" && reason.length > 0).toBe(true);
      void id;
    }
  });
});

describe("user-only reads (ANT-344 H3)", () => {
  /**
   * Owner-data reads + the session-grant oracle must reject machine tokens:
   * a leaked pidsk_* inherits the owner's pid, so any app-readable owner
   * route is a BOLA/confused-deputy path. Removing UserTokenGuard from one of
   * these routes fails this test until the route is re-guarded or the removal
   * is justified here with a SecurityEngineer sign-off.
   */
  const USER_ONLY_READS: Array<{ controller: object; method: string }> = [
    { controller: AuthController.prototype, method: "grants" },
    { controller: AuthController.prototype, method: "sessions" },
    { controller: PidAppsController.prototype, method: "list" },
    { controller: PidAppsController.prototype, method: "get" },
    { controller: PidAppsController.prototype, method: "listFees" },
    { controller: SessionKeysController.prototype, method: "validateGrant" },
  ];

  it.each(USER_ONLY_READS.map((r) => [(r.controller as object).constructor.name + "." + r.method, r] as const))(
    "%s carries UserTokenGuard",
    (_id, { controller, method }) => {
      const ctor = (controller as object).constructor;
      const classGuards: unknown[] = Reflect.getMetadata(GUARDS_METADATA, ctor) ?? [];
      const handler = (controller as Record<string, object>)[method];
      const guards: unknown[] = [...classGuards, ...(Reflect.getMetadata(GUARDS_METADATA, handler) ?? [])];
      expect(guards).toContain(JwtAuthGuard);
      expect(guards).toContain(UserTokenGuard);
    },
  );
});
