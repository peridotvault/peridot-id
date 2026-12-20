import { capMapSize } from "../../../../src/shared/bounded-cache";

describe("capMapSize (L3)", () => {
  it("evicts oldest insertion-order keys until under the cap", () => {
    const map = new Map<string, number>();
    for (const k of ["a", "b", "c", "d"]) map.set(k, 1);
    capMapSize(map, 2);
    expect([...map.keys()]).toEqual(["c", "d"]);
  });
});
