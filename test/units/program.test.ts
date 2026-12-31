import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { directory, program } from "../../src/program";

test("the closest directory with a main.sn, or the file alone", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "program-"));
  const inner = path.join(root, "inner");
  const file = path.join(inner, "deep", "one.sn");
  await mkdir(path.dirname(file), { recursive: true });
  expect(await program(file)).toBe(file);
  await writeFile(path.join(root, "main.sn"), "");
  expect(await program(file)).toBe(root);
  await writeFile(path.join(inner, "main.sn"), "");
  expect(await program(file)).toBe(inner);
  await rm(root, { recursive: true });
});

test("where it runs", () => {
  expect(directory("/work/one.sn")).toBe("/work");
  expect(directory("/work")).toBe("/work");
});
