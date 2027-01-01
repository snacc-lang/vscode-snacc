import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import * as vscode from "vscode";
import { resolve } from "../../src/debug/session";
import { file, inside, open, until } from "./inside";

describe("a folder that nobody trusts", () => {
  it("is checked with the snacc of the machine, and not with the one that it names", async () => {
    assert.equal(vscode.workspace.isTrusted, false);
    const { server } = await inside();
    await open(file("main.sn"));
    const health = await until(
      "the server",
      () => server.health,
      ({ kind }) => kind === "running",
    );
    assert.ok(health.kind === "running" && !health.path.startsWith(file().fsPath), JSON.stringify(health));
    await assert.rejects(access(file("ran").fsPath), "the snacc of the folder ran");
  });

  it("does not run its tests", async () => {
    const { tests } = await inside();
    assert.deepEqual(await tests.program(file().fsPath), { passed: 0, failed: 0, broken: 0 });
  });

  it("does not debug it", async () => {
    // Not `startDebugging`: the editor asks for trust first, in a window that waits for somebody.
    const { server } = await inside();
    const folder = vscode.workspace.workspaceFolders?.[0];
    const config = { type: "snacc", request: "launch", name: "Debug program", program: file().fsPath };
    assert.equal(await resolve(server, folder, config), undefined);
  });
});
