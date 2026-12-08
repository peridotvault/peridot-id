import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, CurrentUser } from "../../../../shared/current-user.decorator";
import { JwtAuthGuard } from "../../../../shared/jwt-auth.guard";
import { FiatActivityQuery } from "../../schemas/fiat/dto/activity.dto";
import { FiatActivityService } from "../../services/fiat/fiat-activity.service";
@Controller("v1/fiat")
export class FiatActivityController {
  constructor(private readonly activity: FiatActivityService) {}
  @Get("activity") @UseGuards(JwtAuthGuard)
  page(@CurrentUser() user: AuthenticatedUser, @Query() query: FiatActivityQuery) {
    return this.activity.page(user.pid, query.limit, query.before);
  }
}
