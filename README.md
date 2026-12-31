<p align="center"><img src="images/icon.png" alt="" width="96"></p>

# snacc for VS Code

Everything you need to write [snacc](https://snacc.bar), a friendly little programming language.

![A program in VS Code: it changes a name that cannot change, and the message says to write mut](images/editor.png)

- **Mistakes show up as you type**, and most of them come with a fix that you can click.
- **Your tests are in the test view.** Click `run test` above one and you see right there what came of it.
- **Run your program** with the play button, or build it from the palette.
- **Rename things without fear.** It changes all files at once, and says no when the new name doesn't fit.
- **Files are tidy when you save them.** If you'd rather not, turn off `editor.formatOnSave` for snacc.

Completion, hover, go to definition, outline and folding are there too.

## Getting started

You need snacc itself, [here is how to get it](https://snacc.bar/manual/docs/start). The extension looks for it in your `PATH` and where the installer puts it. If yours is somewhere else, write that into the setting `snacc.path`.

The extension isn't in the store yet. Take the `.vsix` from the [releases](https://github.com/snacc-lang/vscode-snacc/releases), or make one with `pnpm install && pnpm package`, and then:

```sh
code --install-extension snacc-*.vsix
```

Open a `.sn` file, and you should see the version of snacc at the bottom right. Click it if something is stuck: you can restart the server there, or see what it says.

## Tasks

`run`, `test`, `build` and `check` are tasks, so you can give them a key or arguments of their own in `tasks.json`:

```json
{ "type": "snacc", "command": "run", "path": "server", "args": ["--port", "8080"] }
```

A single file without a folder runs too, only that it starts in your home directory then. VS Code wants it so.

## Folders you don't trust

You can read a program from a stranger and still see what is wrong with it. It isn't run, built or tested until you trust the folder, and neither is a `snacc.path` that came along with it. There is no telemetry.

## Something is off?

Tell us in the [issues](https://github.com/snacc-lang/vscode-snacc/issues), we'd love to hear it. How to change something is in [CONTRIBUTING](CONTRIBUTING.md).

## License

[Boost Software License 1.0](LICENSE).
