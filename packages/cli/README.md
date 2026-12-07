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

This works for links shared from the same computer, because that's where the manage token is kept.

## Reveal a share link

```bash
burnpass reveal "https://burnpass.link/s/abc123#..." --save-to .env --as DB_PASSWORD
```

Quote the link so your shell keeps the part after `#`. If the secret has a passphrase, `reveal` asks for it, or reads it from `--passphrase-env NAME`. It checks with BurnPass first and only asks when the secret needs one. `--save-to` and `--as` work the same as for replies below. Revealing a share link uses it up.

## Ask someone for a secret

```bash
burnpass request "Stripe API key" --name "Sam from Northwind"
```

`request` prints a request link to send to the other person. When they've replied, save their reply straight into a file:

```bash
burnpass reveal <request id> --save-to .env --as STRIPE_API_KEY
```

Without `--as`, `--save-to` writes the reply to a new file. Without `--save-to`, the reply is printed. A reply can be revealed once.

To cancel a request nobody has answered yet:

```bash
burnpass cancel <request id>
```

## Using it with AI agents

Let the agent run `burnpass` with `--file`, `--env` and `--save-to`, so the secret goes from a file to the encryption, or from a revealed link to a file, without the agent ever seeing it. Don't paste secrets into the chat.

## What's kept on your computer

Manage tokens and reply links are saved in `~/.config/burnpass/links.json` (or under `$XDG_CONFIG_HOME`), readable only by you. Entries are removed once they're used or expire.

Set `BURNPASS_ORIGIN` to point the CLI at another BurnPass server.

## License

[MIT](LICENSE)
