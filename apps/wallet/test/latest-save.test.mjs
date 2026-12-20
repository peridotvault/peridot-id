// M3: debounced, serialized, latest-wins save queue + surfaced failures.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createLatestSave } from "../src/feat/chain/utils/latestSave.ts";

const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));

describe("createLatestSave", () => {
  it("debounces rapid changes and saves only the latest", async () => {
    const saved = [];
    const q = createLatestSave({ delayMs: 10, save: async (v) => { saved.push(v); } });
    q.schedule(1);
    q.schedule(2);
    q.schedule(3);
    await wait(30);
    assert.deepEqual(saved, [3]);
  });

  it("serializes saves so an older slow request never lands after a newer one", async () => {
    const events = [];
    let releaseFirst;
    const q = createLatestSave({
      delayMs: 5,
      save: (v) => {
        events.push(`start:${v}`);
        if (v === 1) {
          return new Promise((resolve) => {
            releaseFirst = () => {
              events.push("end:1");
              resolve();
            };
          });
        }
        events.push(`end:${v}`);
        return Promise.resolve();
      },
    });
    q.schedule(1);
    await wait(20);
    q.schedule(2);
    await wait(20);
    q.schedule(3);
    await wait(20);
    assert.deepEqual(events, ["start:1"], "the later values must wait for the in-flight save");
    releaseFirst();
    await wait(20);
    assert.deepEqual(events, ["start:1", "end:1", "start:3", "end:3"]);
  });

  it("reports failures instead of swallowing them and keeps saving newer values", async () => {
    const errors = [];
    const ok = [];
    const q = createLatestSave({
      delayMs: 5,
      save: async (v) => {
        if (v === 2) throw new Error("denied");
        ok.push(v);
      },
      onError: (e, v) => errors.push([e.message, v]),
      onSuccess: () => {},
    });
    q.schedule(2);
    await wait(25);
    assert.deepEqual(errors, [["denied", 2]]);
    assert.deepEqual(ok, []);
    q.schedule(3);
    await wait(20);
    assert.deepEqual(ok, [3]);
  });

  it("flush pushes the pending value immediately", async () => {
    const saved = [];
    const q = createLatestSave({ delayMs: 500, save: async (v) => { saved.push(v); } });
    q.schedule("final");
    await q.flush();
    assert.deepEqual(saved, ["final"]);
  });
});
