import { NotFoundException } from "@nestjs/common";
import { AccountService } from "../../../../../src/modules/money/services/account/account.service";
import { mockSecurity, minimalChainsStub, coseKey } from "../../../../fixtures/factories";
import { coseToRawXy } from "../../../../../src/shared/cose";

const PROGRAM_ID = "9LCZEdXdmLeEyU8Fik2721R28K4xWXTrVd76r4tczNZY";
const DERIVED = "2XSyY7tMgbwfsHx7pkqYjwcpyoFLtFwzSophsFFtuaHj"; // PDA of ifal@pid (see smart-account.spec.ts)

const SMART = "smart_account";

function chainRow(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "chain-1",
    pid: "pid_01HASH",
    chainId: "chain-sol",
    chain: { namespace: "solana", reference: "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z", isTestnet: true },
    address: DERIVED,
    accountType: SMART,
    status: "active",
    createdAt: new Date("2026-08-10T12:00:00.000Z"),
    updatedAt: new Date("2026-08-10T12:00:00.000Z"),
    ...overrides,
  };
}

function setup() {
  const config = { getOrThrow: jest.fn(() => PROGRAM_ID) };
  const security = mockSecurity();
  const prisma = {
    chainAccount: {
      findFirst: jest.fn(async () => null as any),
      findMany: jest.fn(async () => [] as any),
      create: jest.fn(async () => chainRow()),
      update: jest.fn(async () => chainRow()),
    },
    authority: {
      findFirst: jest.fn(async () => ({ publicKey: coseKey() })),
    },
    securityEvent: { create: jest.fn(async () => ({})) },
  };
  const chains = minimalChainsStub();
  chains.solanaProgramId.mockResolvedValue(PROGRAM_ID);
  const service = new AccountService(prisma as never, security as never, chains as never);
  return { service, prisma, config, security, chains };
}

describe("AccountService", () => {
  it("ensureAccount seeds the smart_account with the bound PDA address", async () => {
    // B1 (ANT-866): the Solana row binds the registered (oldest active) key —
    // the only address that key can claim.
    const { deriveSmartAccountAddress } = jest.requireActual("../../../../../src/shared/smart-account") as typeof import("../../../../../src/shared/smart-account");
    const { coseKey } = jest.requireActual("../../../../fixtures/factories") as typeof import("../../../../fixtures/factories");
    const { coseToCompressedSecp256r1 } = jest.requireActual("../../../../../src/shared/cose") as typeof import("../../../../../src/shared/cose");
    const { service, prisma, security } = setup();
    prisma.chainAccount.findFirst.mockResolvedValueOnce(null); // smart row missing
    const expected = deriveSmartAccountAddress("ifal@pid", PROGRAM_ID, coseToCompressedSecp256r1(coseKey())).address;
    prisma.chainAccount.findMany.mockResolvedValue([{ ...chainRow(), address: expected }]);

    const views = await service.ensureAccount("ifal@pid");

    expect(prisma.chainAccount.create).toHaveBeenCalledWith({
      data: {
        pid: "ifal@pid",
        chainId: "chain-sol",
        address: expected,
        accountType: SMART,
        claimAuthority: expect.anything(),
      },
    });
    // F1: the claiming key is recorded (oldest-active at setup; activation
    // overwrites with the asserting key).
    const { coseToCompressedSecp256r1: compress } = jest.requireActual("../../../../../src/shared/cose") as typeof import("../../../../../src/shared/cose");
    expect((prisma.chainAccount.create as jest.Mock).mock.calls[0][0].data.claimAuthority).toEqual(
      compress(coseKey()),
    );
    expect(security.log).toHaveBeenCalledWith("ifal@pid", "account.created", {});
    expect(views[0].address).not.toBe(DERIVED); // stale keyless PDA, never seeded
  });

  it("ensureAccount does not reseed the smart row when it already exists", async () => {
    const { service, prisma } = setup();
    prisma.chainAccount.findFirst.mockResolvedValue(chainRow());
    prisma.chainAccount.findMany.mockResolvedValue([chainRow()]);

    await service.ensureAccount("pid_01HASH");

    expect(prisma.chainAccount.create).not.toHaveBeenCalled();
  });

  it("re-POST after rotation keeps the recorded binding (ANT-866/R1)", async () => {
    // Healed row binds K0 and is ACTIVE; oldest-active flipped to K1 (K0
    // revoked). Re-deriving from oldest would clobber the row to a K1-bound
    // address no signature can claim (availability outage; on-chain
    // fail-closed). The recorded key must win; active rows are not demoted.
    const { deriveSmartAccountAddress } = jest.requireActual("../../../../../src/shared/smart-account") as typeof import("../../../../../src/shared/smart-account");
    const { coseKey } = jest.requireActual("../../../../fixtures/factories") as typeof import("../../../../fixtures/factories");
    const { coseToCompressedSecp256r1 } = jest.requireActual("../../../../../src/shared/cose") as typeof import("../../../../../src/shared/cose");
    const K0 = coseToCompressedSecp256r1(coseKey());
    const K1_COSE = Buffer.from("a5010203262001215820" + "33".repeat(32) + "225820" + "44".repeat(32), "hex");
    const K1 = coseToCompressedSecp256r1(K1_COSE);
    expect(K1.equals(K0)).toBe(false);
    const boundK0 = deriveSmartAccountAddress("pid_01HASH", PROGRAM_ID, K0).address;
    const { service, prisma } = setup();
    (prisma.chainAccount.findFirst as jest.Mock).mockResolvedValue({
      ...chainRow(),
      address: boundK0,
      status: "active",
      claimAuthority: K0,
    });
    prisma.chainAccount.findMany.mockResolvedValue([{ ...chainRow(), address: boundK0, status: "active" }]);
    (prisma.authority.findFirst as jest.Mock).mockResolvedValue({ publicKey: K1_COSE });
    await service.ensureAccount("pid_01HASH");
    expect(prisma.chainAccount.update).not.toHaveBeenCalled();
    expect(prisma.chainAccount.create).not.toHaveBeenCalled();
  });

  it("ensureAccount seeds one identical EVM address per chain when the factory is configured", async () => {
    // B1 (ANT-866): the seeded address is PID-KEY BOUND (not keyless) — the
    // only pre-funding target the registered key can claim.
    const { deriveEvmSmartAccountAddressBound } = jest.requireActual("@peridotvault/pid-evm") as typeof import("@peridotvault/pid-evm");
    const factory = "0x4e59b44847b379578588920cA78FbF26c0B4956C";
    const impl = "0x0000000000000000000000000000000000000001";
    const config = {
      getOrThrow: jest.fn(() => PROGRAM_ID),
      get: jest.fn(() => undefined),
    };
    const chains = {
      solanaChainIdOrThrow: jest.fn(async () => "chain-sol"),
      solanaProgramId: jest.fn(async () => PROGRAM_ID),
      deployableEvmChains: jest.fn(async () =>
        ["10143", "97", "421614", "84532"].map((reference) => ({
          id: `chain-${reference}`,
          namespace: "eip155",
          reference,
          name: `chain-${reference}`,
          nativeSymbol: "T",
          decimals: 18,
          rpcUrls: [],
          explorerUrl: null,
          logoUrl: null,
          isTestnet: true,
          contracts: [
            { type: "factory", address: factory, versionLabel: "v1" },
            { type: "account_implementation", address: impl, versionLabel: "v1" },
          ],
        })),
      ),
    };
    const security = mockSecurity();
    const prisma = {
      chainAccount: {
        findFirst: jest.fn(async () => null as any),
        findMany: jest.fn(async () => [chainRow()] as any),
        create: jest.fn(async (args: { data: { address: string } }) => ({ id: "c", ...args.data })),
        update: jest.fn(async () => ({})),
      },
      authority: {
        findFirst: jest.fn(async () => ({ publicKey: coseKey() })),
      },
      securityEvent: { create: jest.fn(async () => ({})) },
    };
    const service = new AccountService(prisma as never, security as never, chains as never);

    await service.ensureAccount("pid_01HASH");

    const { x, y } = coseToRawXy(coseKey());
    const expected = deriveEvmSmartAccountAddressBound(
      "pid_01HASH", new Uint8Array(x), new Uint8Array(y), factory, impl,
    ).address;
    const creates = prisma.chainAccount.create.mock.calls.map((c) => (c[0] as { data: Record<string, unknown> }).data);
    const evmCreates = creates.filter((d) => d.chainId !== "chain-sol");
    // One row per phase-1 chain, all the same counterfactual address.
    expect(evmCreates.map((d) => d.chainId).sort()).toEqual(["chain-10143", "chain-421614", "chain-84532", "chain-97"]);
    for (const row of evmCreates) expect(row.address).toBe(expected);
  });

  it("EVM re-point after rotation keeps the recorded key (ANT-866/R2)", async () => {
    // EVM row healed to K0; oldest-active flipped to K1. Re-pointing from
    // oldest would write an (address=K1-bound, key=K0) skew pair pointing
    // funding at an unclaimable address. The recorded key must win.
    const { deriveEvmSmartAccountAddressBound } = jest.requireActual("@peridotvault/pid-evm") as typeof import("@peridotvault/pid-evm");
    const { coseKey } = jest.requireActual("../../../../fixtures/factories") as typeof import("../../../../fixtures/factories");
    const { coseToCompressedSecp256r1 } = jest.requireActual("../../../../../src/shared/cose") as typeof import("../../../../../src/shared/cose");
    const { coseToRawXy } = jest.requireActual("../../../../../src/shared/cose") as typeof import("../../../../../src/shared/cose");
    const factory = "0x4e59b44847b379578588920cA78FbF26c0B4956C";
    const impl = "0x0000000000000000000000000000000000000001";
    const K0 = coseToCompressedSecp256r1(coseKey());
    const K1_COSE = Buffer.from("a5010203262001215820" + "33".repeat(32) + "225820" + "44".repeat(32), "hex");
    const { x, y } = coseToRawXy(coseKey());
    const K0evm = deriveEvmSmartAccountAddressBound(
      "pid_01HASH", new Uint8Array(x), new Uint8Array(y), factory, impl,
    ).address;
    const chains = {
      solanaChainIdOrThrow: jest.fn(async () => "chain-sol"),
      solanaProgramId: jest.fn(async () => PROGRAM_ID),
      deployableEvmChains: jest.fn(async () =>
        ["97"].map((reference) => ({
          id: `chain-${reference}`,
          namespace: "eip155",
          reference,
          name: `chain-${reference}`,
          nativeSymbol: "T",
          decimals: 18,
          rpcUrls: [],
          explorerUrl: null,
          logoUrl: null,
          isTestnet: true,
          contracts: [
            { type: "factory", address: factory, versionLabel: "v1" },
            { type: "account_implementation", address: impl, versionLabel: "v1" },
          ],
        })),
      ),
    };
    const security = mockSecurity();
    const prisma = {
      chainAccount: {
        findFirst: jest.fn(async (args: { where: { chainId?: string } }) =>
          args.where.chainId
            ? {
                id: "c-evm",
                pid: "pid_01HASH",
                chainId: args.where.chainId,
                address: K0evm,
                accountType: SMART,
                status: "active",
                claimAuthority: K0,
              }
            : null,
        ),
        findMany: jest.fn(async () => [chainRow()] as any),
        create: jest.fn(async (args: { data: { address: string } }) => ({ id: "c", ...args.data })),
        update: jest.fn(async () => ({})),
      },
      authority: {
        findFirst: jest.fn(async () => ({ publicKey: K1_COSE })),
        findMany: jest.fn(async () => [{ publicKey: coseKey() }, { publicKey: K1_COSE }]),
      },
      securityEvent: { create: jest.fn(async () => ({})) },
    };
    const service = new AccountService(prisma as never, security as never, chains as never);

    await service.ensureAccount("pid_01HASH");

    expect(prisma.chainAccount.update).not.toHaveBeenCalled();
  });

  it("ensureAccount defers EVM rows until a passkey is registered (B1)", async () => {    // No active authority → no address can be bound → no rows (fail closed:
    // nothing advertises an unclaimable funding target).
    const { service, prisma } = setup();
    (prisma.authority.findFirst as jest.Mock).mockResolvedValue(null);
    prisma.chainAccount.findMany.mockResolvedValue([chainRow()]);

    await service.ensureAccount("pid_01HASH");

    const creates = prisma.chainAccount.create.mock.calls.map(
      (c) => ((c as unknown[])[0] as { data: Record<string, unknown> }).data,
    );
    expect(creates.filter((d) => d.chainId !== "chain-sol")).toEqual([]);
  });

  it("ensureAccount returns an empty wallet when this deployment has no solana chain", async () => {
    // Mainnet ships no Solana registry row yet: the wallet is empty rather than
    // the testnet chain being borrowed to fill it.
    const { service, prisma, chains } = setup();
    (chains.solanaChainIdOrThrow as jest.Mock).mockRejectedValue(new NotFoundException("Solana chain is not registered — run db:seed"));
    prisma.chainAccount.findMany.mockResolvedValue([]);

    await expect(service.ensureAccount("pid_01HASH")).resolves.toEqual([]);
    expect(prisma.chainAccount.create).not.toHaveBeenCalled();
  });

  it("getChains throws NotFound when the PID has no wallet yet", async () => {
    const { service } = setup();

    await expect(service.getChains("pid_OTHER")).rejects.toThrow(NotFoundException);
  });

  it("getChains maps the wallet's chain rows", async () => {
    const { service, prisma } = setup();
    prisma.chainAccount.findMany.mockResolvedValue([chainRow()]);

    const views = await service.getChains("pid_01HASH");

    expect(views).toHaveLength(1);
    expect(views[0].accountType).toBe(SMART);
  });
});
