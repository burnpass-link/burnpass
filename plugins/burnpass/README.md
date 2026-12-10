# BurnPass for Claude

Ask Claude to share a password or API key, and it turns it into a [burnpass.link](https://burnpass.link) link that opens once.

Claude works with the link. The secret goes straight from your file into the link, and from a link straight into your file or clipboard, so it stays out of the chat. Claude doesn't print a secret unless you ask it to.

## Install

```bash
claude plugin marketplace add burnpass-link/burnpass
claude plugin install burnpass@burnpass
```

## Things to ask

| You say | Claude does |
| --- | --- |
| "Share DB_PASSWORD from .env, expiring in an hour." | Makes a one-time link from that key. |
| "Put this link in .env.local as STRIPE_API_KEY." | Saves the secret into that file. |
| "Reveal this link." | Copies the secret to your clipboard for 45 seconds. |
| "Ask Sam for the staging Stripe key." | Makes a request link for you to send Sam. |
| "Save Sam's reply into .env as STRIPE_API_KEY." | Saves the reply into that file. |
| "Destroy the link I just made." | Turns the link off before anyone opens it. |

## How it works

- Claude runs the [`burnpass`](https://www.npmjs.com/package/burnpass) CLI with `npx --yes burnpass@0.2.0`.
- The secret is encrypted on your computer. Only the encrypted text is sent to burnpass.link.
- The key is the part of the link after `#`, which never reaches the server.
- Each link opens once, then the secret is gone.
- Links you made and requests you're waiting on are remembered in `~/.config/burnpass/links.json`, so you can destroy them or save a reply later.

## Good to know

- Chat apps that preview links can use up a one-time link. Send it by email or somewhere without previews.
- Revealing a link uses it up, so don't ask Claude to check a link you meant to pass on.
- Passphrases are typed in your own terminal. Run `npx burnpass share --passphrase` there yourself.

## Requirements

- Claude Code
- Node 20.19 or later

## Source

The CLI's code is in [packages/cli](https://github.com/burnpass-link/burnpass/tree/main/packages/cli). Every npm release is published from GitHub Actions with provenance.

## License

[MIT](LICENSE)
