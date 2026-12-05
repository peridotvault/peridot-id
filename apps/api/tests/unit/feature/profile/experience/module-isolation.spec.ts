import * as fs from "fs";
import * as path from "path";

/**
 * ANT-430 F10 (plan rev 5 §13) — experience/ module isolation.
 *
 * The leveling core must never depend on money-movement or chain code:
 * `experience/` imports nothing from `fiat/`, `wallet/`, or `chain/`.
 * QA grep-verified this manually for M1; this test locks it in so a future
 * import cannot silently couple XP awards to balances or chain state.
 */
describe("experience/ module isolation (F10)", () => {
  const dir = path.join(__dirname, "..", "..", "..", "..", "..", "src", "modules", "profile");
  const files = ["api", "schemas", "services"]
    .flatMap((layer) => {
      const d = path.join(dir, layer, "experience");
      return fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith(".ts")).map((f) => `${layer}/experience/${f}`) : [];
    })
    .sort();

  expect(files.length).toBeGreaterThan(0);

  // Static `import … from "…"` / `export … from "…"`, dynamic `import("…")`,
  // and `require("…")` — any specifier reaching a fiat/, wallet/, or chain/ dir.
  const FORBIDDEN = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["'][^"']*\/(fiat|wallet|chain)\//;

  it.each(files)("%s imports nothing from fiat/, wallet/, or chain/", (file) => {
    const src = fs.readFileSync(path.join(dir, file), "utf8");
    const hits = src.split("\n").filter((line) => FORBIDDEN.test(line));
    expect(
      hits,
    ).toEqual([]);
  });
});
