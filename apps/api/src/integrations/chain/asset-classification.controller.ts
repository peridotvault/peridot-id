import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import { AssetClassificationService } from "./asset-classification.service";

@Controller("v1/insight")
@UseGuards(ThrottlerGuard)
export class AssetClassificationController {
  constructor(private readonly classification: AssetClassificationService) {}

  @Get("classification")
  @Throttle({ default: { limit: 120, ttl: 60000 } })
  catalog(
    @Query("class") classKey?: string,
    @Query("q") q?: string,
    @Query("limit") limit?: string,
  ) {
    const take = limit ? Math.min(500, Math.max(1, Number.parseInt(limit, 10) || 100)) : undefined;
    return this.classification.catalog({
      classKey: typeof classKey === "string" && classKey ? classKey : undefined,
      q: typeof q === "string" && q.trim() ? q.trim() : undefined,
      take,
    });
  }
}
