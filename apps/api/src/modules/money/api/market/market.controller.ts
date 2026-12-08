import { Controller, Get, Query } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { MarketHistoryQuery, MarketQuotesQuery } from "../../schemas/market/market.dto";
import { MarketService } from "../../services/market/market.service";

@Controller("v1/market")
export class MarketController {
  constructor(private readonly market: MarketService) {}
  @Get("quotes")
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  quotes(@Query() query: MarketQuotesQuery) { return this.market.quotes(query.assets); }
  @Get("history")
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  history(@Query() query: MarketHistoryQuery) { return this.market.history(query.asset, query.days); }
}
