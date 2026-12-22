# burnpass

Share a password from your terminal through a [burnpass.link](https://burnpass.link) link that works once. The secret is encrypted on your computer before it's sent, so BurnPass only ever stores ciphertext.

```bash
npx burnpass share < password.txt
```

Needs Node 20.19 or later.

## Share a secret

```bash
burnpass share < password.txt
burnpass share --file .env --key DB_PASSWORD
burnpass share --env DEPLOY_TOKEN --expires 1h
burnpass share --passphrase
```

`share` prints the share link. With no `--env` or `--file` it reads stdin, or asks for the secret in the terminal without showing it.

| Option                  | What it does                                                    |
| ----------------------- | --------------------------------------------------------------- |
| `--file PATH`           | Share the contents of a file.                                   |
| `--file PATH --key NAME`| Share one key from a `.env` file.                               |
| `--env NAME`            | Share an environment variable.                                  |
| `--expires`             | `1h`, `1d`, `3d` or `7d`. The default is `1d`.                  |
| `--passphrase`          | Ask for a passphrase the person opening the link must also know.|
| `--passphrase-env NAME` | Read the passphrase from an environment variable.               |

To destroy a link before anyone opens it:

```bash
burnpass destroy <share link or secret id>
```

This works for links shared from the same computer, because that's where the manage token is kept. `destroy` and `cancel` refuse a link from another website, and so does `reveal`, before they send anything.

## Reveal a share link

```bash
burnpass reveal "https://burnpass.link/s/abc123#..." --save-to .env --as DB_PASSWORD
```

Quote the link so your shell keeps the part after `#`. If the secret has a passphrase, `reveal` asks for it, or reads it from `--passphrase-env NAME`. It checks with BurnPass first and only asks when the secret needs one. Where the secret goes works the same as for replies below. Revealing a share link uses it up.

## Ask someone for a secret

```bash
burnpass request "Stripe API key" --name "Sam from Northwind"
```

`request` prints a request link to send to the other person. When they've replied, save their reply straight into a file:

```bash
burnpass reveal <request id> --save-to .env --as STRIPE_API_KEY
```

Without `--as`, `--save-to` writes the reply to a new file. A reply can be revealed once.

Without `--save-to`, `reveal` copies the secret to your clipboard and clears it 45 seconds later, as long as you haven't copied something else since. It isn't printed, so it stays out of your scrollback and logs. Add `--print` when you do want it printed, for example to pipe it into another command. Where there's no clipboard, such as over SSH or in CI, `reveal` stops before revealing and asks for `--save-to` or `--print`.

Clipboard managers that keep a history may still hold a copy, so `--save-to` is the better choice for anything you keep.

To cancel a request nobody has answered yet:

```bash
burnpass cancel <request id>
```

## Using it with AI agents

Agents like Claude Code can run `burnpass` for you. With `--file`, `--env` and `--save-to`, the secret moves between your files and the link, and the agent works with the link. If an agent runs `reveal` without `--save-to`, the secret goes to your clipboard.

For Claude, install the [BurnPass plugin](https://github.com/burnpass-link/burnpass/tree/main/plugins/burnpass), which teaches it all of this.

### As an MCP server

AI tools without a shell, or ones you'd rather not give one, can use `burnpass mcp`. It runs on your computer and talks to the tool over stdio, so secrets are still encrypted here.

Claude Code:

```bash
claude mcp add burnpass -- npx -y burnpass mcp
```

Cursor (`.cursor/mcp.json`) or VS Code (`.vscode/mcp.json`, under `"servers"`):

```json
{
    "mcpServers": {
        "burnpass": {
            "command": "npx",
            "args": ["-y", "burnpass", "mcp", "--folder", "${workspaceFolder}"]
        }
    }
}
```

It gives the tool six tools: `share_secret_from_file`, `share_secret`, `destroy_secret`, `request_secret`, `save_reply_to_file` and `cancel_secret_request`. There's no tool to reveal a secret, so a secret never comes back into the conversation. Replies go straight into a file.

It only reads and writes files inside `--folder`, which defaults to the folder it starts in. Pass `--folder` more than once to allow several. It refuses a file, your home folder, any folder that contains your home folder, and the root of the disk, so a prompt can't talk it into sharing your SSH keys. It follows links to where a file really is and checks that place, but a hard link inside an allowed folder can point at a file outside it, and BurnPass can't tell, and another program that can change files in the folder could swap a folder or file for a link at the moment BurnPass saves.

## What's kept on your computer

Manage tokens and reply links are saved in `~/.config/burnpass/links.json` (or under `$XDG_CONFIG_HOME`), readable only by you. Entries are removed once they're used or expire. `share` and `request` check the file first and stop before sending anything if it's damaged, can't be read or can't be written, and a link saved through a symlink updates the file it points to. If several commands save at once, they take turns through a short-lived `links.json.lock` file, so no link is lost. A lock left by a command that was stopped is cleared after 10 seconds, and a command that still can't get the lock after 30 seconds stops with a message and undoes what it sent.

`reveal` checks where the secret will be saved before it opens anything. If saving or copying still fails after the secret is open, the secret is kept in a new file in the same folder, readable only by you, and the message says where. Delete that file once you've moved the secret.

When `--save-to` adds a key to an existing `.env` file and the write fails, the file is put back as it was and the secret is kept in a private file. Only if putting it back fails too does the message say the `.env` file may be incomplete.

Set `BURNPASS_ORIGIN` to point the CLI at another BurnPass server.

## License

[MIT](LICENSE)
