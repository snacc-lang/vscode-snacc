/** What a type name of gdb says about a value. */
export type Spelled =
  | { readonly kind: "str" }
  | { readonly kind: "list" | "set" | "map" | "tuple" }
  | { readonly kind: "record"; readonly name: string }
  | { readonly kind: "array" }
  | { readonly kind: "pointer" }
  | { readonly kind: "byte" | "float" | "plain" };

export function spelled(type: string): Spelled {
  if (/ \[\d+\]$/.test(type)) return { kind: "array" };
  if (type.endsWith("*")) return { kind: "pointer" };
  if (type === "u8" || type === "i8") return { kind: "byte" };
  if (type === "f32" || type === "f64") return { kind: "float" };
  if (!type.startsWith("struct ")) return { kind: "plain" };
  const full = bare(type);
  if (full === "str") return { kind: "str" };
  if (full.startsWith("(")) return { kind: "tuple" };
  const [name = full] = full.split("(", 1);
  if (name === "List") return { kind: "list" };
  if (name === "Map") return { kind: "map" };
  if (name === "Set") return { kind: "set" };
  return { kind: "record", name };
}

/** The name as snacc writes it. */
export function bare(type: string): string {
  return type.replace(/^(struct|enum|union) /, "");
}

/** The type of what a pointer leads to, written so that gdb reads it again in a cast. */
export function cast(pointer: string): string | undefined {
  const inner = pointer.replace(/\s*\*$/, "");
  if (inner.includes("(*)")) return undefined;
  const [, word, name, stars] = /^(struct|enum|union) (.+?)((?: \*+)?)$/.exec(inner) ?? [];
  if (word === undefined || name === undefined) return inner;
  return `${word} '${name}'${stars ?? ""}`;
}
