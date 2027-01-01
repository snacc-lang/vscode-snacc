import { type ChildProcessWithoutNullStreams, execFile, spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { promisify } from "node:util";
import { encode, Frames, type Message } from "./wire";

/** The first version that speaks the debug protocol well enough. */
const oldest = 14;

/** Why this gdb cannot be used, in one sentence with what to do. */
export async function unfit(gdb: string): Promise<string | undefined> {
  let said: string;
  try {
    said = (await promisify(execFile)(gdb, ["--version"], { timeout: 10_000 })).stdout;
  } catch {
    return `Debugging needs gdb, and "${gdb}" does not run: install gdb ${oldest} or newer, or set "gdb" in launch.json.`;
  }
  const version = major(said);
  if (version === undefined)
    return `"${gdb}" does not look like gdb: set "gdb" in launch.json to gdb ${oldest} or newer.`;
  if (version >= oldest) return undefined;
  return `gdb ${version} is too old: install gdb ${oldest} or newer, or set "gdb" in launch.json to one.`;
}

/** The major version that the first line of `gdb --version` ends with. */
export function major(said: string): number | undefined {
  const [first = ""] = said.split("\n", 1);
  const [, version] = /^GNU gdb\b.*?(\d+)\.\d+[^()]*$/.exec(first) ?? [];
  return version === undefined ? undefined : Number(version);
}

const settings = [
  "set debuginfod enabled off",
  // A program from somewhere may bring scripts along.
  "set auto-load off",
  "set breakpoint pending on",
  "set print elements 1000",
  "set print repeats unlimited",
  "set max-value-size 4194304",
  "set host-charset UTF-8",
  "set target-charset UTF-8",
];
/**
 * What gdb itself would print, as about each new breakpoint, would stand between what the program wrote. It is
 * turned off by commands of the session, since these say that they do so.
 */
export const quiet = ["set logging file /dev/null", "set logging redirect on", "set logging enabled on"];
/** Where a panic is caught, see the relay. The first breakpoint of a session, so its number is 1. */
export const panics = "break exit";
export const panicked = 1;

export type Listener = {
  message(message: Message): void;
  /** gdb ended, or what it says cannot be read. */
  gone(why: string): void;
};

/** One `gdb -i dap`, and the program that it runs. */
export class Gdb {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #frames = new Frames();
  #complaint = "";

  constructor(path: string, listener: Listener) {
    const args = ["-q", "-nx", ...settings.flatMap((one) => ["-iex", one])];
    this.#child = spawn(path, [...args, "-i", "dap"], { stdio: "pipe" });
    this.#child.stdout.on("data", (bytes: Buffer) => {
      try {
        for (const message of this.#frames.take(bytes)) {
          listener.message(message);
        }
      } catch (error) {
        listener.gone(`gdb sent something that cannot be read: ${error instanceof Error ? error.message : error}`);
        this.dispose();
      }
    });
    this.#child.stderr.on("data", (bytes: Buffer) => {
      this.#complaint = (this.#complaint + bytes.toString()).slice(-2_000);
    });
    // Writing to one that ended is told by `close`.
    this.#child.stdin.on("error", () => {});
    this.#child.on("error", (error) => listener.gone(`gdb did not start: ${error.message}`));
    this.#child.on("close", (code, signal) => {
      const how = signal ?? `code ${code}`;
      listener.gone(`gdb ended with ${how}. ${this.#complaint.trim()}`.trim());
    });
  }

  send(message: Message): void {
    if (this.#child.stdin.writable) this.#child.stdin.write(encode(message));
  }

  /** gdb does not take its program along when it is killed, so what it started goes first. */
  dispose(): void {
    const { pid, exitCode, signalCode } = this.#child;
    if (pid === undefined || exitCode !== null || signalCode !== null) return;
    for (const one of started(pid)) {
      try {
        process.kill(one, "SIGKILL");
      } catch (error) {
        // It ended by itself in between.
        if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
      }
    }
    this.#child.kill("SIGKILL");
  }
}

/** The processes that one started, and theirs, as Linux lists them. */
function started(pid: number): number[] {
  let children: string;
  try {
    children = readdirSync(`/proc/${pid}/task`)
      .map((task) => readFileSync(`/proc/${pid}/task/${task}/children`, "utf8"))
      .join(" ");
  } catch {
    // Gone already, and with it the list.
    return [];
  }
  const all = children.split(" ").filter(Boolean).map(Number);
  return [...all.flatMap(started), ...all];
}
