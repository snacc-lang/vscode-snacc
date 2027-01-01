import { randomUUID } from "node:crypto";
import * as vscode from "vscode";
import * as z from "zod/mini";

/** What came of a test that ran under the debugger. Without a code it did not run to its end. */
export type Outcome = { readonly code: number | undefined; readonly output: string };

const Told = z.looseObject({
  type: z.literal("event"),
  event: z.string(),
  body: z.optional(z.looseObject({ output: z.optional(z.string()), exitCode: z.optional(z.number()) })),
});

/** Debugs one test of a program, and waits until that session is over. */
export async function debugTest(
  program: string,
  test: { file: string; name: string },
  stop: vscode.CancellationToken,
): Promise<Outcome> {
  const marker = randomUUID();
  const parts: vscode.Disposable[] = [];
  let code: number | undefined;
  let output = "";
  let session: vscode.DebugSession | undefined;
  const ours = (one: vscode.DebugSession) => one.configuration.marker === marker;
  try {
    const ended = new Promise<void>((done) => {
      parts.push(
        vscode.debug.onDidTerminateDebugSession((one) => {
          if (ours(one)) done();
        }),
        vscode.debug.onDidStartDebugSession((one) => {
          if (!ours(one)) return;
          session = one;
          if (stop.isCancellationRequested) void vscode.debug.stopDebugging(one);
        }),
        vscode.debug.registerDebugAdapterTrackerFactory("snacc", {
          createDebugAdapterTracker: (one) =>
            ours(one)
              ? {
                  onDidSendMessage: (message: unknown) => {
                    const told = Told.safeParse(message);
                    if (!told.success) return;
                    if (told.data.event === "output") output += told.data.body?.output ?? "";
                    if (told.data.event === "exited") code = told.data.body?.exitCode;
                  },
                }
              : undefined,
        }),
        stop.onCancellationRequested(() => {
          if (session) void vscode.debug.stopDebugging(session);
        }),
      );
    });
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(program));
    const config = { type: "snacc", request: "launch", name: `test ${test.name}`, program, test, marker };
    if (await vscode.debug.startDebugging(folder, config)) await ended;
    return { code, output };
  } finally {
    for (const one of parts) one.dispose();
  }
}
