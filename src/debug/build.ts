import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import * as vscode from "vscode";
import type { Server } from "../server";
import type { Tasks } from "../tasks";
import { type Config, environment } from "./config";
import { panics, quiet } from "./gdb";
import type { Prepared } from "./relay";

/** The directory of one session: core and std in `lib`, where the build stands, and the executable. */
export class Build {
  readonly #server: Server;
  readonly #tasks: Tasks;
  readonly #top: string;

  constructor(server: Server, tasks: Tasks, top: string) {
    this.#server = server;
    this.#tasks = tasks;
    this.#top = top;
  }

  /** The directory, which is there before anything else, so that frames can be told apart. */
  static make(): Promise<string> {
    return mkdtemp(path.join(tmpdir(), "snacc-debug-"));
  }

  /** Where core and std stand. */
  get library(): string {
    return path.join(this.#top, "lib");
  }

  async run(config: Config, stop: AbortSignal): Promise<Prepared | undefined> {
    const snacc = await this.#server.binary();
    if (snacc === undefined) return undefined;
    // The build reads what is saved.
    await vscode.workspace.saveAll(false);
    // The debug information names core and std from where the build stands, so they are written out there.
    const library = this.library;
    try {
      await promisify(execFile)(snacc, ["util", "library", library], { timeout: 30_000, signal: stop });
    } catch (error) {
      if (stop.aborted) return undefined;
      this.#server.output.warn("core and std cannot be shown, since `snacc util library` did not work", error);
      await mkdir(library, { recursive: true });
    }
    const out = path.join(this.#top, "app");
    const task = await this.#tasks.debug(config.program, { out, cwd: library, tests: config.test !== undefined });
    if (!task || (await finished(task, stop)) !== 0) return undefined;
    const { test, env, stopOnEntry, cwd } = config;
    return {
      // With the file loaded first, gdb finds the places at once and says nothing about pending ones.
      commands: [...quiet, `file "${out}"`, ...(config.panics ? [panics] : []), ...(await skips(library))],
      launch: {
        program: out,
        cwd,
        args: test ? ["--exact", test.file, test.name] : config.args,
        stopAtBeginningOfMainSubprogram: stopOnEntry && !test,
        ...(env ? { env: environment(process.env, env) } : {}),
      },
    };
  }

  dispose(): Promise<void> {
    return rm(this.#top, { recursive: true, force: true });
  }
}

/** A step goes over what is from core and std, not into it. A `*` of gdb stays in one directory. */
async function skips(library: string): Promise<string[]> {
  const all = await readdir(library, { recursive: true });
  const directories = new Set(all.filter((one) => one.endsWith(".sn")).map((one) => path.dirname(one)));
  return [...directories].map((one) => `skip -gfi "${path.join(library, one, "*.sn")}"`);
}

/** Runs a task to its end, and gives the code of its process. */
async function finished(task: vscode.Task, stop: AbortSignal): Promise<number | undefined> {
  const parts: vscode.Disposable[] = [];
  let execution: vscode.TaskExecution | undefined;
  const kill = () => execution?.terminate();
  // The arguments name the directory of the session, so no other build has them.
  const ours = ({ execution }: { execution: vscode.TaskExecution }) =>
    JSON.stringify(execution.task.definition.args) === JSON.stringify(task.definition.args);
  try {
    const ended = new Promise<number | undefined>((done) => {
      parts.push(
        vscode.tasks.onDidEndTaskProcess((end) => {
          if (ours(end)) done(end.exitCode);
        }),
        // One whose process never started has no code.
        vscode.tasks.onDidEndTask((end) => {
          if (ours(end)) setImmediate(done, undefined);
        }),
      );
    });
    stop.addEventListener("abort", kill);
    execution = await vscode.tasks.executeTask(task);
    if (stop.aborted) kill();
    return await ended;
  } finally {
    stop.removeEventListener("abort", kill);
    for (const one of parts) one.dispose();
  }
}
