import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import type {
  AdmitAgentPaymentDispatchResponse,
  AgentPaymentDetailView,
  CheckAgentPaymentDispatchResponse,
  ClaimAgentPaymentDispatchResponse,
  AgentPaymentErrorCode,
  AgentPaymentPage,
  AgentPaymentPreflightResponse,
  AgentPaymentReceipt,
  AgentPaymentView,
  ApproveAgentPaymentResponse,
} from "@peridotvault/pid-types";
import { AgentPaymentError } from "../../../../shared/agent-payments";
import { CsrfOriginGuard } from "../../../../shared/csrf-origin.guard";
import { AuthenticatedUser, CurrentUser } from "../../../../shared/current-user.decorator";
import { FirstPartySessionGuard } from "../../../../shared/first-party-session.guard";
import { MainnetOnlyGuard } from "../../../../shared/mainnet-only.guard";
import { JwtAuthGuard } from "../../../../shared/jwt-auth.guard";
import {
  AbandonAgentPaymentDispatchDto,
  AdmitAgentPaymentDispatchDto,
  ApproveAgentPaymentDto,
  CheckAgentPaymentDispatchDto,
  DispatchAgentPaymentDto,
  ListAgentPaymentsQueryDto,
  RejectAgentPaymentDto,
  SubmitAgentPaymentDto,
} from "../../schemas/agent-payments/dto/agent-payments.dto";
import { AgentPaymentsService } from "../../services/agent-payments/agent-payments.service";

const ERROR_STATUS: Record<AgentPaymentErrorCode, number> = {
  not_found: HttpStatus.NOT_FOUND,
  conflict: HttpStatus.CONFLICT,
  capability_error: HttpStatus.UNPROCESSABLE_ENTITY,
  throttled: HttpStatus.TOO_MANY_REQUESTS,
  feature_disabled: HttpStatus.SERVICE_UNAVAILABLE,
  validation: HttpStatus.BAD_REQUEST,
};

function mapError(err: unknown): never {
  if (err instanceof AgentPaymentError) {
    const status = ERROR_STATUS[err.code] ?? HttpStatus.INTERNAL_SERVER_ERROR;
    throw new HttpException(
      {
        statusCode: status,
        code: err.code,
        message: err.message,
        ...(err.reason ? { reason: err.reason } : {}),
      },
      status,
    );
  }
  throw err;
}

/**
 * First-party Agent Payments review inbox (PRD §5). First-party user session
 * only; ownership comes from the authenticated PID. Approval returns the bound
 * signing plan, never spending authority.
 */
@Controller("v1/agent/payments")
@UseGuards(MainnetOnlyGuard)
export class AgentPaymentsController {
  constructor(private readonly payments: AgentPaymentsService) {}

  @Get()
  @Throttle({ default: { limit: 120, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, FirstPartySessionGuard)
  async list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListAgentPaymentsQueryDto,
  ): Promise<AgentPaymentPage> {
    try {
      return await this.payments.listUserPayments(user.pid, query.cursor);
    } catch (err) {
      mapError(err);
    }
  }

  @Get(":id")
  @Throttle({ default: { limit: 120, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, FirstPartySessionGuard)
  async get(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
  ): Promise<AgentPaymentDetailView> {
    try {
      return await this.payments.getUserPayment(user.pid, id);
    } catch (err) {
      mapError(err);
    }
  }

  @Post(":id/approve")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, FirstPartySessionGuard, CsrfOriginGuard)
  async approve(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: ApproveAgentPaymentDto,
  ): Promise<ApproveAgentPaymentResponse> {
    try {
      return await this.payments.approvePayment(user.pid, id, {
        expectedVersion: dto.expectedVersion,
        expectedDigest: dto.expectedDigest,
      });
    } catch (err) {
      mapError(err);
    }
  }

  @Post(":id/dispatch")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, FirstPartySessionGuard, CsrfOriginGuard)
  async dispatch(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: DispatchAgentPaymentDto,
  ): Promise<ClaimAgentPaymentDispatchResponse> {
    try {
      return await this.payments.claimInjectedDispatch(user.pid, id, {
        expectedVersion: dto.expectedVersion,
        expectedDigest: dto.expectedDigest,
      });
    } catch (err) {
      mapError(err);
    }
  }

  /** Claim-bound live policy check immediately before any signer is invoked. */
  @Post(":id/dispatch/check")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, FirstPartySessionGuard, CsrfOriginGuard)
  async dispatchCheck(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: CheckAgentPaymentDispatchDto,
  ): Promise<CheckAgentPaymentDispatchResponse> {
    try {
      return await this.payments.checkInjectedDispatch(user.pid, id, { claimId: dto.claimId });
    } catch (err) {
      mapError(err);
    }
  }

  /** External-wallet pre-signer admission (before invoking the wallet signer). */
  @Post(":id/dispatch/admit")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, FirstPartySessionGuard, CsrfOriginGuard)
  async dispatchAdmit(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: AdmitAgentPaymentDispatchDto,
  ): Promise<AdmitAgentPaymentDispatchResponse> {
    try {
      return await this.payments.admitInjectedDispatch(user.pid, id, {
        claimId: dto.claimId,
        expectedVersion: dto.expectedVersion,
        operation: dto.operation,
      });
    } catch (err) {
      mapError(err);
    }
  }

  /** Pre-signature rejection after a dispatch claim (terminal failed only pre-admission). */
  @Post(":id/abandon")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, FirstPartySessionGuard, CsrfOriginGuard)
  async abandon(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: AbandonAgentPaymentDispatchDto,
  ): Promise<AgentPaymentView> {
    try {
      return await this.payments.abandonInjectedDispatch(user.pid, id, {
        claimId: dto.claimId,
        expectedVersion: dto.expectedVersion,
        reason: dto.reason,
      });
    } catch (err) {
      mapError(err);
    }
  }

  /** Read-only preflight; body is ignored — terms always come from the frozen intent. */
  @Post(":id/preflight")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, FirstPartySessionGuard, CsrfOriginGuard)
  async preflight(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
  ): Promise<AgentPaymentPreflightResponse> {
    try {
      return await this.payments.preflightUserPayment(user.pid, id);
    } catch (err) {
      mapError(err);
    }
  }

  @Post(":id/reject")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, FirstPartySessionGuard, CsrfOriginGuard)
  async reject(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: RejectAgentPaymentDto,
  ): Promise<AgentPaymentView> {
    try {
      return await this.payments.rejectPayment(user.pid, id, { expectedVersion: dto.expectedVersion });
    } catch (err) {
      mapError(err);
    }
  }

  @Post(":id/submission")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, FirstPartySessionGuard, CsrfOriginGuard)
  async submission(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: SubmitAgentPaymentDto,
  ): Promise<AgentPaymentView> {
    try {
      return await this.payments.submitExecution(user.pid, id, {
        expectedVersion: dto.expectedVersion,
        signedOperationRef: dto.signedOperationRef,
        chainTxHash: dto.chainTxHash,
        ...(dto.claimId ? { claimId: dto.claimId } : {}),
      });
    } catch (err) {
      mapError(err);
    }
  }

  @Get(":id/receipt")
  @Throttle({ default: { limit: 120, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, FirstPartySessionGuard)
  async receipt(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
  ): Promise<AgentPaymentReceipt> {
    try {
      return await this.payments.getUserReceipt(user.pid, id);
    } catch (err) {
      mapError(err);
    }
  }
}
