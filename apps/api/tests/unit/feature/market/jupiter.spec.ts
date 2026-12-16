import { normalizeJupiterBuild, JupiterProvider } from '../../../../src/integrations/market/jupiter-provider';

const TAKER = '11111111111111111111111111111111';
const MINT = 'So11111111111111111111111111111111111111112';
const OUT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const FEE = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
const JUP = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';

const raw = {
  inputMint: MINT,
  outputMint: OUT,
  inAmount: '1000000',
  outAmount: '250000',
  otherAmountThreshold: '248750',
  priceImpactPct: '0.01',
  routePlan: [{ swapInfo: { label: 'Raydium' } }, { swapInfo: { label: 'Orca' } }],
  setupInstructions: [{
    programId: 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
    accounts: [{ pubkey: TAKER, isWritable: true, isSigner: true }, { pubkey: MINT, isWritable: false, isSigner: false }],
    data: Buffer.from([1, 2, 3]).toString('base64'),
  }],
  swapInstruction: {
    programId: JUP,
    accounts: [{ pubkey: TAKER, isWritable: false, isSigner: true }, { pubkey: OUT, isWritable: true, isSigner: false }],
    data: Buffer.from([4, 5]).toString('base64'),
  },
  cleanupInstruction: null,
};

test('normalizes Jupiter build instructions into execute_batch calls', () => {
  const result = normalizeJupiterBuild(raw, { inputMint: MINT, outputMint: OUT, amount: '1000000', slippageBps: 100, taker: TAKER, feeAccount: FEE, platformFeeBps: 50 });
  expect(result.calls).toHaveLength(2);
  expect(result.outAmount).toBe('250000');
  expect(result.routeLabels).toEqual(['Raydium', 'Orca']);
  expect(result.calls[0].data).toBe(Buffer.from([1, 2, 3]).toString('base64url'));
  expect(result.calls[1].target).toBe(JUP);
});

test('rejects unknown programs, mint mismatch, and missing PDA delegation', () => {
  expect(() => normalizeJupiterBuild({ ...raw, swapInstruction: { ...raw.swapInstruction, programId: 'Unknown1111111111111111111111111111111111' } }, { inputMint: MINT, outputMint: OUT, amount: '1000000', slippageBps: 100, taker: TAKER, feeAccount: FEE, platformFeeBps: 50 })).toThrow('Unsupported swap program');
  expect(() => normalizeJupiterBuild({ ...raw, outputMint: FEE }, { inputMint: MINT, outputMint: OUT, amount: '1000000', slippageBps: 100, taker: TAKER, feeAccount: FEE, platformFeeBps: 50 })).toThrow('mints mismatch');
  expect(() => normalizeJupiterBuild({ ...raw, setupInstructions: [], swapInstruction: { ...raw.swapInstruction, accounts: [{ pubkey: OUT, isWritable: true, isSigner: false }] } }, { inputMint: MINT, outputMint: OUT, amount: '1000000', slippageBps: 100, taker: TAKER, feeAccount: FEE, platformFeeBps: 50 })).toThrow('delegate');
});

test('provider sends the server key and integrator fee params', async () => {
  const original = global.fetch;
  const calls: any[] = [];
  global.fetch = jest.fn(async (url: string, options: any) => {
    calls.push({ url: String(url), options });
    return { ok: true, status: 200, headers: new Headers(), json: async () => raw };
  }) as any;
  try {
    const provider = new JupiterProvider({ get: (k: string) => k === 'JUPITER_API_KEY' ? 'secret' : undefined } as any);
    await provider.build({ inputMint: MINT, outputMint: OUT, amount: '1000000', slippageBps: 100, taker: TAKER, feeAccount: FEE, platformFeeBps: 50 });
    expect(calls[0].options.headers['x-api-key']).toBe('secret');
    const params = new URL(calls[0].url).searchParams;
    expect(params.get('platformFeeBps')).toBe('50');
    expect(params.get('feeAccount')).toBe(FEE);
    expect(calls[0].url).not.toContain('secret');
  } finally { global.fetch = original; }
});

test('accepts the canonical ATA and Token-2022 program ids', () => {
  const ata = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
  const token22 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
  const built = normalizeJupiterBuild(
    {
      ...raw,
      setupInstructions: [
        { programId: ata, accounts: [{ pubkey: TAKER, isWritable: true, isSigner: true }], data: Buffer.from([1]).toString('base64') },
        { programId: token22, accounts: [{ pubkey: TAKER, isWritable: false, isSigner: false }], data: Buffer.from([2]).toString('base64') },
      ],
    },
    { inputMint: MINT, outputMint: OUT, amount: '1000000', slippageBps: 100, taker: TAKER, feeAccount: FEE, platformFeeBps: 50 },
  );
  expect(built.calls.map((c) => c.target)).toEqual([ata, token22, JUP]);
});

test('rate limit cooldown follows the reset header and reports it', async () => {
  const original = global.fetch;
  const calls: string[] = [];
  global.fetch = jest.fn(async (url: string) => {
    calls.push(String(url));
    return {
      ok: false,
      status: 429,
      headers: new Headers({ "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 10) }),
      json: async () => ({}),
    };
  }) as any;
  try {
    const provider = new JupiterProvider({ get: () => undefined } as any);
    const req = { inputMint: MINT, outputMint: OUT, amount: '1000000', slippageBps: 100, taker: TAKER, feeAccount: FEE, platformFeeBps: 50 };
    await expect(provider.build(req)).rejects.toThrow(/rate-limited/);
    await expect(provider.build(req)).rejects.toThrow(/rate-limited/);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('lite-api.jup.ag');
  } finally {
    global.fetch = original;
  }
});

test('caches identical build requests briefly so the free rate limit is not burned', async () => {
  const original = global.fetch;
  let calls = 0;
  global.fetch = jest.fn(async () => {
    calls += 1;
    return { ok: true, status: 200, headers: new Headers(), json: async () => raw };
  }) as any;
  try {
    const provider = new JupiterProvider({ get: () => undefined } as any);
    const req = { inputMint: MINT, outputMint: OUT, amount: '1000000', slippageBps: 100, taker: TAKER, feeAccount: FEE, platformFeeBps: 50 };
    await Promise.all([provider.build(req), provider.build(req)]);
    await provider.build(req);
    expect(calls).toBe(1);
  } finally {
    global.fetch = original;
  }
});
