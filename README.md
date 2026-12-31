# snacc for VS Code

Colors, mistakes as you type, completion, renaming and formatting for [snacc](https://github.com/snacc-lang/snacc).

You need `snacc` itself, the extension starts `snacc lsp`. If it isn't in your `PATH`, put its place in the setting `snacc.path`.

It isn't in the store yet. To build and install it:

```sh
npm install
npx @vscode/vsce package
code --install-extension snacc-*.vsix
```

The extension is written in `editors/` of the snacc repository and copied here, so please send changes and bugs [over there](https://github.com/snacc-lang/snacc/issues).
