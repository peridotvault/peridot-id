import { startOriginsRefresh } from "../../../../src/shared/origins-refresh";

describe("startOriginsRefresh (M1)", () => {
  it("ticks on the interval and stops cleanly", async () => {
    jest.useFakeTimers();
    try {
      const refresh = jest.fn(async () => undefined);
      const stop = startOriginsRefresh(refresh, 1_000);
      await jest.advanceTimersByTimeAsync(3_000);
      expect(refresh).toHaveBeenCalledTimes(3);
      stop();
      await jest.advanceTimersByTimeAsync(3_000);
      expect(refresh).toHaveBeenCalledTimes(3);
    } finally {
      jest.useRealTimers();
    }
  });
});
