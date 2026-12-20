// Stack guard for the MCP/OAuth/agent-payments surface (M2).
//
// Identity (PID, passkey, status, session) lives ONLY in the mainnet deployment.
// The testnet stack keeps shadow `Identity` rows for FKs with their own default
// `active` status (shared/db/prisma.service.ts, shared/db/pid-ref.ts), so local
// status reads on testnet are not authoritative. Until a narrow server-
// authenticated mainnet status/revocation contract exists, the single-stack
// MVP exposes MCP, its OAuth/grant endpoints and first-party agent payments on
// mainnet only; testnet answers a non-disclosing 404 (no shadow-identity
// payment or consent authority, and no partial OAuth surface).
import { CanActivate, ExecutionContext, Injectable, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { pidNetwork } from "./network";

/** True only on the mainnet stack (default when PID_NETWORK is unset). */
export function mainnetSurfaceEnabled(network?: string): boolean {
  return pidNetwork(network) === "mainnet";
}

@Injectable()
export class MainnetOnlyGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(_ctx: ExecutionContext): boolean {
    if (mainnetSurfaceEnabled(this.config.get<string>("PID_NETWORK"))) return true;
    throw new NotFoundException("Not found");
  }
}
