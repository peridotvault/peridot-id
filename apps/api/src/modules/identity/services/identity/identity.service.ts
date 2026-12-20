import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { Identity } from "@prisma/client";
import { PrismaService } from "../../../../shared/db/prisma.service";

@Injectable()
export class IdentityService {
  constructor(private readonly prisma: PrismaService) {}

  getMe(pid: string): Promise<Pick<Identity, "pid" | "status" | "role" | "createdAt">> {
    return this.prisma.identity.findUniqueOrThrow({
      where: { pid },
      select: { pid: true, status: true, role: true, createdAt: true },
    });
  }

  listCredentials(pid: string) {
    return this.prisma.identityCredential.findMany({
      where: { pid },
      select: { id: true, provider: true, providerCode: true, providerUserId: true, email: true, linkedAt: true, lastLoginAt: true },
      orderBy: { linkedAt: "asc" },
    });
  }

  async unlinkCredential(pid: string, credentialId: string): Promise<void> {
    const credential = await this.prisma.identityCredential.findFirst({
      where: { id: credentialId, pid },
      select: { id: true },
    });
    if (!credential) throw new NotFoundException("Credential not found");

    const count = await this.prisma.identityCredential.count({ where: { pid } });
    if (count <= 1) throw new BadRequestException("Kamu butuh minimal satu credential untuk login");

    await this.prisma.identityCredential.delete({ where: { id: credentialId } });
  }

  /**
   * Soft-delete the identity: revoke all sessions and every MCP authority,
   * mark deleted. Rows are retained.
   *
   * M1: a deleted identity must lose all MCP authority in the same transaction
   * — active grants revoked, every refresh-token family revoked, unredeemed
   * authorization codes consumed (unusable) and pending requests bound to this
   * PID denied. The MCP guard and OAuth token endpoint also check live identity
   * status as the final control.
   */
  async deleteAccount(pid: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const now = new Date();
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
