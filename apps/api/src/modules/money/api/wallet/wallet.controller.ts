import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Post, Query, UseGuards } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { ChainRegistryService } from "../../../../integrations/chain/chain-registry.service";
import { CHAIN_REFERENCE_HEADER, CHAIN_REFERENCE_QUERY } from "../../../../shared/chains";
import { AuthenticatedUser, CurrentUser } from "../../../../shared/current-user.decorator";
import { JwtAuthGuard } from "../../../../shared/jwt-auth.guard";
import { UserTokenGuard } from "../../../../shared/user-token.guard";
import { CreateWalletDto } from "../../schemas/wallet/dto/create-wallet.dto";
import { RotateAuthorityDto, RotateAuthorityResult } from "../../schemas/wallet/dto/rotate.dto";
import { RotateService } from "../../services/wallet/rotate.service";
import { SponsoredWithdrawDto, SponsoredWithdrawResult, WithdrawQuoteDto } from "../../schemas/wallet/dto/sponsored-withdraw.dto";
import { ExecuteBatchQuoteDto, ExecuteQuoteDto, SponsoredExecuteBatchDto, SponsoredExecuteDto, SwapQuoteDto } from "../../schemas/wallet/dto/execute.dto";
import { EvmSwapQuoteDto } from "../../schemas/wallet/dto/evm-swap.dto";
import { SwapService } from "../../services/wallet/swap.service";
import { EvmSwapService } from "../../services/wallet/evm-swap.service";
import { SponsoredWithdrawService, WithdrawQuote } from "../../services/wallet/sponsored-withdraw.service";
import { WalletService, WalletView } from "../../services/wallet/wallet.service";
import { RebalancePreferenceDto, RiskProfileDto } from "../../schemas/wallet/dto/rebalance.dto";
import { RebalancePreferenceService } from "../../services/wallet/rebalance-preference.service";

@Controller("v1/wallet")
export class WalletController {
  constructor(
    private readonly walletService: WalletService,
    private readonly sponsoredWithdrawService: SponsoredWithdrawService,
    private readonly rotateService: RotateService,
    private readonly chains: ChainRegistryService,
    private readonly swapService: SwapService,
    private readonly evmSwapService: EvmSwapService,
    private readonly rebalancePreference: RebalancePreferenceService,
  ) {}

  /**
   * Network selection for this request (ANT-15 spec §8): the
   * `X-Chain-Reference` header wins, `?chainReference` is the GET-friendly
   * fallback. Absent = server default (current behavior); unknown = 400
   * UNKNOWN_CHAIN, fail-closed before any chain write.
   */
  private selection(chainRefHeader?: string, chainRefQuery?: string | string[]) {
    return this.chains.selectionFromReferenceOrThrow(chainRefHeader ?? chainRefQuery);
  }

  @Get("me")
  @UseGuards(JwtAuthGuard)
  me(@CurrentUser() user: AuthenticatedUser): Promise<WalletView> {
    return this.walletService.getMe(user.pid);
  }

  /** SOL + SPL holdings of a linked external Solana wallet (server-side RPC read). */
  @Get("solana-assets")
  @Throttle({ default: { limit: 120, ttl: 60000 } })
  @UseGuards(JwtAuthGuard)
  solanaAssets(
    @Query("address") address?: string,
    @Query(CHAIN_REFERENCE_QUERY) chainRef?: string,
  ) {
    return this.walletService.solanaAssets(address ?? "", chainRef);
  }

  /** SPL NFT inventory of a Solana address (server-side RPC + metadata read). */
  @Get("solana-nfts")
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @UseGuards(JwtAuthGuard)
  async solanaNfts(
    @Query("address") address?: string,
    @Query(CHAIN_REFERENCE_QUERY) chainRef?: string,
  ) {
    return { nfts: await this.walletService.solanaNfts(address ?? "", chainRef) };
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateWalletDto): Promise<WalletView> {
    return this.walletService.create(user.pid, dto.address);
  }

  /** Attested fee + v2 policy + offered maxTotalFee bound for the client to passkey-sign (V4 authorization; submit attested fee must be ≤120% of quoted AND totalFee ≤ maxTotalFee). */
  @Post("withdraw/quote")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  async quote(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: WithdrawQuoteDto,
    @Headers(CHAIN_REFERENCE_HEADER) chainRefHeader?: string,
    @Query(CHAIN_REFERENCE_QUERY) chainRefQuery?: string | string[],
  ): Promise<WithdrawQuote> {
    void dto;
    return this.sponsoredWithdrawService.quote(user.pid, await this.selection(chainRefHeader, chainRefQuery));
  }

  /** Relayer-sponsored withdraw (V3): the SDK signs intent + fee policy; Peridot's relayer pays the fee. */
  @Post("withdraw")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  async withdraw(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SponsoredWithdrawDto,
    @Headers(CHAIN_REFERENCE_HEADER) chainRefHeader?: string,
    @Query(CHAIN_REFERENCE_QUERY) chainRefQuery?: string | string[],
  ): Promise<SponsoredWithdrawResult> {
    return this.sponsoredWithdrawService.withdraw(
      user.pid,
      {
        asset: dto.asset,
        to: dto.to,
        ...(dto.depositAddress ? { depositAddress: dto.depositAddress } : {}),
        amount: dto.amount,
        nonce: dto.nonce,
        expiry: dto.expiry,
        feePolicyVersion: dto.feePolicyVersion,
        quotedNetworkFeeLamports: dto.quotedNetworkFeeLamports,
        maxTotalFeeLamports: dto.maxTotalFeeLamports,
        assertion: dto.assertion as never,
        activation: dto.activation as never,
        ...(dto.agentPaymentIntentId
          ? {
              agentPaymentIntentId: dto.agentPaymentIntentId,
              agentPaymentVersion: dto.agentPaymentVersion,
              agentPaymentClaimId: dto.agentPaymentClaimId,
            }
          : {}),
      },
      await this.selection(chainRefHeader, chainRefQuery),
    );
  }

  /** Relayer-sponsored generic execute (V3): the SDK signs call_hash + fee policy; Peridot's relayer pays the fee. */
  @Post("execute")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  async execute(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SponsoredExecuteDto,
    @Headers(CHAIN_REFERENCE_HEADER) chainRefHeader?: string,
    @Query(CHAIN_REFERENCE_QUERY) chainRefQuery?: string | string[],
  ): Promise<SponsoredWithdrawResult> {
    return this.sponsoredWithdrawService.execute(
      user.pid,
      {
        target: dto.target,
        metas: dto.metas,
        data: dto.data,
        nonce: dto.nonce,
        expiry: dto.expiry,
        feePolicyVersion: dto.feePolicyVersion,
        quotedNetworkFeeLamports: dto.quotedNetworkFeeLamports,
        maxTotalFeeLamports: dto.maxTotalFeeLamports,
        assertion: dto.assertion as never,
        activation: dto.activation as never,
      },
      await this.selection(chainRefHeader, chainRefQuery),
    );
  }

  @Post("execute-batch")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  async executeBatch(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SponsoredExecuteBatchDto,
    @Headers(CHAIN_REFERENCE_HEADER) chainRefHeader?: string,
    @Query(CHAIN_REFERENCE_QUERY) chainRefQuery?: string | string[],
  ) {
    const lookupTables = dto.quoteId
      ? this.swapService.verifyQuote(user.pid, dto.quoteId, dto.calls)
      : undefined;
    return this.sponsoredWithdrawService.executeBatch(
      user.pid,
      {
        calls: dto.calls,
        nonce: dto.nonce,
        expiry: dto.expiry,
        feePolicyVersion: dto.feePolicyVersion,
        quotedNetworkFeeLamports: dto.quotedNetworkFeeLamports,
        maxTotalFeeLamports: dto.maxTotalFeeLamports,
        assertion: dto.assertion as never,
      },
      await this.selection(chainRefHeader, chainRefQuery),
      lookupTables,
    );
  }

  @Get("rebalance")
  @UseGuards(JwtAuthGuard)
  rebalance(@CurrentUser() user: AuthenticatedUser) {
    return this.rebalancePreference.get(user.pid);
  }

  @Post("rebalance")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  saveRebalance(@CurrentUser() user: AuthenticatedUser, @Body() dto: RebalancePreferenceDto) {
    return this.rebalancePreference.save(user.pid, dto);
  }

  @Get("risk-profile")
  @UseGuards(JwtAuthGuard)
  riskProfile(@CurrentUser() user: AuthenticatedUser) {
    return this.rebalancePreference.get(user.pid);
  }

  @Post("risk-profile")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  saveRiskProfile(@CurrentUser() user: AuthenticatedUser, @Body() dto: RiskProfileDto) {
    return this.rebalancePreference.save(user.pid, { riskLevel: dto.riskLevel });
  }

  @Post("swap/quote")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  async swapQuote(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SwapQuoteDto,
    @Headers(CHAIN_REFERENCE_HEADER) chainRefHeader?: string,
    @Query(CHAIN_REFERENCE_QUERY) chainRefQuery?: string | string[],
  ) {
    return this.swapService.quote(
      user.pid,
      { inputMint: dto.inputMint, outputMint: dto.outputMint, amount: dto.amount, slippageBps: dto.slippageBps },
      await this.selection(chainRefHeader, chainRefQuery),
      dto.owner,
    );
  }

  @Post("swap/evm/quote")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  async evmSwapQuote(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: EvmSwapQuoteDto,
  ) {
    return this.evmSwapService.quote(user.pid, {
      chainReference: dto.chainReference,
      tokenIn: dto.tokenIn,
      tokenOut: dto.tokenOut,
      amountIn: dto.amountIn,
      slippageBps: dto.slippageBps,
      owner: dto.owner,
    });
  }

  @Post("execute-batch/quote")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  async executeBatchQuote(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ExecuteBatchQuoteDto,
    @Headers(CHAIN_REFERENCE_HEADER) chainRefHeader?: string,
    @Query(CHAIN_REFERENCE_QUERY) chainRefQuery?: string | string[],
  ) {
    return this.sponsoredWithdrawService.quoteExecuteBatch(
      user.pid,
      dto.calls,
      await this.selection(chainRefHeader, chainRefQuery),
    );
  }

  /** Attested fee + policy + chain time for the client to sign an execute authorization. */
  @Post("execute/quote")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  async executeQuote(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ExecuteQuoteDto,
    @Headers(CHAIN_REFERENCE_HEADER) chainRefHeader?: string,
    @Query(CHAIN_REFERENCE_QUERY) chainRefQuery?: string | string[],
  ): Promise<WithdrawQuote> {
    return this.sponsoredWithdrawService.quoteExecute(
      user.pid,
      {
        target: dto.target,
        metas: dto.metas,
        data: dto.data,
      },
      await this.selection(chainRefHeader, chainRefQuery),
    );
  }

  /**
   * Credential lifecycle rotation (V2): register the replacement credential first
   * (existing approval flow), then the current key authorizes on-chain
   * `update_authority` here. The old credential is revoked in DB only after the
   * chain confirms the new authority — DB authority ⊆ chain authority always.
   */
  @Post("rotate")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  async rotate(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: RotateAuthorityDto,
    @Headers(CHAIN_REFERENCE_HEADER) chainRefHeader?: string,
    @Query(CHAIN_REFERENCE_QUERY) chainRefQuery?: string | string[],
  ): Promise<RotateAuthorityResult> {
    return this.rotateService.rotate(
      user.pid,
      {
        oldCredentialId: dto.oldCredentialId,
        newCredentialId: dto.newCredentialId,
        nonce: dto.nonce,
        expiry: dto.expiry,
        assertion: dto.assertion as never,
      },
      await this.selection(chainRefHeader, chainRefQuery),
    );
  }
}
