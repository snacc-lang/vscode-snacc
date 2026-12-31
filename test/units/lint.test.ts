import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";

const root = path.join(import.meta.dirname, "..", "..");
function passes(code: string): boolean {
  const dir = mkdtempSync(path.join(tmpdir(), "lint-"));
  const file = path.join(dir, "example.ts");
  writeFileSync(file, `${code}\n`);
  const args = ["exec", "biome", "lint", "--error-on-warnings", `--config-path=${root}`, file];
  const { status } = spawnSync("pnpm", args, { cwd: root });
  rmSync(dir, { recursive: true });
  return status === 0;
}

test("no casts, no `any` and no `!`", () => {
  expect(passes("export const n = [1] as const;")).toBe(true);
  expect(passes("const some: unknown = 1;\nexport const n = some as number;")).toBe(false);
  expect(passes("export const n: any = 1;")).toBe(false);
  expect(passes("export const n = (all: number[]) => all[0]!;")).toBe(false);
});
