import { FiatActivityController } from "./fiat-activity.controller";
import { FiatActivityModule } from "../../services/fiat/fiat-activity.module";
import { SharedModule } from "../../../../shared/shared.module";
import { FiatDeliveriesController } from "./fiat-deliveries.controller";
import { FiatPaymentsService } from "../../services/fiat/fiat-payments.service";
import { FiatPaymentsController } from "./fiat-payments.controller";
import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { DokuSubAccountProvider } from "@peridotvault/pid-payments";
import { CHECKOUT_ADAPTERS, CHECKOUT_CLIENT } from "../../services/fiat/checkout-client.token";
import { createCheckoutAdapters, type CheckoutAdapterConfig } from "../../services/fiat/checkout-adapters";
import { FaucetController } from "./faucet.controller";
import { FiatController } from "./fiat.controller";
import { FiatLedgerController } from "./fiat-ledger.controller";
import { FiatLedgerChainService } from "../../services/fiat/fiat-ledger-chain.service";
import { FiatLedgerEventsService } from "../../services/fiat/fiat-ledger-events.service";
import { FiatLedgerService } from "../../services/fiat/fiat-ledger.service";
import { FiatSubAccountService } from "../../services/fiat/fiat-subaccount.service";
import { PaymentFeeService } from "../../services/fiat/payment-fee.service";
import { SUBACCOUNT_PROVIDER } from "../../services/fiat/subaccount-provider.token";

/**
 * Faucet gate flag (ANT-290 contract, deploy/compose.yaml): the faucet route
 * is registered IFF `PID_FAUCET_ENABLED` is exactly `"true"`. Anything else
 * (unset, "false", any other string) ⇒ route absent ⇒ 404, zero ledger
 * writes. Fail-closed default: compose passes `false` unless the sandbox
 * deploy sets `true`. The controller + service re-check at runtime in case
 * the env changed after boot (defense in depth). Never gate on DOKU_MODE —
 * it defaults to sandbox and would fail open.
 */
const FAUCET_ENABLED = process.env.PID_FAUCET_ENABLED === "true";

/** Env → adapter config (same DOKU credentials as the legacy Sub-Account). */
function checkoutConfig(config: ConfigService): CheckoutAdapterConfig {
  return {
    provider: config.get<string>("PAYMENT_CHECKOUT_PROVIDER"),
    mode: config.get<string>("DOKU_MODE", "sandbox") === "production" ? "production" : "sandbox",
    clientId: config.get<string>("DOKU_CLIENT_ID", ""),
    secretKey: config.get<string>("DOKU_SECRET_KEY", ""),
  };
}

@Module({
  imports: [SharedModule, FiatActivityModule],
  controllers: [FiatActivityController, FiatDeliveriesController, FiatPaymentsController, FiatController, FiatLedgerController, ...(FAUCET_ENABLED ? [FaucetController] : [])],
  providers: [
    // DOKU Sub-Account provider — legacy surface kept for internal/admin
    // paths only; the user-facing money-in (Checkout) needs no sub-account.
    {
      provide: SUBACCOUNT_PROVIDER,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        return new DokuSubAccountProvider({
          mode: config.get<string>("DOKU_MODE", "sandbox") === "production" ? "production" : "sandbox",
          clientId: config.get<string>("DOKU_CLIENT_ID", ""),
          secretKey: config.get<string>("DOKU_SECRET_KEY", ""),
          privateKey: config.get<string>("DOKU_PRIVATE_KEY", ""),
        });
      },
    },
    // DOKU Checkout (money-in) client. Same merchant credentials, non-SNAP
    // HMAC-SHA256 request signing. Missing keys fail at call time.
    // `PAYMENT_CHECKOUT_PROVIDER` picks the active adapter; an unknown name
    // throws at boot rather than falling back silently.
    {
      provide: CHECKOUT_ADAPTERS,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        createCheckoutAdapters(checkoutConfig(config)).adapters,
    },
    {
      provide: CHECKOUT_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => createCheckoutAdapters(checkoutConfig(config)).active,
    },
    FiatPaymentsService,
    FiatSubAccountService,
    FiatLedgerService,
    FiatLedgerChainService,
    FiatLedgerEventsService,
    PaymentFeeService,
  ],
  exports: [FiatLedgerService],
})
export class FiatModule {}
