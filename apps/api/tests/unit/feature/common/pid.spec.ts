import { PID_HANDLE_REGEX, PID_REGEX, canonicalizePidHandle, isPid, isPidHandle, normalizePidHandle, toPid } from "../../../../src/shared/pid";

describe("normalizePidHandle", () => {
  it("lowercases and trims", () => {
    expect(normalizePidHandle("  Ifal ")).toBe("ifal");
  });
});

describe("canonicalizePidHandle (ANT-804 edge 1)", () => {
  it("collapses case, spacing, NFKC and zero-width chars to one canonical form", () => {
    expect(canonicalizePidHandle("  ALICE ")).toBe("alice");
    expect(canonicalizePidHandle("alice​")).toBe("alice");
    expect(canonicalizePidHandle("ＡＬＩＣＥ")).toBe("alice");
  });

  it("keeps distinct spellings distinct (confusables covered by trademark review, not folding)", () => {
    expect(canonicalizePidHandle("perid0t")).not.toBe(canonicalizePidHandle("peridot"));
  });
});

describe("toPid / isPid", () => {
  it("builds the permanent handle@pid identity", () => {
    expect(toPid("ifal")).toBe("ifal@pid");
    expect(toPid("IFAL")).toBe("ifal@pid");
  });

  it("rejects invalid handles", () => {
    expect(() => toPid("ab")).toThrow("Invalid PID handle");
    expect(() => toPid("has-dash")).toThrow("Invalid PID handle");
    expect(() => toPid("has space")).toThrow("Invalid PID handle");
  });

  it("validates full PIDs and legacy formats", () => {
    expect(isPid("ifal@pid")).toBe(true);
    expect(isPid("pid_01K4Y4DWMK7YSH8X4JQY9M4T6P")).toBe(false);
    expect(isPid("IFAL@pid")).toBe(false);
    expect(isPidHandle("ifal")).toBe(true);
    expect(isPidHandle("ab")).toBe(false);
    expect(PID_HANDLE_REGEX.test("ranaufal")).toBe(true);
    expect(PID_REGEX.test("ranaufal@pid")).toBe(true);
  });
});
