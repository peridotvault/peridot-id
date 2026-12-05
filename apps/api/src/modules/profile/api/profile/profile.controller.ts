import { Body, Controller, Get, Patch, UseGuards } from "@nestjs/common";
import { ThrottlerGuard } from "@nestjs/throttler";
import { Profile } from "@prisma/client";
import { CurrentUser, AuthenticatedUser } from "../../../../shared/current-user.decorator";
import { JwtAuthGuard } from "../../../../shared/jwt-auth.guard";
import { UserTokenGuard } from "../../../../shared/user-token.guard";
import { UpdateProfileDto } from "../../schemas/profile/dto/update-profile.dto";
import { ProfileService, ProfileWithLevel } from "../../services/profile/profile.service";

@Controller("v1/profile")
@UseGuards(ThrottlerGuard)
export class ProfileController {
  constructor(private readonly profileService: ProfileService) {}

  @Get("me")
  @UseGuards(JwtAuthGuard)
  me(@CurrentUser() user: AuthenticatedUser): Promise<ProfileWithLevel> {
    return this.profileService.getMe(user.pid);
  }

  @Patch()
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  update(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdateProfileDto): Promise<Profile> {
    return this.profileService.update(user.pid, dto);
  }
}
