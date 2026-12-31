import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import * as vscode from "vscode";
import { inside, until } from "./inside";

describe("a file without a folder", () => {
  it("runs", async () => {
    await inside();
    assert.equal(vscode.workspace.workspaceFolders, undefined);
    await until(
      "the file",
      () => vscode.window.activeTextEditor,
      (one) => one?.document.languageId === "snacc",
    );
    await vscode.commands.executeCommand("snacc.run");
    const ran = path.join(homedir(), "ran");
    await until(
      "what it wrote",
      () => readFile(ran, "utf8").catch(String),
      (text) => text === "on my own",
    );
  });
});
