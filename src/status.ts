import * as vscode from "vscode";
import { type Health, installing, type Server, setting } from "./server";

/** The item at the bottom, while a snacc file is in front. */
export class Status implements vscode.Disposable {
  readonly #item = vscode.window.createStatusBarItem("snacc.status", vscode.StatusBarAlignment.Right, 100);
  readonly #parts: vscode.Disposable[];

  constructor(server: Server) {
    this.#item.name = "snacc";
    this.#item.command = "snacc.menu";
    this.#parts = [
      this.#item,
      server.onChange((health) => this.#draw(health)),
      vscode.window.onDidChangeActiveTextEditor((editor) => this.#place(editor)),
    ];
    this.#draw(server.health);
    this.#place(vscode.window.activeTextEditor);
  }

  #place(editor: vscode.TextEditor | undefined): void {
    if (editor?.document.languageId === "snacc") this.#item.show();
    else this.#item.hide();
  }

  #draw(health: Health): void {
    const { text, about, color } = look(health);
    this.#item.text = text;
    this.#item.tooltip = about;
    this.#item.backgroundColor = color && new vscode.ThemeColor(color);
  }

  dispose(): void {
    for (const one of this.#parts) one.dispose();
  }
}

function look(health: Health): { text: string; about: string; color?: string } {
  switch (health.kind) {
    case "starting":
      return { text: "$(loading~spin) snacc", about: "snacc is starting" };
    case "running":
      return { text: `snacc ${health.version}`, about: health.path };
    case "absent":
      return { text: "$(warning) snacc", about: health.why, color: "statusBarItem.warningBackground" };
    case "dead":
      return { text: "$(error) snacc", about: health.why, color: "statusBarItem.errorBackground" };
  }
}

type Choice = vscode.QuickPickItem & { readonly go: () => unknown };

export async function menu(server: Server): Promise<void> {
  const all: Choice[] = [
    { label: "$(debug-restart) Restart server", go: () => server.start() },
    { label: "$(output) Show output", go: () => server.output.show() },
    { label: "$(settings-gear) Open setting", go: setting },
  ];
  if (server.health.kind === "absent") {
    all.unshift({ label: "$(link-external) How to install", go: () => vscode.env.openExternal(installing) });
  }
  const picked = await vscode.window.showQuickPick(all, { placeHolder: look(server.health).about });
  await picked?.go();
}
