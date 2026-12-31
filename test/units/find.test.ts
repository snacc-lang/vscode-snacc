import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { find, type Machine, oldest, places } from "../../src/find";

let root: string;
let machine: Machine;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "find-"));
  machine = {
    system: "linux",
    home: path.join(root, "home"),
    env: { PATH: `${root}/first:${root}/second` },
    folder: `${root}/work`,
  };
});
afterEach(() => rm(root, { recursive: true }));

async function put(at: string, says: string, mode = 0o755): Promise<string> {
  const file = path.join(root, at);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `#!/bin/sh\necho "${says}"\n`);
  await chmod(file, mode);
  return file;
}

test("the setting goes before everything, and stands for itself alone", async () => {
  const other = await put("second/snacc", "snacc 1.0.0");
  const set = path.join(root, "own", "snacc");
  expect(await find(set, machine)).toEqual({ kind: "missing", path: set });
  await put("own/snacc", "snacc 2.0.0");
  expect(await find(set, machine)).toEqual({ kind: "found", path: set, version: "2.0.0" });
  expect(await find("", machine)).toEqual({ kind: "found", path: other, version: "1.0.0" });
});

test("PATH in its order, then where the installer puts it", async () => {
  expect(await find("", machine)).toEqual({ kind: "missing", path: undefined });
  const installed = await put("home/.local/bin/snacc", "snacc 1.0.0");
  expect(await find("", machine)).toMatchObject({ path: installed });
  const second = await put("second/snacc", "snacc 1.0.0");
  expect(await find("", machine)).toMatchObject({ path: second });
  const first = await put("first/snacc", "snacc 1.0.0");
  expect(await find("", machine)).toMatchObject({ path: first });
});

test("what nobody can run is passed over, and so is a directory", async () => {
  await put("first/snacc", "snacc 1.0.0", 0o644);
  await mkdir(path.join(root, "second/snacc"), { recursive: true });
  expect(await find("", machine)).toEqual({ kind: "missing", path: undefined });
});

test("a relative entry of PATH is not looked at, since the open folder could answer", () => {
  const all = places("", { ...machine, env: { PATH: ".:bin::/usr/bin" } });
  expect(all).toEqual(["/usr/bin/snacc", `${machine.home}/.local/bin/snacc`]);
});

test("~ and relative paths in the setting", () => {
  expect(places("~/bin/snacc", machine)).toEqual([`${machine.home}/bin/snacc`]);
  expect(places("bin/snacc", machine)).toEqual([`${root}/work/bin/snacc`]);
  expect(places("bin/snacc", { ...machine, folder: undefined })).toEqual([`${machine.home}/bin/snacc`]);
});

test("too old, new enough, and no snacc at all", async () => {
  const file = await put("first/snacc", "snacc 0.0.9");
  expect(await find("", machine)).toEqual({ kind: "old", path: file, version: "0.0.9" });
  await put("first/snacc", `snacc ${oldest}`);
  expect(await find("", machine)).toEqual({ kind: "found", path: file, version: oldest });
  await put("first/snacc", "snack 9.0.0");
  expect(await find("", machine)).toMatchObject({ kind: "broken", path: file });
  await writeFile(file, "#!/bin/sh\nexit 3\n");
  expect(await find("", machine)).toMatchObject({ kind: "broken", path: file });
});

test.runIf(process.platform === "win32")("Windows, with `Path` and the place of the installer", () => {
  const env = { Path: "C:\\tools", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" };
  expect(places("", { ...machine, system: "win32", env })).toEqual([
    "C:\\tools\\snacc.exe",
    "C:\\Users\\me\\AppData\\Local\\snacc\\snacc.exe",
  ]);
});
