const escapes: Readonly<Record<string, number>> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, e: 27 };

/** The bytes of a string that gdb shows like one of C, and whether it left some out. */
export function bytes(shown: string): { bytes: number[]; cut: boolean } | undefined {
  const [, inside, more] = /^"((?:\\.|[^"\\])*)"(\.\.\.)?$/s.exec(shown) ?? [];
  if (inside === undefined) return undefined;
  const out: number[] = [];
  for (const [part, octal, one, plain] of inside.matchAll(/\\([0-7]{1,3})|\\(.)|([^\\]+)/gs)) {
    if (octal !== undefined) out.push(Number.parseInt(octal, 8));
    else if (one !== undefined) out.push(escapes[one] ?? one.charCodeAt(0));
    else out.push(...Buffer.from(plain ?? part));
  }
  return { bytes: out, cut: more !== undefined };
}

/** A string in quotes, as snacc prints one inside of a list. */
export function quote(bytes: readonly number[]): string {
  const text = new TextDecoder().decode(Uint8Array.from(bytes));
  const inside = text.replace(/[\p{Cc}"\\{}]/gu, (one) => {
    if (one === "\n") return "\\n";
    if (one === "\t") return "\\t";
    if (!/\p{Cc}/u.test(one)) return `\\${one}`;
    return [...Buffer.from(one)].map((byte) => `\\x${byte.toString(16).toUpperCase().padStart(2, "0")}`).join("");
  });
  return `"${inside}"`;
}
