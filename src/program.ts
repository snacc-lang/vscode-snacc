import { access } from "node:fs/promises";
import path from "node:path";

/** The program of a file, as the server sees it: the closest directory above with a `main.sn`, or the file alone. */
export async function program(file: string): Promise<string> {
  for (let at = path.dirname(file); ; at = path.dirname(at)) {
    if (await exists(path.join(at, "main.sn"))) return at;
    if (at === path.dirname(at)) return file;
  }
}

/** Where snacc runs for a program, and what the paths that it prints start from. */
export function directory(program: string): string {
  return path.extname(program) === ".sn" ? path.dirname(program) : program;
}

function exists(file: string): Promise<boolean> {
  return access(file).then(
    () => true,
    () => false,
  );
}
