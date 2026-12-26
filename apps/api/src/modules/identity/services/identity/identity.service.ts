import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { Identity, Prisma } from "@prisma/client";
import { PrismaService } from "../../../../shared/db/prisma.service";

/**
 * O1: lock the identity row FOR UPDATE inside a transaction. Lifecycle cleanup
 * and every identity-bound credential write take this lock first (always
 * identity first), so cleanup either sees the newly written grant/refresh/code
 * or issuance sees the non-active status and rolls back.
 */
export async function lockIdentityRow(tx: Prisma.TransactionClient, pid: string): Promise<void> {
  await tx.$executeRaw`SELECT 1 FROM identities WHERE pid = ${pid} FOR UPDATE`;
}

@Injectable()
export class IdentityService {
  constructor(private readonly prisma: PrismaService) {}

  getMe(pid: string): Promise<Pick<Identity, "pid" | "status" | "role" | "createdAt">> {
    return this.prisma.identity.findUniqueOrThrow({
      where: { pid },
      select: { pid: true, status: true, role: true, createdAt: true },
    });
  }

  async listCredentials(pid: string) {
    const rows = await this.prisma.identityCredential.findMany({
      where: { pid },
      select: { id: true, provider: true, providerCode: true, walletName: true, providerUserId: true, email: true, linkedAt: true, lastLoginAt: true },
      orderBy: { linkedAt: "asc" },
    });
    return rows.map(({ walletName, ...row }) => ({ ...row, providerName: walletName }));
  }

  async unlinkCredential(pid: string, credentialId: string): Promise<void> {
    // H4: count + delete under the shared identity-row lock so two concurrent
    // unlinks cannot both pass the last-method guard and leave zero logins.
    await this.prisma.$transaction(async (tx) => {
      await lockIdentityRow(tx, pid);
      const credential = await tx.identityCredential.findFirst({
        where: { id: credentialId, pid },
        select: { id: true },
      });
      if (!credential) throw new NotFoundException("Credential not found");

      const count = await tx.identityCredential.count({ where: { pid } });
      if (count <= 1) throw new BadRequestException("You need at least one credential to log in");

      await tx.identityCredential.delete({ where: { id: credentialId } });
    });
  }

  /**
   * Soft-delete the identity: revoke all sessions and every MCP authority,
   * mark deleted. Rows are retained.
   *
   * M1: a deleted identity must lose all MCP authority in the same transaction
   * — active grants revoked, every refresh-token family revoked, unredeemed
   * authorization codes consumed (unusable) and pending requests bound to this
   * PID denied. Cleanup holds the identity row lock (O1) so concurrent code
   * exchange, refresh rotation or consent code issuance cannot commit a new
   * credential row after cleanup enumerates them. The MCP guard and OAuth
   * token endpoint also check live identity status as the final control.
   */
  async deleteAccount(pid: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      await lockIdentityRow(tx, pid);
      await tx.session.updateMany({
        where: { device: { pid } },
        data: { revokedAt: now },
      });
      await tx.identity.update({
        where: { pid },
        data: { status: "deleted", deletedAt: now },
      });
      const grants = await tx.mcpOAuthGrant.findMany({ where: { pid }, select: { id: true } });
      const grantIds = grants.map((g) => g.id);
      if (grantIds.length > 0) {
        await tx.mcpOAuthGrant.updateMany({
          where: { id: { in: grantIds }, status: "active" },
          data: { status: "revoked", revokedAt: now },
        });
        await tx.mcpOAuthRefreshToken.updateMany({
          where: { grantId: { in: grantIds }, revokedAt: null },
          data: { revokedAt: now },
        });
      }
      await tx.mcpOAuthCode.updateMany({
        where: { pid, consumedAt: null },
        data: { consumedAt: now },
      });
      await tx.mcpOAuthRequest.updateMany({
        where: { viewedPid: pid, status: "pending", consumedAt: null },
        data: { status: "denied", consumedAt: now },
      });
    });
  }
}
