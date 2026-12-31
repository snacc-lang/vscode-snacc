// Copies the grammar from a checkout of snacc, where it is written: pnpm grammar PATH.
// With --check it only says whether both are the same.
import { copyFile, readFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({ options: { check: { type: "boolean" } }, allowPositionals: true });
const [checkout] = positionals;
if (checkout === undefined) throw new Error("which checkout? pnpm grammar PATH");
const name = "snacc.tmLanguage.json";
const from = path.join(checkout, "editors", "textmate", name);
const to = path.join(import.meta.dirname, "..", "syntaxes", name);
if (!values.check) await copyFile(from, to);
else if (!(await readFile(from)).equals(await readFile(to))) {
  console.error(`${name} is not the one of ${checkout}: run pnpm grammar ${checkout}`);
  process.exitCode = 1;
}
