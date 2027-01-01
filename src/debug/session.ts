import { stat } from "node:fs/promises";
import path from "node:path";
import * as vscode from "vscode";
import * as z from "zod/mini";
import { directory, program } from "../program";
import type { Server } from "../server";
import { menu } from "../status";
import type { Tasks } from "../tasks";
import { Adapter } from "./adapter";
import { Build } from "./build";
import { Config } from "./config";
import { unfit } from "./gdb";

/** What may stand in a `launch.json`: everything can be left out there. */
const Written = z.looseObject({
  program: z.optional(z.string()),
  cwd: z.optional(z.string()),
  gdb: z.optional(z.string()),
});

/** Makes what the editor needs to debug snacc, and gives it all back at the end. */
export function debugging(server: Server, tasks: Tasks): vscode.Disposable {
  const open = new Set<Adapter>();
  return vscode.Disposable.from(
    vscode.debug.registerDebugConfigurationProvider("snacc", {
      // `F5` without a `launch.json` asks with nothing at all.
      resolveDebugConfiguration: (_, given) => ({
        ...given,
        type: "snacc",
        request: "launch",
        name: given.name || "Debug program",
      }),
      resolveDebugConfigurationWithSubstitutedVariables: (folder, given) => resolve(server, folder, given),
    }),
    vscode.debug.registerDebugAdapterDescriptorFactory("snacc", {
      createDebugAdapterDescriptor: async (session) => {
        const config = Config.parse(session.configuration);
        const adapter = new Adapter(server, tasks, config, await Build.make());
        open.add(adapter);
        const ended = vscode.debug.onDidTerminateDebugSession((one) => {
          if (one.id !== session.id) return;
          ended.dispose();
          open.delete(adapter);
          adapter.dispose();
        });
        return new vscode.DebugAdapterInlineImplementation(adapter);
      },
    }),
    { dispose: () => open.forEach((one) => void one.dispose()) },
  );
}

/** Fills in what was left out, or says in one sentence why nothing starts. */
export async function resolve(
  server: Server,
  folder: vscode.WorkspaceFolder | undefined,
  given: vscode.DebugConfiguration,
): Promise<vscode.DebugConfiguration | undefined> {
  const no = (why: string) => {
    void vscode.window.showErrorMessage(why);
    return undefined;
  };
  if (!vscode.workspace.isTrusted) return no("Nothing is debugged in a folder that you don't trust.");
  if (process.platform !== "linux") {
    return no('Debugging snacc works on Linux only: use "Run program" here, or open the project on a Linux machine.');
  }
  const written = Written.safeParse(given);
  if (!written.success) return no(`The debug configuration is not right: ${z.prettifyError(written.error)}`);
  if ((await server.binary()) === undefined) return menu(server).then(() => undefined);
  const from = folder?.uri.fsPath ?? "";
  const named = written.data.program;
  const target = named ? path.resolve(from, named) : await front(folder);
  if (target === undefined) return no('Open a .sn file, or set "program" in launch.json.');
  if (
    !(await stat(target).then(
      () => true,
      () => false,
    ))
  )
    return no(`There is no program at ${target}.`);
  const gdb = written.data.gdb || "gdb";
  const why = await unfit(gdb);
  if (why !== undefined) return no(why);
  const cwd = written.data.cwd ? path.resolve(from, written.data.cwd) : directory(target);
  const config = Config.safeParse({ ...given, program: target, cwd, gdb });
  if (!config.success) return no(`The debug configuration is not right: ${z.prettifyError(config.error)}`);
  return {
    ...config.data,
    type: "snacc",
    request: "launch",
    name: given.name,
    // Where a run of one test is looked for again.
    ...(given.marker === undefined ? {} : { marker: given.marker }),
  };
}

/** The program of the file in front, or the folder when that is one. */
async function front(folder: vscode.WorkspaceFolder | undefined): Promise<string | undefined> {
  const document = vscode.window.activeTextEditor?.document;
  if (document?.languageId === "snacc" && document.uri.scheme === "file") return program(document.uri.fsPath);
  if (!folder) return undefined;
  const main = path.join(folder.uri.fsPath, "main.sn");
  return (await stat(main).then(
    () => true,
    () => false,
  ))
    ? folder.uri.fsPath
    : undefined;
}
