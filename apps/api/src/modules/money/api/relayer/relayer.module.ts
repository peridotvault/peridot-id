import { SharedModule } from "../../../../shared/shared.module";
import { Module } from "@nestjs/common";
import { CircuitBreakerService } from "../../services/relayer/circuit-breaker.service";
import { RelayerIdempotencyService } from "../../services/relayer/relayer-idempotency.service";

@Module({
  imports: [SharedModule],
  providers: [RelayerIdempotencyService, CircuitBreakerService],
  exports: [RelayerIdempotencyService, CircuitBreakerService],
})
export class RelayerModule {}
