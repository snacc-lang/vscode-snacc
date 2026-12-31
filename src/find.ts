import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gte, valid } from "semver";

/** The first version whose server and JSON this extension knows. */
export const oldest = "0.1.0-alpha.1";

/** What the search depends on, so that a test can bring its own. */
export type Machine = {
  readonly system: NodeJS.Platform;
  readonly home: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Where a relative `snacc.path` starts. */
  readonly folder: string | undefined;
};

export type Answer =
  | { readonly kind: "found"; readonly path: string; readonly version: string }
  | { readonly kind: "old"; readonly path: string; readonly version: string }
  | { readonly kind: "broken"; readonly path: string; readonly why: string }
  | { readonly kind: "missing"; readonly path: string | undefined };

/** The files that could be snacc, the best first. A setting stands for itself alone. */
export function places(setting: string, machine: Machine): string[] {
  if (setting !== "") {
    const written = setting.startsWith("~/") ? path.join(machine.home, setting.slice(2)) : setting;
    return [path.resolve(machine.folder ?? machine.home, written)];
  }
  const windows = machine.system === "win32";
  const name = windows ? "snacc.exe" : "snacc";
  // Windows says `Path`, and only the environment of the process itself reads it in any case.
  const key = Object.keys(machine.env).find((one) => one.toUpperCase() === "PATH") ?? "PATH";
  // A relative entry would find a program that somebody put into the open folder.
  const known = (machine.env[key] ?? "").split(path.delimiter).filter((one) => path.isAbsolute(one));
  const local = machine.env.LOCALAPPDATA;
  if (windows && local) known.push(path.join(local, "snacc"));
  if (!windows) known.push(path.join(machine.home, ".local", "bin"));
  return known.map((directory) => path.join(directory, name));
}

export async function find(setting: string, machine: Machine): Promise<Answer> {
  const all = places(setting, machine);
  for (const one of all) if (await runs(one)) return ask(one);
  return { kind: "missing", path: setting === "" ? undefined : all[0] };
}

async function runs(file: string): Promise<boolean> {
  try {
    await access(file, constants.X_OK);
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

async function ask(file: string): Promise<Answer> {
  let said: string;
  try {
    said = (await promisify(execFile)(file, ["--version"], { timeout: 10_000 })).stdout.trim();
  } catch (error) {
    return { kind: "broken", path: file, why: error instanceof Error ? error.message : String(error) };
  }
  const version = said.startsWith("snacc ") ? valid(said.slice("snacc ".length)) : null;
  if (version === null) return { kind: "broken", path: file, why: `its --version says "${said}"` };
  return { kind: gte(version, oldest) ? "found" : "old", path: file, version };
}
