// H3: EVM and Solana RPC calls are bounded by a hard timeout even when the
// server never answers (fetch hangs until the AbortSignal fires).
import { EvmRpc } from "@peridotvault/pid-evm";

const originalFetch = global.fetch;

function hangingFetch() {
  return jest.fn(
    (_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        const rejectAborted = () => reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
        if (signal?.aborted) rejectAborted();
        else signal?.addEventListener("abort", rejectAborted);
      }),
  );
}

afterEach(() => {
  global.fetch = originalFetch;
});

describe("RPC timeouts (H3)", () => {
  it("EvmRpc aborts a hanging request and fails over to the next endpoint", async () => {
    const fetchMock = hangingFetch();
    global.fetch = fetchMock as unknown as typeof fetch;
    const rpc = new EvmRpc(["https://rpc-a.test", "https://rpc-b.test"], 25);
    const started = Date.now();
    await expect(rpc.chainId()).rejects.toThrow();
    const elapsed = Date.now() - started;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(elapsed).toBeLessThan(1000);
    const init = (fetchMock.mock.calls[0] as unknown[])[1] as RequestInit;
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

});
