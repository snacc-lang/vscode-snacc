import path from "node:path";
import * as vscode from "vscode";
import type { Inside } from "../../src/extension";

export async function inside(): Promise<Inside> {
  const extension = vscode.extensions.getExtension<Inside>("snacc.snacc");
  if (!extension) throw new Error("the extension is not there");
  return extension.activate();
}

export function file(...parts: string[]): vscode.Uri {
  const [folder] = vscode.workspace.workspaceFolders ?? [];
  if (!folder) throw new Error("no folder is open");
  return vscode.Uri.file(path.join(folder.uri.fsPath, ...parts));
}

/** Waits for what comes of something, and says what it was still like when it does not. */
export async function until<T>(what: string, look: () => T | Promise<T>, right: (got: T) => boolean): Promise<T> {
  const end = Date.now() + 30_000;
  for (;;) {
    const got = await look();
    if (right(got)) return got;
    if (Date.now() > end) throw new Error(`${what}: still ${JSON.stringify(got)}`);
    await new Promise((next) => setTimeout(next, 50));
  }
}

export async function open(uri: vscode.Uri): Promise<vscode.TextEditor> {
  return vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
}

export async function write(editor: vscode.TextEditor, text: string): Promise<void> {
  const all = new vscode.Range(0, 0, editor.document.lineCount, 0);
  await editor.edit((edit) => edit.replace(all, text));
}
