import { Module } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { PAYMENT_PROVIDER, type PaymentProvider } from "./payment-provider";
import { MockPaymentProvider } from "./mock-payment-provider";
import { readNearIntentsConfig, type SettingReader } from "./near-intents-config";
import { NearIntentsPaymentProvider } from "./near-intents-provider";

export const PAYMENT_PROVIDER_MODE_KEY = "PID_PAYMENT_PROVIDER";

/**
 * Provider selection (PRD Phase 3). Default is the Phase 1 local mock adapter;
 * `PID_PAYMENT_PROVIDER=near_intents` selects the live-capable NEAR Intents
 * (1Click) adapter, which fails closed at boot unless its credentials and
 * allowlists are configured. Unknown values fail closed too.
 */
export function selectPaymentProvider(setting: SettingReader, mock: PaymentProvider): PaymentProvider {
  const raw = (setting(PAYMENT_PROVIDER_MODE_KEY) ?? "mock").trim().toLowerCase();
  const mode = raw === "" ? "mock" : raw;
  if (mode === "mock") return mock;
  if (mode === "near_intents") {
    return new NearIntentsPaymentProvider(readNearIntentsConfig(setting));
  }
  throw new Error(`PID_PAYMENT_PROVIDER="${mode}" is not supported (expected mock or near_intents)`);
}

@Module({
  imports: [ConfigModule],
  providers: [
    MockPaymentProvider,
    {
      provide: PAYMENT_PROVIDER,
      inject: [ConfigService, MockPaymentProvider],
      useFactory: (config: ConfigService, mock: MockPaymentProvider): PaymentProvider =>
        selectPaymentProvider((key) => config.get<string>(key), mock),
    },
  ],
  exports: [PAYMENT_PROVIDER, MockPaymentProvider],
})
export class PaymentsIntegrationModule {}
