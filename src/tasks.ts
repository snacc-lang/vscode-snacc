import { homedir } from "node:os";
import path from "node:path";
import * as vscode from "vscode";
import * as z from "zod/mini";
import { directory, program } from "./program";
import type { Server } from "./server";

const Command = z.enum(["run", "test", "build", "check"]);
export type Command = z.infer<typeof Command>;

/** What stands in a `tasks.json`. */
const Definition = z.object({
  type: z.literal("snacc"),
  command: Command,
  path: z.optional(z.string()),
  args: z.optional(z.array(z.string())),
});
type Definition = z.infer<typeof Definition>;

/** Where a debug build writes to and stands, and whether it is the one of the tests. */
export type Debugged = { readonly out: string; readonly cwd: string; readonly tests: boolean };

const matchers = ["$snacc", "$snacc-warning", "$snacc-note", "$snacc-plain"];
const groups = { build: vscode.TaskGroup.Build, check: vscode.TaskGroup.Build, test: vscode.TaskGroup.Test };

export class Tasks implements vscode.TaskProvider {
  readonly #server: Server;

  constructor(server: Server) {
    this.#server = server;
  }

  /** The program in front, and those that are a folder of the workspace. */
  async provideTasks(): Promise<vscode.Task[]> {
    const files = (vscode.workspace.workspaceFolders ?? []).map((one) => path.join(one.uri.fsPath, "main.sn"));
    const front = vscode.window.activeTextEditor?.document;
    if (front?.languageId === "snacc" && front.uri.scheme === "file") files.push(front.uri.fsPath);
    const programs = new Set(await Promise.all(files.map(program)));
    const tasks: vscode.Task[] = [];
    for (const one of programs) {
      // A folder without a `main.sn` is no program.
      if (path.basename(one) === "main.sn") continue;
      for (const command of Command.options) {
        const task = await this.of(command, one);
        if (task) tasks.push(task);
      }
    }
    return tasks;
  }

  async resolveTask(task: vscode.Task): Promise<vscode.Task | undefined> {
    const read = Definition.safeParse(task.definition);
    if (!read.success) {
      this.#server.output.error(`the task ${task.name} is not right: ${z.prettifyError(read.error)}`);
      return undefined;
    }
    // VS Code needs the very definition that it gave.
    return this.#make(read.data, task.definition, task.scope, task.name);
  }

  /** The task that runs a command on a program. */
  async of(command: Command, program: string): Promise<vscode.Task | undefined> {
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(program));
    const inside = folder ? path.relative(folder.uri.fsPath, program) : program;
    const definition: Definition = { type: "snacc", command, ...(inside === "" ? {} : { path: inside }) };
    return this.#make(definition, definition, folder, `${command} ${path.basename(program)}`);
  }

  /** The build that a debug session starts with: its mistakes are listed as those of every task. */
  async debug(program: string, { out, cwd, tests }: Debugged): Promise<vscode.Task | undefined> {
    const args = [...(tests ? ["--tests"] : []), "--debug", "--set", "debug.variables=1", "--out", out];
    const definition: Definition = { type: "snacc", command: "build", path: program, args };
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(program));
    const task = await this.#make(definition, definition, folder, `debug ${path.basename(program)}`, cwd);
    if (task) task.group = groups.build;
    return task;
  }

  async #make(
    { command, path: to = "", args = [] }: Definition,
    given: vscode.TaskDefinition,
    scope: vscode.Task["scope"],
    name: string,
    cwd?: string,
  ): Promise<vscode.Task | undefined> {
    const snacc = await this.#server.binary();
    if (snacc === undefined) return undefined;
    const folder = typeof scope === "object" ? scope : vscode.workspace.workspaceFolders?.[0];
    const target = path.resolve(folder?.uri.fsPath ?? "", to);
    // Whole paths go in, so that the matchers find the files wherever the program is.
    // The colored form is the one that says what is only a warning, and NO_COLOR would turn it off.
    const execution = new vscode.ProcessExecution(snacc, [command, "--color", "always", target, ...args], {
      // Without a folder, VS Code starts nothing anywhere else than at home.
      cwd: cwd ?? (folder ? directory(target) : homedir()),
      // VS Code makes links of the places by itself, and older ones read those of a program as a part of the line.
      env: { SNACC_LINKS: "off" },
    });
    const task = new vscode.Task(given, scope ?? vscode.TaskScope.Workspace, name, "snacc", execution, matchers);
    if (command !== "run") task.group = groups[command];
    return task;
  }
}
