import * as z from "zod/mini";

/** A line of `snacc test --json`. */
const Result = z.object({
  file: z.string(),
  name: z.string(),
  /** Nanoseconds. */
  time: z.number(),
  failure: z.nullable(z.string()),
});
export type Result = z.infer<typeof Result>;

export function result(line: string): Result {
  return Result.parse(JSON.parse(line));
}

export type Place = { readonly file: string; readonly line: number; readonly column: number };

/** The first place that a failure or a refusal names, counted from 1. */
export function place(text: string): Place | undefined {
  const [, file, line, column] = /^\s*(\S.*?\.sn):(\d+):(\d+)\b/m.exec(text) ?? [];
  if (file === undefined) return undefined;
  return { file, line: Number(line), column: Number(column) };
}
