import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, UseGuards } from "@nestjs/common";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import { AuthenticatedUser, CurrentUser } from "../../../../shared/current-user.decorator";
import { JwtAuthGuard } from "../../../../shared/jwt-auth.guard";
import { UserTokenGuard } from "../../../../shared/user-token.guard";
import { AuthenticateFinishDto, RegisterFinishDto } from "../../schemas/credentials/dto/credential.dto";
import {
  AuthenticateStartResult,
  AuthorityView,
  CredentialService,
  RegisterStartResult,
} from "../../services/credentials/credential.service";

@Controller("v1/credentials")
@UseGuards(ThrottlerGuard)
export class CredentialController {
  constructor(private readonly credentialService: CredentialService) {}

  @Get()
  @UseGuards(JwtAuthGuard)
  list(@CurrentUser() user: AuthenticatedUser): Promise<AuthorityView[]> {
    return this.credentialService.list(user.pid);
  }

  @Post("register/start")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  registerStart(@CurrentUser() user: AuthenticatedUser): Promise<RegisterStartResult> {
    return this.credentialService.registerStart(user.pid);
  }

  @Post("register/finish")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  registerFinish(@CurrentUser() user: AuthenticatedUser, @Body() dto: RegisterFinishDto): Promise<AuthorityView> {
    return this.credentialService.registerFinish(user.pid, {
      registrationId: dto.registrationId,
      credential: dto.credential as never,
      approval: dto.approval as never,
    });
  }

  @Post("authenticate/start")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  authenticateStart(@CurrentUser() user: AuthenticatedUser): Promise<AuthenticateStartResult> {
    return this.credentialService.authenticateStart(user.pid);
  }

  @Post("authenticate/finish")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  authenticateFinish(@CurrentUser() user: AuthenticatedUser, @Body() dto: AuthenticateFinishDto): Promise<{ ok: true }> {
    return this.credentialService.authenticateFinish(user.pid, {
      authenticationId: dto.authenticationId,
      credential: dto.credential as never,
    });
  }

  @Delete(":id")
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, UserTokenGuard)
  revoke(@CurrentUser() user: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string): Promise<AuthorityView> {
    return this.credentialService.revoke(user.pid, id);
  }
}