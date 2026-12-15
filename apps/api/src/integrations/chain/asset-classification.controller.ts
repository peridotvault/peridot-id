import { Controller, Get, UseGuards } from "@nestjs/common";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import { AssetClassificationService } from "./asset-classification.service";

@Controller("v1/insight")
@UseGuards(ThrottlerGuard)
export class AssetClassificationController {
  constructor(private readonly classification: AssetClassificationService) {}

  @Get("classification")
  @Throttle({ default: { limit: 120, ttl: 60000 } })
  catalog() {
    return this.classification.catalog();
  }
}
