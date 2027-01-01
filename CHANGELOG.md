# Changelog

## 0.3.0

- Debugging on Linux with gdb 14 or newer: press `F5`, or click the bug beside the play button.
- Breakpoints with conditions, stepping, and a stop at every panic with its text.
- Strings, lists, options, variants, records and maps look the way snacc prints them.
- Debug one test from the test view.

## 0.2.0

- Written anew in TypeScript, in one small file.
- It finds snacc by itself: the setting `snacc.path`, then `PATH`, then where the installer puts it. When it can't, it says so and shows you where to go.
- Run and build a program from the palette, or with the play button above it.
- Your tests are in the test view, and `run test` above a test shows its result right there.
- Tasks for `run`, `test`, `build` and `check`. What they find is in the list of problems, warnings and notes too.
- The bottom of the window shows which snacc runs. If it crashes it comes back, and after the fifth time in three minutes it tells you.
- Files are formatted when you save.
- Much better colors, also for `snacc` blocks in Markdown.
- In a folder that you don't trust, nothing runs and its `snacc.path` is not used.

## 0.1.0

- Colors, and everything that `snacc lsp` offers.
