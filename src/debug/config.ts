import * as z from "zod/mini";

/** What stands in a `launch.json`, once the program and the rest are found. */
export const Config = z.object({
  program: z.string(),
  args: z._default(z.array(z.string()), []),
  env: z.optional(z.record(z.string(), z.nullable(z.string()))),
  cwd: z.string(),
  stopOnEntry: z._default(z.boolean(), false),
  panics: z._default(z.boolean(), true),
  gdb: z._default(z.string(), "gdb"),
  /** One test of the program, which the test view sets. */
  test: z.optional(z.object({ file: z.string(), name: z.string() })),
});
export type Config = z.infer<typeof Config>;

/** The environment of the program, when it is not just the one of the editor. `null` takes a name out. */
export function environment(
  own: Readonly<Record<string, string | undefined>>,
  changes: Readonly<Record<string, string | null>>,
): Record<string, string> {
  const all = Object.entries({ ...own, ...changes });
  return Object.fromEntries(all.flatMap(([name, value]) => (typeof value === "string" ? [[name, value]] : [])));
}
