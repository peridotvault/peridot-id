import { BadRequestException, Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Query, Req, Res, SetMetadata, UseGuards } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Throttle } from "@nestjs/throttler";
import { Request, Response } from "express";
import { setClaimCookie } from "../../../../../shared/cookies";
import { AuthenticatedUser, CurrentUser } from "../../../../../shared/current-user.decorator";
import { extractRequestOrigin } from "../../../../../shared/csrf-origin.guard";
import { CsrfOriginGuard } from "../../../../../shared/csrf-origin.guard";
import { JwtAuthGuard } from "../../../../../shared/jwt-auth.guard";
import { UserTokenGuard } from "../../../../../shared/user-token.guard";
import { AUTH_THROTTLE_METADATA } from "../../../../../shared/user-throttle";
import { AuthService } from "../../../services/auth/auth.service";
import { WalletChallengeDto, WalletDeeplinkCallbackDto, WalletLinkDto, WalletVerifyDto } from "../../../schemas/auth/wallet/dto/wallet-auth.dto";
import { LinkedWalletView, WalletAuthService, WalletChallengeView } from "../../../services/auth/wallet/wallet-auth.service";
import { WalletDeeplinkRelayService } from "../../../services/auth/wallet/wallet-deeplink-relay.service";

/**
 * External-wallet login (stage 2). Public by design: the proof itself IS the
 * authentication. Linking/unlinking always require a live PID session, and the
 * verified challenge must have been issued FOR that pid.
 */
@Controller("v1/auth/wallet")
@SetMetadata(AUTH_THROTTLE_METADATA, true)
@UseGuards(CsrfOriginGuard)
export class WalletAuthController {
  constructor(
    private readonly wallet: WalletAuthService,
    private readonly authService: AuthService,
    private readonly config: ConfigService,
    private readonly relay: WalletDeeplinkRelayService,
  ) {}

  /** Mailbox for a mobile-wallet callback: create in the PWA, submit in the browser, poll in the PWA. */
  @Post("deeplink-callbacks")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60000 }, auth: { limit: 30, ttl: 60000 } })
  createDeeplinkCallback() {
    return this.relay.create();
  }

  @Put("deeplink-callbacks/:id")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: 60000 }, auth: { limit: 60, ttl: 60000 } })
  submitDeeplinkCallback(@Param("id") id: string, @Body() dto: WalletDeeplinkCallbackDto): { ok: true } {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) throw new BadRequestException("Invalid callback id");
    const payload: Record<string, string> = {};
    for (const key of ["data", "nonce", "phantom_encryption_public_key", "errorCode", "errorMessage"] as const) {
      const value = dto[key];
      if (typeof value === "string" && value) payload[key] = value;
    }
    if (Object.keys(payload).length === 0) throw new BadRequestException("Empty callback");
    return this.relay.submit(id, payload);
  }

  @Get("deeplink-callbacks/:id")
  @Throttle({ default: { limit: 180, ttl: 60000 }, auth: { limit: 180, ttl: 60000 } })
  pollDeeplinkCallback(@Param("id") id: string, @Query("key") key: string) {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) throw new BadRequestException("Invalid callback id");
    return this.relay.poll(id, typeof key === "string" ? key : "");
  }

  /** Issue a challenge for `action: "login"` (the default). */
  @Post("challenge")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60000 }, auth: { limit: 20, ttl: 60000 } })
  challenge(@Req() req: Request, @Body() dto: WalletChallengeDto): Promise<WalletChallengeView> {
    return this.wallet.challenge(
      {
        providerCode: dto.providerCode,
        providerName: dto.providerName,
        namespace: dto.namespace,
        reference: dto.reference,
        address: dto.address,
        action: "login",
        returnTo: dto.returnTo,
        clientId: dto.clientId,
        codeChallenge: dto.codeChallenge,
      },
      { origin: extractRequestOrigin(req) },
    );
  }

  /**
   * Present the signature. A known address gets a session; a new one gets a
   * claim ticket — nothing is created until the user claims a handle.
   */
  @Post("verify")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60000 }, auth: { limit: 20, ttl: 60000 } })
  async verify(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() dto: WalletVerifyDto,
  ): Promise<{ ok: true; pid?: string; pidCode?: string; pendingClaim?: boolean; claimTicket?: string }> {
    const result = await this.wallet.verifyLogin(dto.challengeId, dto.signature);
    if (result.kind === "claim") {
      setClaimCookie(res, this.config, result.ticketId);
      // The ticket also travels in the body: a cross-origin dapp has no
      // first-party cookie to carry it to the claim step.
      return { ok: true, pendingClaim: true, claimTicket: result.ticketId };
    }
    // Store the connector, not the coarse class: an app can enable Phantom
    // without MetaMask, and consent re-checks this value at code mint.
    await this.authService.issueSession(res, result.pid, req.headers["user-agent"], undefined, result.providerCode ?? "wallet");
    return { ok: true, pid: result.pid, ...(result.pidCode ? { pidCode: result.pidCode } : {}) };
  }

  /** Issue a challenge bound to the caller's pid for linking an address. */
  @Post("link/challenge")
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  @Throttle({ default: { limit: 20, ttl: 60000 }, auth: { limit: 20, ttl: 60000 } })
  linkChallenge(
    @Req() req: Request,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: WalletChallengeDto,
  ): Promise<WalletChallengeView> {
    return this.wallet.challenge(
      { providerCode: dto.providerCode,
        providerName: dto.providerName,
        namespace: dto.namespace, reference: dto.reference, address: dto.address, action: "link" },
      { pid: user.pid, origin: extractRequestOrigin(req) },
    );
  }

  /** Attach the proven wallet to the caller's pid (explicit link only). */
  @Post("link")
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  @Throttle({ default: { limit: 20, ttl: 60000 }, auth: { limit: 20, ttl: 60000 } })
  link(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: WalletLinkDto,
  ): Promise<LinkedWalletView> {
    return this.wallet.link(dto.challengeId, dto.signature, user.pid, dto.move === true);
  }

  @Get()
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  @Throttle({ default: { limit: 30, ttl: 60000 }, auth: { limit: 30, ttl: 60000 } })
  list(@CurrentUser() user: AuthenticatedUser): Promise<LinkedWalletView[]> {
    return this.wallet.list(user.pid);
  }

  @Delete(":id")
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  @Throttle({ default: { limit: 10, ttl: 60000 }, auth: { limit: 10, ttl: 60000 } })
  unlink(@CurrentUser() user: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string): Promise<{ ok: true }> {
    return this.wallet.unlink(user.pid, id);
  }
}
