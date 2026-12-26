import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { createHash } from "node:crypto";
import { pkceS256Challenge } from "../../../../../src/modules/identity/services/auth/sso.service";
import { PrismaService } from "../../../../../src/shared/db/prisma.service";
import { SecurityEventService } from "../../../../../src/shared/security/security-event.service";
import { OAuthError } from "../../../../../src/modules/identity/services/oauth/oauth.service";
import { OAuthService } from "../../../../../src/modules/identity/services/oauth/oauth.service";
import { parseMcpClients } from "../../../../../src/modules/identity/services/oauth/mcp-clients";

const VERIFIER = "a".repeat(43) + "b".repeat(10);
const CHALLENGE = pkceS256Challenge(VERIFIER);
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const CLIENTS = JSON.stringify([{ clientId: "claude", name: "Claude", redirectUris: [REDIRECT] }]);
const RESOURCE = "https://api.peridot.id/mcp";

function hash(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function pendingRequest(overrides: Record<string, unknown> = {}) {
  return {
    id: "req-1",
    clientId: "claude",
    redirectUri: REDIRECT,
    resource: RESOURCE,
    scopes: ["wallet:read"],
    state: "st-1",
    codeChallenge: CHALLENGE,
    status: "pending",
    viewedPid: "ifal@pid",
    viewedAt: new Date(),
    expiresAt: new Date(Date.now() + 60_000),
    consumedAt: null,
    createdAt: new Date(),
    ...overrides,
  };
}

function setup(opts: { clients?: string } = {}) {
  const prisma: any = {
    identity: {
      findUnique: jest.fn(async () => ({ status: "active" }) as any),
    },
    mcpOAuthRequest: {
      create: jest.fn(async ({ data }: any) => ({ id: "req-1", ...data })),
      findUnique: jest.fn(async () => pendingRequest() as any),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    mcpOAuthCode: {
      create: jest.fn(async ({ data }: any) => ({ id: "code-1", ...data })),
      findUnique: jest.fn(async () => null as any),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    mcpOAuthGrant: {
      create: jest.fn(async ({ data }: any) => ({ id: "grant-1", createdAt: new Date(), lastUsedAt: null, ...data })),
      findMany: jest.fn(async () => [] as any),
      findFirst: jest.fn(async () => ({ id: "grant-1", pid: "ifal@pid", status: "active" }) as any),
      update: jest.fn(async ({ data }: any) => ({ id: "grant-1", ...data })),
    },
    mcpOAuthRefreshToken: {
      create: jest.fn(async ({ data }: any) => ({ id: "rt-1", ...data })),
      findUnique: jest.fn(async () => null as any),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    chainAccount: {
      findMany: jest.fn(async () => [{ id: "acc-1" }] as any),
    },
    $executeRaw: jest.fn(async () => 1),
    $transaction: jest.fn(async (fn: (tx: any) => any) => fn(prisma)),
  };
  const config = {
    get: jest.fn((key: string, def?: unknown) => {
      if (key === "MCP_OAUTH_CLIENTS") return opts.clients ?? CLIENTS;
      if (key === "API_URL") return "https://api.peridot.id";
      if (key === "WALLET_URL") return "https://peridot.id";
      return def;
    }),
    getOrThrow: jest.fn((key: string) => (key === "JWT_ACCESS_SECRET" ? "access-secret" : "x")),
  };
  const security = { log: jest.fn(async () => undefined) };
  const jwt = { signAsync: jest.fn(async () => "signed.jwt") };
  const service = new OAuthService(
    prisma as unknown as PrismaService,
    config as unknown as ConfigService,
    security as unknown as SecurityEventService,
    jwt as unknown as JwtService,
  );
  return { service, prisma, security, jwt };
}

describe("parseMcpClients", () => {
  it("keeps registered https clients and loopback http, drops everything else", () => {
    const clients = parseMcpClients(
      JSON.stringify([
        { clientId: "okay", name: "Okay", redirectUris: ["https://a.example/cb"] },
        { clientId: "local", name: "Local", redirectUris: ["http://127.0.0.1:3000/cb"] },
        { clientId: "plain", name: "Plain", redirectUris: ["http://remote.example/cb"] },
        { clientId: "frag", name: "Frag", redirectUris: ["https://a.example/cb#x"] },
        { clientId: "okay", name: "Dup", redirectUris: ["https://b.example/cb"] },
        { clientId: "bad id", name: "Bad", redirectUris: ["https://c.example/cb"] },
      ]),
    );
    expect(clients.map((c) => c.clientId)).toEqual(["okay", "local"]);
    expect(clients[0].redirectUris).toEqual(["https://a.example/cb"]);
  });

  it("fails closed on malformed JSON rather than guessing clients", () => {
    expect(parseMcpClients("{not json")).toEqual([]);
    expect(parseMcpClients(undefined).map((c) => c.clientId)).toEqual(["claude", "chatgpt"]);
    expect(parseMcpClients("").map((c) => c.clientId)).toEqual(["claude", "chatgpt"]);
  });
});

describe("OAuthService", () => {
  it("parks a fully validated request and nothing more", async () => {
    const { service, prisma } = setup();
    const { requestId } = await service.prepare({
      responseType: "code",
      clientId: "claude",
      redirectUri: REDIRECT,
      codeChallenge: CHALLENGE,
      codeChallengeMethod: "S256",
      scope: "wallet:read",
      state: "st-1",
    });
    expect(requestId).toBe("req-1");
    expect(prisma.mcpOAuthRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ clientId: "claude", redirectUri: REDIRECT, scopes: ["wallet:read"], resource: RESOURCE }),
    });
  });

  it("refuses an unregistered redirect before writing anything", async () => {
    const { service, prisma } = setup();
    await expect(
      service.prepare({
        responseType: "code",
        clientId: "claude",
        redirectUri: "https://evil.example/cb",
        codeChallenge: CHALLENGE,
      }),
    ).rejects.toBeInstanceOf(OAuthError);
    expect(prisma.mcpOAuthRequest.create).not.toHaveBeenCalled();
  });

  it("refuses a resource this server is not, and unknown scopes", async () => {
    const { service } = setup();
    const base = { responseType: "code", clientId: "claude", redirectUri: REDIRECT, codeChallenge: CHALLENGE };
    await expect(service.prepare({ ...base, resource: "https://other.example/mcp" })).rejects.toMatchObject({
      code: "invalid_target",
    });
    await expect(service.prepare({ ...base, scope: "wallet:write" })).rejects.toMatchObject({ code: "invalid_scope" });
  });

  it("requires S256 for every client (they are all public)", async () => {
    const { service } = setup();
    const base = { responseType: "code", clientId: "claude", redirectUri: REDIRECT, codeChallenge: CHALLENGE };
    await expect(service.prepare({ ...base, codeChallengeMethod: "plain" })).rejects.toMatchObject({
      code: "invalid_request",
    });
    await expect(service.prepare({ ...base, codeChallenge: undefined })).rejects.toMatchObject({
      code: "invalid_request",
    });
  });

  it("denies without minting a code, echoing only the original state", async () => {
    const { service, prisma } = setup();
    const { redirectTo } = await service.consent("ifal@pid", "req-1", "deny");
    const url = new URL(redirectTo);
    expect(url.origin + url.pathname).toBe(REDIRECT);
    expect(url.searchParams.get("error")).toBe("access_denied");
    expect(url.searchParams.get("state")).toBe("st-1");
    expect(url.searchParams.get("code")).toBeNull();
    expect(prisma.mcpOAuthCode.create).not.toHaveBeenCalled();
  });

  it("stores the code hashed, bound to the consented accounts", async () => {
    const { service, prisma, security } = setup();
    const { redirectTo } = await service.consent("ifal@pid", "req-1", "approve", ["acc-1"]);
    const code = new URL(redirectTo).searchParams.get("code");
    expect(code).toBeTruthy();
    expect(prisma.mcpOAuthCode.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ codeHash: hash(code as string), accountIds: ["acc-1"], pid: "ifal@pid" }),
    });
    // The raw code never touches the database.
    expect(JSON.stringify(prisma.mcpOAuthCode.create.mock.calls)).not.toContain(`"${code}"`);
    expect(security.log).toHaveBeenCalledWith("ifal@pid", "oauth.code.issued", { clientId: "claude" });
  });

  it("grants an owned Solana account as a payment source", async () => {
    const { service, prisma } = setup();
    prisma.chainAccount.findMany.mockResolvedValue([{ id: "acc-sol" }] as any);
    const { redirectTo } = await service.consent("ifal@pid", "req-1", "approve", ["acc-sol"]);
    expect(new URL(redirectTo).searchParams.get("code")).toBeTruthy();
    expect(prisma.chainAccount.findMany).toHaveBeenCalledWith({
      where: { pid: "ifal@pid", id: { in: ["acc-sol"] }, chain: { namespace: { in: ["eip155", "solana"] } } },
      select: { id: true },
    });
    expect(prisma.mcpOAuthCode.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ accountIds: ["acc-sol"] }),
    });
  });

  it("refuses to grant an account the PID does not own", async () => {
    const { service, prisma } = setup();
    prisma.chainAccount.findMany.mockResolvedValue([] as any);
    await expect(service.consent("ifal@pid", "req-1", "approve", ["acc-other"])).rejects.toBeInstanceOf(Error);
    expect(prisma.mcpOAuthRequest.updateMany).not.toHaveBeenCalled();
  });

  it("exchanges a code once, with PKCE, into a grant and a resource-bound token", async () => {
    const { service, prisma, jwt } = setup();
    prisma.mcpOAuthCode.findUnique.mockResolvedValue({
      id: "code-1",
      codeHash: hash("one-time-code"),
      pid: "ifal@pid",
      clientId: "claude",
      redirectUri: REDIRECT,
      resource: RESOURCE,
      scopes: ["wallet:read"],
      accountIds: ["acc-1"],
      codeChallenge: CHALLENGE,
      expiresAt: new Date(Date.now() + 60_000),
      consumedAt: null,
    } as any);

    const tokens = await service.token({
      grant_type: "authorization_code",
      code: "one-time-code",
      redirect_uri: REDIRECT,
      client_id: "claude",
      code_verifier: VERIFIER,
    });

    expect(tokens.access_token).toBe("signed.jwt");
    expect(tokens.scope).toBe("wallet:read");
    expect(prisma.mcpOAuthGrant.create).toHaveBeenCalledWith({
      data: { pid: "ifal@pid", clientId: "claude", resource: RESOURCE, scopes: ["wallet:read"], accountIds: ["acc-1"] },
    });
    expect(jwt.signAsync).toHaveBeenCalledWith(
      expect.objectContaining({ sub: "ifal@pid", scope: "wallet:read", accounts: ["acc-1"] }),
      // Resource-bound audience; issuer is the fixed repo-wide JWT issuer.
      expect.objectContaining({ audience: RESOURCE, issuer: "peridot-id" }),
    );
  });

  it("refuses a wrong verifier and a replayed code with the same error", async () => {
    const { service, prisma } = setup();
    prisma.mcpOAuthCode.findUnique.mockResolvedValue({
      id: "code-1",
      pid: "ifal@pid",
      clientId: "claude",
      redirectUri: REDIRECT,
      resource: RESOURCE,
      scopes: ["wallet:read"],
      accountIds: [],
      codeChallenge: CHALLENGE,
      expiresAt: new Date(Date.now() + 60_000),
      consumedAt: null,
    } as any);
    const body = {
      grant_type: "authorization_code",
      code: "c",
      redirect_uri: REDIRECT,
      client_id: "claude",
      code_verifier: "b".repeat(50),
    };
    await expect(service.token(body)).rejects.toMatchObject({ code: "invalid_grant" });
    expect(prisma.mcpOAuthGrant.create).not.toHaveBeenCalled();

    prisma.mcpOAuthCode.updateMany.mockResolvedValue({ count: 0 } as any);
    await expect(service.token({ ...body, code_verifier: VERIFIER })).rejects.toMatchObject({ code: "invalid_grant" });
  });

  it("revokes the whole grant when a rotated refresh token is presented again", async () => {
    const { service, prisma, security } = setup();
    prisma.mcpOAuthRefreshToken.findUnique.mockResolvedValue({
      id: "rt-1",
      grantId: "grant-1",
      rotatedAt: new Date(),
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      grant: { pid: "ifal@pid", status: "active" },
    } as any);

    await expect(service.token({ grant_type: "refresh_token", refresh_token: "leaked" })).rejects.toMatchObject({
      code: "invalid_grant",
    });
    expect(prisma.mcpOAuthGrant.update).toHaveBeenCalledWith({
      where: { id: "grant-1" },
      data: { status: "revoked", revokedAt: expect.any(Date) },
    });
    expect(security.log).toHaveBeenCalledWith("ifal@pid", "oauth.grant.replay", { grantId: "grant-1" });
  });

  it("ends every refresh token when the owner revokes the connection", async () => {
    const { service, prisma } = setup();
    await service.revokeGrant("ifal@pid", "grant-1");
    expect(prisma.mcpOAuthGrant.update).toHaveBeenCalledWith({
      where: { id: "grant-1" },
      data: { status: "revoked", revokedAt: expect.any(Date) },
    });
    expect(prisma.mcpOAuthRefreshToken.updateMany).toHaveBeenCalledWith({
      where: { grantId: "grant-1", revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
  });
  it("view binds the pending request to the authenticated PID and returns it", async () => {
    const { service, prisma } = setup();
    prisma.chainAccount.findMany.mockResolvedValue([
      { id: "acc-1", address: "0xabc", status: "active", chain: { namespace: "eip155", reference: "56" } },
    ] as any);
    const view = await service.view("ifal@pid", "req-1");
    expect(view.pid).toBe("ifal@pid");
    expect(view.environment).toBe("mainnet");
    expect(view.accounts).toEqual([
      { id: "acc-1", namespace: "eip155", chainRef: "56", chainId: 56, address: "0xabc", status: "active" },
    ]);
    expect(prisma.chainAccount.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { pid: "ifal@pid", chain: { namespace: { in: ["eip155", "solana"] } } },
        orderBy: { createdAt: "asc" },
      }),
    );
    expect(prisma.mcpOAuthRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "req-1",
          status: "pending",
          OR: [{ viewedPid: null }, { viewedPid: "ifal@pid" }],
        }),
        data: expect.objectContaining({ viewedPid: "ifal@pid", viewedAt: expect.any(Date) }),
      }),
    );
  });

  it("view lists both EVM and Solana accounts in the shared shape", async () => {
    const { service, prisma } = setup();
    prisma.chainAccount.findMany.mockResolvedValue([
      { id: "acc-evm", address: "0xabc", status: "active", chain: { namespace: "eip155", reference: "56" } },
      { id: "acc-sol", address: "So11111111111111111111111111111111111111112", status: "active", chain: { namespace: "solana", reference: "mainnet-beta" } },
    ] as any);
    const view = await service.view("ifal@pid", "req-1");
    expect(view.accounts).toEqual([
      { id: "acc-evm", namespace: "eip155", chainRef: "56", chainId: 56, address: "0xabc", status: "active" },
      {
        id: "acc-sol",
        namespace: "solana",
        chainRef: "mainnet-beta",
        chainId: null,
        address: "So11111111111111111111111111111111111111112",
        status: "active",
      },
    ]);
  });

  it("refuses a consent view bound to a different PID", async () => {
    const { service, prisma } = setup();
    prisma.mcpOAuthRequest.findUnique.mockResolvedValue(pendingRequest({ viewedPid: "other@pid" }) as any);
    await expect(service.view("ifal@pid", "req-1")).rejects.toMatchObject({ status: 403 });
    expect(prisma.mcpOAuthRequest.updateMany).not.toHaveBeenCalled();
  });

  it("L1: consent POST from another PID (empty or non-empty accounts) never mints a code", async () => {
    const { service, prisma } = setup();
    prisma.mcpOAuthRequest.findUnique.mockResolvedValue(pendingRequest({ viewedPid: "ifal@pid" }) as any);
    // Viewed by A then POSTed by B: empty selection and a non-empty selection.
    await expect(service.consent("other@pid", "req-1", "approve", [])).rejects.toMatchObject({ status: 409 });
    prisma.chainAccount.findMany.mockResolvedValue([{ id: "acc-1" }] as any);
    await expect(service.consent("other@pid", "req-1", "approve", ["acc-1"])).rejects.toMatchObject({ status: 409 });
    // An unviewed request cannot be approved by direct POST either.
    prisma.mcpOAuthRequest.findUnique.mockResolvedValue(pendingRequest({ viewedPid: null }) as any);
    await expect(service.consent("ifal@pid", "req-1", "approve", [])).rejects.toMatchObject({ status: 409 });
    expect(prisma.mcpOAuthRequest.updateMany).not.toHaveBeenCalled();
    expect(prisma.mcpOAuthCode.create).not.toHaveBeenCalled();
  });

  it("L1: the PID that viewed the request can approve it", async () => {
    const { service, prisma } = setup();
    const { redirectTo } = await service.consent("ifal@pid", "req-1", "approve", ["acc-1"]);
    expect(new URL(redirectTo).searchParams.get("code")).toBeTruthy();
    expect(prisma.mcpOAuthRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: "req-1", viewedPid: "ifal@pid" }) }),
    );
    expect(prisma.mcpOAuthCode.create).toHaveBeenCalled();
  });

  it("M1: a deleted/suspended/missing identity cannot exchange a previously issued code", async () => {
    for (const identity of [{ status: "deleted" }, { status: "suspended" }, null]) {
      const { service, prisma, jwt } = setup();
      prisma.identity.findUnique.mockResolvedValue(identity as any);
      prisma.mcpOAuthCode.findUnique.mockResolvedValue({
        id: "code-1",
        pid: "ifal@pid",
        clientId: "claude",
        redirectUri: REDIRECT,
        resource: RESOURCE,
        scopes: ["wallet:read"],
        accountIds: [],
        codeChallenge: CHALLENGE,
        expiresAt: new Date(Date.now() + 60_000),
        consumedAt: null,
      } as any);
      await expect(
        service.token({
          grant_type: "authorization_code",
          code: "one-time-code",
          redirect_uri: REDIRECT,
          client_id: "claude",
          code_verifier: VERIFIER,
        }),
      ).rejects.toMatchObject({ code: "invalid_grant" });
      expect(prisma.mcpOAuthGrant.create).not.toHaveBeenCalled();
      expect(jwt.signAsync).not.toHaveBeenCalled();
    }
  });

  function refreshRow(overrides: Record<string, unknown> = {}) {
    return {
      id: "rt-1",
      grantId: "grant-1",
      rotatedAt: null,
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      grant: {
        id: "grant-1",
        pid: "ifal@pid",
        clientId: "claude",
        resource: RESOURCE,
        scopes: ["wallet:read", "risk:write"],
        accountIds: ["acc-1"],
        status: "active",
      },
      ...overrides,
    };
  }

  it("M1: a deleted/suspended/missing identity cannot rotate a refresh token", async () => {
    for (const identity of [{ status: "deleted" }, { status: "suspended" }, null]) {
      const { service, prisma, jwt } = setup();
      prisma.mcpOAuthRefreshToken.findUnique.mockResolvedValue(refreshRow() as any);
      prisma.identity.findUnique.mockResolvedValue(identity as any);
      await expect(service.token({ grant_type: "refresh_token", refresh_token: "raw" })).rejects.toMatchObject({
        code: "invalid_grant",
      });
      expect(prisma.mcpOAuthGrant.update).toHaveBeenCalledWith({
        where: { id: "grant-1" },
        data: { status: "revoked", revokedAt: expect.any(Date) },
      });
      expect(prisma.mcpOAuthRefreshToken.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { grantId: "grant-1", revokedAt: null } }),
      );
      expect(jwt.signAsync).not.toHaveBeenCalled();
    }
  });

  it("M3: rotation rejects and revokes when the grant's client is no longer registered", async () => {
    const { service, prisma, jwt } = setup({ clients: "[]" });
    prisma.mcpOAuthRefreshToken.findUnique.mockResolvedValue(refreshRow() as any);
    await expect(service.token({ grant_type: "refresh_token", refresh_token: "raw" })).rejects.toMatchObject({
      code: "invalid_grant",
    });
    expect(prisma.mcpOAuthGrant.update).toHaveBeenCalledWith({
      where: { id: "grant-1" },
      data: { status: "revoked", revokedAt: expect.any(Date) },
    });
    expect(jwt.signAsync).not.toHaveBeenCalled();
  });

  it("M3: code exchange rejects a deregistered client", async () => {
    const { service, prisma } = setup({ clients: "[]" });
    await expect(
      service.token({
        grant_type: "authorization_code",
        code: "c",
        redirect_uri: REDIRECT,
        client_id: "claude",
        code_verifier: VERIFIER,
      }),
    ).rejects.toMatchObject({ code: "invalid_client" });
    expect(prisma.mcpOAuthCode.findUnique).not.toHaveBeenCalled();
  });

  it("M3: an unaffected registered client still rotates after another client is removed", async () => {
    const otherClients = JSON.stringify([
      { clientId: "chatgpt", name: "ChatGPT", redirectUris: ["https://chatgpt.com/connector_platform_oauth_redirect"] },
    ]);
    const { service, prisma, jwt } = setup({ clients: otherClients });
    prisma.mcpOAuthRefreshToken.findUnique.mockResolvedValue(
      refreshRow({
        grant: {
          id: "grant-1",
          pid: "ifal@pid",
          clientId: "chatgpt",
          resource: RESOURCE,
          scopes: ["wallet:read"],
          accountIds: [],
          status: "active",
        },
      }) as any,
    );
    const tokens = await service.token({ grant_type: "refresh_token", refresh_token: "raw" });
    expect(tokens.scope).toBe("wallet:read");
    expect(jwt.signAsync).toHaveBeenCalled();
  });

  it("L2: rotation validates client_id/resource binding and supports downscoping", async () => {
    {
      const { service, prisma } = setup();
      prisma.mcpOAuthRefreshToken.findUnique.mockResolvedValue(refreshRow() as any);
      await expect(
        service.token({ grant_type: "refresh_token", refresh_token: "raw", client_id: "chatgpt" }),
      ).rejects.toMatchObject({ code: "invalid_grant" });
      await expect(
        service.token({ grant_type: "refresh_token", refresh_token: "raw", resource: "https://evil.example/mcp" }),
      ).rejects.toMatchObject({ code: "invalid_grant" });
      expect(prisma.mcpOAuthRefreshToken.updateMany).not.toHaveBeenCalled();
    }
    {
      const { service, prisma } = setup();
      prisma.mcpOAuthRefreshToken.findUnique.mockResolvedValue(refreshRow() as any);
      await expect(
        service.token({ grant_type: "refresh_token", refresh_token: "raw", scope: "payments:request" }),
      ).rejects.toMatchObject({ code: "invalid_scope" });
      expect(prisma.mcpOAuthRefreshToken.updateMany).not.toHaveBeenCalled();
    }
    {
      const { service, prisma, jwt } = setup();
      prisma.mcpOAuthRefreshToken.findUnique.mockResolvedValue(refreshRow() as any);
      const tokens = await service.token({
        grant_type: "refresh_token",
        refresh_token: "raw",
        client_id: "claude",
        resource: RESOURCE,
        scope: "risk:write",
      });
      expect(tokens.scope).toBe("risk:write");
      expect(jwt.signAsync).toHaveBeenCalledWith(
        expect.objectContaining({ scope: "risk:write" }),
        expect.objectContaining({ audience: RESOURCE }),
      );
    }
  });
});
