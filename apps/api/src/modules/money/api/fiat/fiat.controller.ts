import { FiatPaymentsService } from "../../services/fiat/fiat-payments.service";
import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Logger, Param, Post, Put, Query, Req, UseGuards } from "@nestjs/common";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import type { Request } from "express";
import { AdminGuard } from "../../../../shared/admin.guard";
import { AuthenticatedUser, CurrentUser } from "../../../../shared/current-user.decorator";
import { JwtAuthGuard } from "../../../../shared/jwt-auth.guard";
import { FiatSubAccountService } from "../../services/fiat/fiat-subaccount.service";
import { PaymentFeeService } from "../../services/fiat/payment-fee.service";
import { AdminBackfillDto, CheckoutDepositDto, CreateFeePolicyDto, DepositQuoteDto, SetDokuTaxDto, SetPaymentFeeRateDto } from "../../schemas/fiat/dto/subaccount.dto";

/**
 * Fiat money-in. DOKU Checkout is the funding rail (no Sub-Account): a paid
 * Checkout invoice credits the user's balance on the internal fiat ledger
 * (`/v1/fiat` ledger routes, FiatLedgerController). Balances, statements and
 * transfers all live on that ledger — DOKU is only where money enters.
 */
@Controller("v1/fiat")
@UseGuards(ThrottlerGuard)
export class FiatController {
  private readonly logger = new Logger(FiatController.name);
  constructor(private readonly fiat: FiatSubAccountService, private readonly paymentFee: PaymentFeeService, private readonly payments: FiatPaymentsService) {}

  /** Fee policy (PeridotID fee, separate from DOKU's own fee). */
  @Get("fee-policy")
  @UseGuards(JwtAuthGuard)
  feePolicy() {
    return this.fiat.feePolicy();
  }

  /** Payment-gateway fee rates (DOKU, per method; admin-editable). */
  @Get("admin/payment-fee-rates")
  @UseGuards(JwtAuthGuard, AdminGuard)
  paymentFeeRates() {
    return this.paymentFee.listRates();
  }

  /** DOKU-wide PPN (VAT) rate on the payment-gateway fee (admin). */
  @Get("admin/doku-tax")
  @UseGuards(JwtAuthGuard, AdminGuard)
  dokuTax() {
    return this.paymentFee.getDokuTax();
  }

  /** Set the DOKU-wide PPN rate, basis points (1100 = 11%). */
  @Put("admin/doku-tax")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, AdminGuard)
  setDokuTax(@Body() dto: SetDokuTaxDto) {
    return this.paymentFee.setDokuTax(dto.taxBps);
  }

  /** Upsert one payment-gateway fee rate (method code, category, or "*"). */
  @Put("admin/payment-fee-rates/:methodKey")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, AdminGuard)
  setPaymentFeeRate(@Param("methodKey") methodKey: string, @Body() dto: SetPaymentFeeRateDto) {
    return this.paymentFee.upsertRate(methodKey, dto);
  }

  /** Recent deposit intents for the caller (money-in history). */
  @Get("deposits")
  @UseGuards(JwtAuthGuard)
  deposits(@CurrentUser() user: AuthenticatedUser) {
    return this.fiat.txs(user.pid);
  }

  /**
   * Quote a top-up (moves no money): Net, PeridotID fee (Rp0 for verified
   * apps), app fee, per-method DOKU gateway fee and total. Shown on the
   * PeridotID checkout summary before the user is sent to DOKU.
   */
  @Post("deposits/quote")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @UseGuards(JwtAuthGuard)
  quoteDeposit(@Body() dto: DepositQuoteDto) {
    return this.fiat.quoteDeposit(dto.netAmountIdr, dto.clientId, dto.paymentMethod);
  }

  /**
   * Create a Checkout deposit intent: DOKU-hosted page (all banks, QRIS,
   * e-money, cards). netAmountIdr is the NET credited to the user (minimum
   * Rp10.000); PeridotID fee + app fee + the selected method's gateway fee
   * and total payable are quoted upfront.
   */
  @Post("deposits/checkout")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @UseGuards(JwtAuthGuard)
  checkoutDeposit(@CurrentUser() user: AuthenticatedUser, @Body() dto: CheckoutDepositDto) {
    return this.fiat.createCheckoutDeposit(user.pid, dto.netAmountIdr, dto.clientId, dto.paymentMethod);
  }

  /**
   * Corroborate a pending Checkout deposit against DOKU and, on payment,
   * credit the internal fiat ledger. Webhooks may lag or (in local dev) never
   * arrive, so the wallet checks on demand — same server-side path.
   */
  @Post("deposits/:id/sync")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 12, ttl: 60000 } })
  @UseGuards(JwtAuthGuard)
  syncDeposit(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.fiat.syncTx(user.pid, id);
  }

  /**
   * DOKU notification inbox — PUBLIC (unsigned contract). Persist-first, then
   * apply only after server-side corroboration; always 200 after persist.
   * Oversized bodies (>32kb service cap, >64kb route cap) are dropped before
   * any DB write — real notifies are ~1-2kb.
   *
   * M11 (ANT-802): when `DOKU_WEBHOOK_SECRET` is set, the source must prove
   * itself with `X-Doku-Signature` (else 401, before any DB write). The
   * 120 req/min throttle is unchanged.
   */
  @Post("webhook")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 120, ttl: 60000 } })
  async webhook(
    @Headers("x-external-id") externalId: string | undefined,
    @Headers("x-doku-signature") signature: string | undefined,
    @Req() req: Request,
  ) {
    const rawBody: string = (req as Request & { rawBody?: string }).rawBody ?? JSON.stringify(req.body ?? {});
    // Direct payments have their own invoice prefix and re-corroborate with DOKU,
    // so they must not depend on the deposit webhook's signature gate above.
    await this.payments.notify(rawBody).catch(e => this.logger.warn(`payment notify: ${String(e).slice(0, 160)}`));
    return this.fiat.webhook(externalId ?? (req.headers["x-external-id"] as string | undefined), rawBody, signature);
  }

  /** Admin: backfill ledger credit for paid deposits that missed issuance. */
  @Post("admin/backfill")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, AdminGuard)
  backfill(@Body() dto: AdminBackfillDto) {
    return this.fiat.adminBackfill(dto);
  }

  /** Admin: inspect the DOKU notification inbox (received vs applied). */
  @Get("admin/webhooks")
  @UseGuards(JwtAuthGuard, AdminGuard)
  webhooks(@Query("status") status?: string) {
    return this.fiat.webhookEvents(status);
  }

  /** Admin: publish a new fee-policy version (deactivates the previous). */
  @Post("admin/fee-policy")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, AdminGuard)
  feePolicyUpdate(@Body() dto: CreateFeePolicyDto) {
    return this.fiat.createFeePolicy(dto);
  }
}
