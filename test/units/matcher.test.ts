import { readFile } from "node:fs/promises";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { expect, test } from "vitest";
import manifest from "../../package.json" with { type: "json" };

// Read as VS Code does it: the lines without colors, and each pattern on a line of its own.
type Found = { severity: string; file?: string; line?: string; column?: string; message?: string; code?: string };
type Pattern = { regexp: string } & { [part in "file" | "line" | "column" | "severity" | "message" | "code"]?: number };

function found(text: string): Found[] {
  const lines = stripVTControlCharacters(text).split(/\r?\n/);
  return manifest.contributes.problemMatchers.flatMap(({ name, severity }) => {
    const pattern = manifest.contributes.problemPatterns.find((one) => one.name === name);
    if (!pattern) throw new Error(`no pattern ${name}`);
    const patterns: Pattern[] = pattern.patterns ?? [pattern];
    return lines.flatMap((_, at) => {
      const out: Found = { severity };
      for (const [i, { regexp, ...parts }] of patterns.entries()) {
        const match = new RegExp(regexp).exec(lines[at + i] ?? "");
        if (!match) return [];
        for (const part of ["file", "line", "column", "message", "code"] as const) {
          const group = parts[part];
          const text = group === undefined ? undefined : match[group];
          if (text !== undefined) out[part] = text;
        }
        const level = parts.severity === undefined ? undefined : match[parts.severity];
        if (level !== undefined) out.severity = level === "note" ? "info" : level;
      }
      return [out];
    });
  });
}
const said = (name: string) => readFile(path.join(import.meta.dirname, "said", `${name}.txt`), "utf8");

const mismatch = {
  file: "/tmp/snacks/broken/main.sn",
  line: "1",
  column: "46",
  message: "expected `int`, found `str`",
  code: "type.value.mismatch",
};
const unused = {
  file: "/tmp/snacks/noted/main.sn",
  line: "2",
  column: "5",
  message: "unused variable `unused`",
  code: "unused.name",
};

test("a mistake, as a terminal and as a file gets it", async () => {
  expect(found(await said("broken.terminal"))).toEqual([{ severity: "error", ...mismatch }]);
  expect(found(await said("broken.plain"))).toEqual([{ severity: "error", ...mismatch }]);
});

test.each(["terminal", "plain"])("a warning and a note are no mistakes, as a %s", async (form) => {
  expect(found(await said(`noted.${form}`))).toEqual([
    { severity: "warning", ...unused },
    {
      severity: "info",
      file: "/tmp/snacks/noted/main.sn",
      line: "4",
      column: "22",
      message: "a string with nothing but one value",
      code: "plain.text",
    },
  ]);
});

test("a test that fails is none, since the test view has those", async () => {
  expect(found(await said("failed.terminal"))).toEqual([]);
});
