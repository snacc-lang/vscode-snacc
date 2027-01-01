import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import * as z from "zod/mini";
import { spelled } from "../../src/debug/spelled";
import { bytes, quote } from "../../src/debug/text";
import { Values } from "../../src/debug/values";
import { Variable } from "../../src/debug/wire";

// What gdb answered while the program in `recorded/values` stood on its last line.
const Book = z.object({
  locals: z.number(),
  gdb: z.record(z.string(), z.record(z.string(), z.unknown())),
});
const Listed = z.object({ variables: z.array(Variable) });
const Evaluated = z.looseObject({
  result: z.string(),
  type: z.optional(z.string()),
  variablesReference: z.number(),
  memoryReference: z.optional(z.string()),
});

async function replay() {
  const book = Book.parse(
    JSON.parse(await readFile(path.join(import.meta.dirname, "recorded", "values.json"), "utf8")),
  );
  const answer = (command: string, args: Record<string, unknown>) => {
    const key = `${command} ${JSON.stringify(args, Object.keys(args).sort())}`;
    const said = book.gdb[key];
    if (!said || "refused" in said) throw new Error(`not recorded: ${key}`);
    return said;
  };
  const values = new Values({
    children: async (variablesReference, start, count) => {
      const args = { variablesReference, ...(start === undefined ? {} : { start, count }) };
      return Listed.parse(answer("variables", args)).variables;
    },
    evaluate: async (expression) => {
      const { result, ...rest } = Evaluated.parse(answer("evaluate", { expression, context: "watch" }));
      return { ...rest, name: "", value: result };
    },
  });
  return { book, values };
}

const Shown = z.array(Variable);

/** Every local of the recording, shown anew from what gdb said then. */
async function locals() {
  const { book, values } = await replay();
  const raw = Listed.parse(book.gdb[`variables {"variablesReference":${book.locals}}`]).variables;
  const all = new Map<string, Variable>();
  for (const one of raw) all.set(one.name, await values.show(one));
  const value = (name: string) => all.get(name)?.value;
  const inside = async (name: string) => {
    const one = all.get(name);
    if (!one) throw new Error(`no ${name}`);
    const under = one.indexedVariables
      ? await values.unfold(one.variablesReference, "indexed", 0, 2)
      : await values.unfold(one.variablesReference);
    return Shown.parse(under ?? []).map((it) => `${it.name}: ${it.value}`);
  };
  return { value, inside };
}

test("values are shown as snacc prints them", async () => {
  const { value } = await locals();
  const expected = {
    text: '"a \\"quoted\\" \\{line\\}\\n\\t, é"',
    xs: "[10, 20, 30]",
    names: '["here", ""]',
    nested: '[["a"], ["b", "c"]]',
    p: 'Point(x = 4, name = "here")',
    some: "Some(4)",
    none: "None",
    shapes: "[Circle(1.5), Rect(2.0, 3.0), Dot]",
    map: 'Map(("a", 1), ("b", 2))',
    set: 'Set(["q", "r"])',
    tree: "Node(v = 1, left = Node(v = 2, left = Leaf))",
    pair: "(200, -5)",
    other: "Item(a = 1)",
    // Two types are called Item, so the items of a list of one are left alone.
    items: "[...]",
  };
  for (const [name, shown] of Object.entries(expected)) expect(value(name), name).toBe(shown);
});

test("long ones are cut", async () => {
  const { value } = await locals();
  expect(value("long")).toBe(`"${"x".repeat(200)}"...`);
  expect(value("many")).toMatch(/^\[0, 1, 2, .*, \.\.\.\]$/);
  expect(value("many")?.length).toBeLessThan(140);
});

test("what unfolds is what is inside", async () => {
  const { inside } = await locals();
  expect(await inside("xs")).toEqual(["0: 10", "1: 20"]);
  expect(await inside("map")).toEqual(['"a": 1', '"b": 2']);
  expect(await inside("set")).toEqual(['0: "q"', '1: "r"']);
  expect(await inside("some")).toEqual(["0: 4"]);
  expect(await inside("items")).toEqual(["...: two types are named Item, which gdb cannot tell apart"]);
});

test("the kind comes from the name of the type, never from the fields", () => {
  expect(spelled("struct str").kind).toBe("str");
  expect(spelled("struct List(List(int))").kind).toBe("list");
  expect(spelled("struct (int, str)").kind).toBe("tuple");
  expect(spelled("struct Listing").kind).toBe("record");
  expect(spelled("struct str [3]").kind).toBe("array");
  expect(spelled("struct Tree *").kind).toBe("pointer");
});

test("the bytes of a string of C, and back in quotes", () => {
  expect(bytes('"a\\"\\\\b\\n\\303\\251é"')).toEqual({ bytes: [...Buffer.from('a"\\b\néé')], cut: false });
  expect(bytes('"ab"...')?.cut).toBe(true);
  expect(bytes("0x1234")).toBeUndefined();
  expect(quote([...Buffer.from('{"}\u0001é')])).toBe('"\\{\\"\\}\\x01é"');
});
