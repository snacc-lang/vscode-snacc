# Contributing

Thanks for having a look! What the editor knows about your program comes from [snacc](https://github.com/snacc-lang/snacc) itself (`compiler/editor/lsp`), so a wrong mistake or a missing completion belongs there. This repository has the part around it.

```sh
pnpm install
pnpm lint && pnpm types && pnpm test
SNACC=$(which snacc) xvfb-run -a pnpm test:editor   # in a real VS Code, which it downloads
pnpm package                                        # snacc-VERSION.vsix
```

To try it, open the folder in VS Code and press `F5` after `pnpm build`.

The colors in `syntaxes/snacc.tmLanguage.json` are a copy too. Change them in snacc, in `editors/textmate`, and then run `pnpm grammar PATH-OF-SNACC`. CI compares the two.

## Releasing

1. Set the version in `package.json`, and write what is new into `CHANGELOG.md`.
2. Push a tag with that version, like `v0.2.0`. CI makes the release with the `.vsix`.
3. Publish that same file in both stores, see below.

What has to be there once, before the first time:

| Store | Needs |
|---|---|
| [Marketplace](https://marketplace.visualstudio.com/manage) | the publisher `snacc`, and a token from Azure DevOps with the scope *Marketplace: Manage* |
| [Open VSX](https://open-vsx.org) (VSCodium, Cursor) | an account with the publisher agreement signed, a token, and the namespace: `pnpm dlx ovsx create-namespace snacc` |

```sh
pnpm exec vsce publish --packagePath snacc-0.2.0.vsix   # asks for VSCE_PAT
pnpm dlx ovsx publish snacc-0.2.0.vsix                  # asks for OVSX_PAT
```

No token is in this repository or its CI.
