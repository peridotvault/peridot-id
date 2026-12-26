import { BadRequestException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { WalletService } from "../../../../../src/modules/money/services/wallet/wallet.service";
import { minimalChainsStub } from "../../../../fixtures/factories";

const mockRpc = {
  getBalance: jest.fn(),
  getTokenAccountsByOwner: jest.fn(),
};
const mockGetNftsOf = jest.fn();
jest.mock("@peridotvault/pid-solana", () => ({
  PublicKey: class PublicKey {
    constructor(readonly value: string) {}
  },
  SolanaRpc: jest.fn().mockImplementation(() => mockRpc),
  getNftsOf: (...args: unknown[]) => mockGetNftsOf(...args),
}));


const LINKED = "linked_address";

function linkedRow(pid: string, address: string) {
  return {
    id: `w-${pid}`,
    pid,
    chainId: "chain-sol",
    chain: { namespace: "solana", reference: "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z" },
    address,
    accountType: LINKED,
    status: "active",
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function prismaMock() {
  const mocks: Record<string, unknown> = {
    chainAccount: {
      findFirst: jest.fn(async () => null),
      create: jest.fn(
        async (args: {
          data: { pid: string; chainId: string; address: string; accountType: string };
        }) => ({
          id: "wallet-1",
          ...args.data,
          chain: { namespace: "solana", reference: "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z" },
          status: "active",
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      ),
    },
    chain: {
      findUnique: jest.fn(async () => ({ id: "chain-sol" })),
    },
  };
  return mocks as any;
}

function setup() {
  const prisma = prismaMock();
  const chains = minimalChainsStub();
  const service = new WalletService(prisma as never, chains as never);
  return { service, prisma, chains };
}

describe("WalletService", () => {
  it("getMe returns the linked_address for the authenticated PID", async () => {
    const { service, prisma } = setup();
    prisma.chainAccount.findFirst.mockResolvedValue(linkedRow("pid_01HASH", "addr-1"));

    const wallet = await service.getMe("pid_01HASH");

    expect(wallet).toEqual({
      id: "w-pid_01HASH",
      chain: "solana",
      address: "addr-1",
      status: "active",
      createdAt: expect.any(Date),
    });
    expect(prisma.chainAccount.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { pid: "pid_01HASH", accountType: LINKED },
      }),
    );
  });

  it("getMe throws NotFound when the PID has no wallet", async () => {
    const { service } = setup();

    await expect(service.getMe("pid_01HASH")).rejects.toThrow(NotFoundException);
  });

  it("create creates a default account and persists a solana linked_address", async () => {
    const { service, prisma } = setup();

    const wallet = await service.create("pid_01HASH", "addr-solana");

    expect(prisma.chainAccount.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          pid: "pid_01HASH",
          chainId: "chain-sol",
          address: "addr-solana",
          accountType: LINKED,
        },
      }),
    );
    expect(wallet.address).toBe("addr-solana");
    expect(wallet.chain).toBe("solana");
  });

  it("create returns the existing linked_address instead of creating a duplicate", async () => {
    const { service, prisma } = setup();
    prisma.chainAccount.findFirst.mockResolvedValue(linkedRow("pid_01HASH", "addr-1"));

    const wallet = await service.create("pid_01HASH", "addr-2");

    expect(wallet.address).toBe("addr-1");
    expect(prisma.chainAccount.create).not.toHaveBeenCalled();
  });

  it("create returns the existing wallet when a concurrent duplicate hits the unique index", async () => {
    const { service, prisma } = setup();
    prisma.chainAccount.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "test",
      }),
    );
    prisma.chainAccount.findFirst
      .mockResolvedValueOnce(null) // the pre-create existence check
      .mockResolvedValueOnce(linkedRow("pid_01HASH", "addr-1")); // the P2002 recovery

    const wallet = await service.create("pid_01HASH", "addr-1");

    expect(wallet.address).toBe("addr-1");
    expect(prisma.chainAccount.create).toHaveBeenCalledTimes(1);
  });
});

describe("WalletService.solanaAssets", () => {
  const ADDRESS = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
  const TOKEN = { mint: "Mint1111111111111111111111111111111111111111", amount: "5", decimals: 6, account: "Ata1111111111111111111111111111111111111111" };

  beforeEach(() => {
    mockRpc.getBalance.mockReset();
    mockRpc.getTokenAccountsByOwner.mockReset();
    const { SolanaRpc } = require("@peridotvault/pid-solana");
    (SolanaRpc as jest.Mock).mockClear();
  });

  it("reads balance + SPL tokens through the server RPC list for a selected chain", async () => {
    const { service, chains } = setup();
    (chains.solanaChains as jest.Mock).mockResolvedValue([
      { reference: "mainnet-ref", rpcUrls: ["https://rpc.one", "https://rpc.two"] },
      { reference: "devnet-ref", rpcUrls: ["https://devnet.rpc"] },
    ]);
    mockRpc.getBalance.mockResolvedValue(12345);
    mockRpc.getTokenAccountsByOwner.mockResolvedValue([TOKEN]);

    const assets = await service.solanaAssets(ADDRESS, "mainnet-ref");

    expect(assets).toEqual({ balance: 12345, tokens: [TOKEN] });
    const { SolanaRpc } = require("@peridotvault/pid-solana");
    expect(SolanaRpc).toHaveBeenCalledWith(["https://rpc.one", "https://rpc.two"]);
  });

  it("returns a partial result with tokensIncomplete when token discovery fails", async () => {
    const { service, chains } = setup();
    (chains.solanaChains as jest.Mock).mockResolvedValue([{ reference: "mainnet-ref", rpcUrls: ["https://rpc.one"] }]);
    mockRpc.getBalance.mockResolvedValue(99);
    mockRpc.getTokenAccountsByOwner.mockRejectedValue(new Error("Request blocked"));

    await expect(service.solanaAssets(ADDRESS, "mainnet-ref")).resolves.toEqual({
      balance: 99,
      tokens: [],
      tokensIncomplete: true,
    });
  });

  it("fails closed on invalid address, unknown chain reference, and total RPC failure", async () => {
    const { service, chains } = setup();
    await expect(service.solanaAssets("bad-address")).rejects.toBeInstanceOf(BadRequestException);
    (chains.solanaChains as jest.Mock).mockResolvedValue([{ reference: "mainnet-ref", rpcUrls: ["https://rpc.one"] }]);
    await expect(service.solanaAssets(ADDRESS, "missing-ref")).rejects.toBeInstanceOf(BadRequestException);
    mockRpc.getBalance.mockRejectedValue(new Error("rpc down"));
    mockRpc.getTokenAccountsByOwner.mockRejectedValue(new Error("rpc down"));
    await expect(service.solanaAssets(ADDRESS, "mainnet-ref")).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it("solanaNfts reads the address's NFTs through the server RPC and rejects invalid input", async () => {
    const { service, chains } = setup();
    (chains.solanaChains as jest.Mock).mockResolvedValue([
      { reference: "mainnet-ref", rpcUrls: ["https://rpc.one"] },
    ]);
    mockGetNftsOf.mockReset();
    mockGetNftsOf.mockResolvedValue([{ mint: "Nft1111111111111111111111111111111111111111", name: "Yugi Bao" }]);

    await expect(service.solanaNfts(ADDRESS, "mainnet-ref")).resolves.toEqual([
      { mint: "Nft1111111111111111111111111111111111111111", name: "Yugi Bao" },
    ]);
    expect(mockGetNftsOf).toHaveBeenCalledWith(mockRpc, { value: ADDRESS });
    await expect(service.solanaNfts("bad-address")).rejects.toBeInstanceOf(BadRequestException);
  });
});
