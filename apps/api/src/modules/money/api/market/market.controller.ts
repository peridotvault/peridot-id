import { Controller, Get, Param, Query } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { ExploreQuery, ExploreAssetParams, RwaListQuery, RwaParams, SolanaMintParams, MarketHistoryQuery, MarketQuotesQuery, MarketWalletParams, MarketWalletTokensQuery, MarketWalletNftsQuery, MarketWalletTradesQuery, MarketWalletTransfersQuery } from "../../schemas/market/market.dto";
import { MarketService } from "../../services/market/market.service";

@Controller("v1/market")
export class MarketController {
  constructor(private readonly market: MarketService) {}
  @Get('explore')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  explore(@Query() query: ExploreQuery) { return this.market.explore(query); }
  @Get('explore/:id')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  exploreAsset(@Param() params: ExploreAssetParams) { return this.market.exploreAsset(params.id); }
  @Get("rwa")
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  rwaList(@Query() query: RwaListQuery) { return this.market.rwaList(query.page); }
  @Get("rwa/:id")
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  rwaDetail(@Param() params: RwaParams) { return this.market.rwaDetail(params.id); }
  @Get("tokens/solana/:mint/market")
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  solanaTokenMarket(@Param() params: SolanaMintParams) { return this.market.solanaTokenMarket(params.mint); }
  @Get("swap-tokens")
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  swapTokens() { return this.market.swapTokens(); }
  @Get("quotes")
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  quotes(@Query() query: MarketQuotesQuery) { return this.market.quotes(query.assets); }
  @Get("history")
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  history(@Query() query: MarketHistoryQuery) { return this.market.history(query.asset, query.days); }
  // Public like the rest of /v1/market (public chain data); the per-IP throttle
  // is what keeps it from being used as a free CoinGecko proxy.
  @Get("wallets/:address/trades")
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async walletTrades(@Param() params: MarketWalletParams, @Query() query: MarketWalletTradesQuery) {
    return this.market.walletTrades(params.address, query.chain, query.before);
  }
  // Plain transfers (deposits, withdrawals) next to the DEX trades — a transfer
  // is not a buy or a sell, so it must not come out of the trade feed.
  @Get("wallets/:address/transfers")
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async walletTransfers(@Param() params: MarketWalletParams, @Query() query: MarketWalletTransfersQuery) {
    return this.market.walletTransfers(params.address, query.chain, query.before);
  }
  // ERC-20 holdings: Home lists a held token as a coin row, and that row is what
  // its transfer history renders under.
  @Get("wallets/:address/tokens")
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async walletTokens(@Param() params: MarketWalletParams, @Query() query: MarketWalletTokensQuery) {
    return { tokens: await this.market.walletTokens(params.address, query.chain) };
  }
  // ERC-721 / ERC-1155 holdings of an EVM wallet (Home's NFTs section).
  @Get("wallets/:address/nfts")
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async walletNfts(@Param() params: MarketWalletParams, @Query() query: MarketWalletNftsQuery) {
    return { nfts: await this.market.walletNfts(params.address, query.chain) };
  }
}
