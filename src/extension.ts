import * as vscode from "vscode";
import { debugging } from "./debug/session";
import { program } from "./program";
import { Server } from "./server";
import { menu, Status } from "./status";
import { type Command, Tasks } from "./tasks";
import { lens, Tests } from "./tests";

let server: Server | undefined;

/** For the tests, which look at it from outside. */
export type Inside = { readonly server: Server; readonly tests: Tests };

export async function activate(context: vscode.ExtensionContext): Promise<Inside> {
  // The lens of the server shows its result in the test view, and the server itself where that knows no such test.
  const here: Server = new Server(async (command, args, next) => {
    if (command !== lens || !(await tests.lens(args))) return next(command, args);
  });
  server = here;
  const tests = new Tests(here);
  const tasks = new Tasks(here);

  /** The file that a button or the palette is about, when something can be done with it. */
  const front = async (uri: unknown): Promise<string | undefined> => {
    if ((await here.binary()) === undefined) return menu(here).then(() => undefined);
    const at = uri instanceof vscode.Uri ? uri : vscode.window.activeTextEditor?.document.uri;
    return at?.scheme === "file" ? at.fsPath : undefined;
  };
  const task = async (command: Command, uri: unknown) => {
    const file = await front(uri);
    const task = file && (await tasks.of(command, await program(file)));
    if (task) await vscode.tasks.executeTask(task);
  };
  const commands = {
    "snacc.restart": () => here.start(),
    "snacc.output": () => here.output.show(),
    "snacc.menu": () => menu(here),
    "snacc.run": (uri: unknown) => task("run", uri),
    "snacc.build": (uri: unknown) => task("build", uri),
    "snacc.debug": async (uri: unknown) => {
      const file = await front(uri);
      if (!file) return;
      const target = await program(file);
      const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(target));
      const config = { type: "snacc", request: "launch", name: "Debug program", program: target };
      await vscode.debug.startDebugging(folder, config);
    },
    "snacc.tests": async (uri: unknown) => {
      const file = await front(uri);
      if (file && !(await tests.program(await program(file)))) {
        void vscode.window.showInformationMessage("There are no tests in this program yet.");
      }
    },
  };
  context.subscriptions.push(
    tests,
    new Status(here),
    debugging(here, tasks),
    vscode.tasks.registerTaskProvider("snacc", tasks),
    vscode.workspace.onDidChangeConfiguration((change) => {
      if (change.affectsConfiguration("snacc.path")) return here.start();
    }),
    ...Object.entries(commands).map(([name, run]) => vscode.commands.registerCommand(name, run)),
  );
  await here.start();
  return { server: here, tests };
}

export async function deactivate(): Promise<void> {
  await server?.dispose();
}
