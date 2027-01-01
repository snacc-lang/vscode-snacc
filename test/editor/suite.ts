import Mocha from "mocha";

/** What VS Code calls. */
export async function run(): Promise<void> {
  const mocha = new Mocha({ ui: "bdd", timeout: 60_000 });
  mocha.suite.emit("pre-require", globalThis, "", mocha);
  if (process.env.SUITE === "restricted") await import("./restricted");
  else if (process.env.SUITE === "alone") await import("./alone");
  // In a VS Code of its own, so that its tasks and stops are not in the way of the rest.
  else if (process.env.SUITE === "debugging") await import("./debugging");
  else await import("./trusted");
  await new Promise<void>((done, fail) => {
    mocha.run((failed) => (failed > 0 ? fail(new Error(`${failed} failed`)) : done()));
  });
}
