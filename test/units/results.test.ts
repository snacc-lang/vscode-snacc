import { expect, test } from "vitest";
import { place, result } from "../../src/results";

test("a line of `snacc test --json`", () => {
  const line = '{"file":"main.sn","name":"adds","runs":1,"failed":0,"time":384644,"failure":null}';
  expect(result(line)).toEqual({ file: "main.sn", name: "adds", time: 384644, failure: null });
  expect(() => result('{"file":"main.sn"}')).toThrow();
  expect(() => result("no tests")).toThrow();
});

test("the place of a failure", () => {
  const at = (line: number, column: number, file = "main.sn") => ({ file, line, column });
  expect(place("main.sn:13:5: assertion failed\n  13 |     f() == 1\n")).toEqual(at(13, 5));
  expect(place("panic: index 6 out of bounds: length 3 [index.item.bounds]\n  main.sn:19:7 in test\n")).toEqual(
    at(19, 7),
  );
  expect(place("/my work/a b.sn:3:21: expected `int` [type.value.mismatch]")).toEqual(at(3, 21, "/my work/a b.sn"));
  expect(place("timed out after 1:30:20")).toBeUndefined();
});
