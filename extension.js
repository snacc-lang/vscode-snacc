// All that VS Code needs: start `snacc lsp`. What the server offers, the client shows by itself.
const { workspace } = require('vscode');
const { LanguageClient } = require('vscode-languageclient/node');

let client;

exports.activate = () => {
  const command = workspace.getConfiguration('snacc').get('path');
  client = new LanguageClient(
    'snacc',
    'snacc',
    { command, args: ['lsp'] },
    { documentSelector: [{ language: 'snacc' }] },
  );
  return client.start();
};

exports.deactivate = () => client?.stop();
