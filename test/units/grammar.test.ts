import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { beforeAll, expect, test } from "vitest";
import { createOnigScanner, createOnigString, loadWASM } from "vscode-oniguruma";
import textmate from "vscode-textmate";

const files: Record<string, string> = {
  "source.snacc": "snacc.tmLanguage.json",
  "markdown.snacc.codeblock": "markdown.tmLanguage.json",
};
const registry = new textmate.Registry({
  onigLib: Promise.resolve({ createOnigScanner, createOnigString }),
  loadGrammar: async (scope) => {
    const file = files[scope];
    if (file === undefined) return null;
    const at = path.join(import.meta.dirname, "..", "..", "syntaxes", file);
    return textmate.parseRawGrammar(await readFile(at, "utf8"), at);
  },
});
beforeAll(async () => {
  await loadWASM(await readFile(createRequire(import.meta.url).resolve("vscode-oniguruma/release/onig.wasm")));
});

/** Each piece of a text with its innermost scope, without the name of the language. */
async function read(text: string, scope = "source.snacc"): Promise<[string, string][]> {
  const grammar = await registry.loadGrammar(scope);
  let state = textmate.INITIAL;
  return text.split("\n").flatMap((line) => {
    const { tokens, ruleStack } = grammar?.tokenizeLine(line, state) ?? { tokens: [], ruleStack: state };
    state = ruleStack;
    return tokens.map(({ startIndex, endIndex, scopes }): [string, string] => [
      line.slice(startIndex, endIndex),
      (scopes.at(-1) ?? "").replace(/\.snacc$/, ""),
    ]);
  });
}
async function scope(text: string, piece: string): Promise<string | undefined> {
  return (await read(text)).find(([one]) => one === piece)?.[1];
}

test("a function, a value and a type say what they are where they are defined", async () => {
  expect(await scope("area := (side: int) -> int { side }", "area")).toBe("entity.name.function");
  expect(await scope("run := () { }", "run")).toBe("entity.name.function");
  expect(await scope("push! := (&mut self) { }", "push!")).toBe("entity.name.function");
  expect(await scope("first(T: Row) := (all: &List(T)) { }", "first")).toBe("entity.name.function");
  expect(await scope("long := (", "long")).toBe("entity.name.function");
  expect(await scope("limit := (1 + 2) * 3", "limit")).toBe("variable.other.readwrite");
  expect(await scope("Point := (x: int, y: int)", "Point")).toBe("entity.name.type");
});

test("words are words, except behind a dot and with a `!`", async () => {
  expect(await scope("mut n := 1", "mut")).toBe("storage.modifier");
  expect(await scope("if a and b { }", "and")).toBe("keyword.operator.wordlike");
  expect(await scope("bits.and(a, b)", "and")).toBe("entity.name.function.member");
  expect(await scope("it.test!()", "test!")).toBe("entity.name.function.member");
  expect(await scope("a!=b", "a")).toBe("variable.other.readwrite");
});

test("modules, and what is taken from them", async () => {
  expect(await read("use std.fs.(Dir, open)")).toEqual([
    ["use", "keyword.control.import"],
    [" ", "meta.use"],
    ["std", "entity.name.namespace"],
    [".", "punctuation.accessor"],
    ["fs", "entity.name.namespace"],
    [".", "punctuation.accessor"],
    ["(", "punctuation.section.parens.begin"],
    ["Dir", "entity.name.type"],
    [", ", "meta.use"],
    ["open", "entity.name.namespace"],
    [")", "punctuation.section.parens.end"],
  ]);
  expect(await scope("f := (dir: &fs.Dir) { }", "fs")).toBe("entity.name.namespace");
});

test("numbers", async () => {
  for (const [text, kind] of [
    ["0xFF_FF", "hex"],
    ["0b10_10", "binary"],
    ["2.5e-3", "float"],
    ["1e9", "float"],
    ["1_000", "integer"],
  ] as const) {
    expect(await scope(`x := ${text}`, text)).toBe(`constant.numeric.${kind}`);
  }
  expect(await scope("0..10", "..")).toBe("keyword.operator.range");
});

test("what is inside of a string is code again", async () => {
  expect(await read('"a\\n{f({1}, "b")}c"')).toEqual([
    ['"', "punctuation.definition.string.begin"],
    ["a", "string.quoted.double"],
    ["\\n", "constant.character.escape"],
    ["{", "punctuation.section.embedded.begin"],
    ["f", "entity.name.function"],
    ["(", "punctuation.section.parens"],
    ["{", "punctuation.section.block.begin"],
    ["1", "constant.numeric.integer"],
    ["}", "punctuation.section.block.end"],
    [",", "punctuation.separator.comma"],
    [" ", "meta.embedded.line"],
    ['"', "punctuation.definition.string.begin"],
    ["b", "string.quoted.double"],
    ['"', "punctuation.definition.string.end"],
    [")", "punctuation.section.parens"],
    ["}", "punctuation.section.embedded.end"],
    ["c", "string.quoted.double"],
    ['"', "punctuation.definition.string.end"],
  ]);
  expect(await scope('"\\q"', "\\q")).toBe("invalid.illegal.escape");
});

test("a string that nobody closed ends with its line", async () => {
  for (const open of ['x := "half', 'x := "half {f(', 'x := "half { { ']) {
    expect(await scope(`${open}\nmut n := 1`, "mut")).toBe("storage.modifier");
  }
});

test("a block of code in Markdown", async () => {
  const text = (language: string) => `\`\`\`${language}\nmut n := 1\n\`\`\``;
  const pieces = await read(text("snacc"), "markdown.snacc.codeblock");
  expect(pieces).toContainEqual(["mut", "storage.modifier"]);
  expect(pieces.at(-1)).toEqual(["```", "punctuation.definition.markdown"]);
  expect(await read(text("rust"), "markdown.snacc.codeblock")).not.toContainEqual(["mut", "storage.modifier"]);
});
