# BurnPass for Claude

You want Claude to send a teammate the database password from your `.env`, or to drop an API key someone sends you into the right file. But anything Claude reads ends up in the conversation, and the conversation is the last place a secret should be.

This plugin adds a skill that teaches Claude to use the [`burnpass`](https://www.npmjs.com/package/burnpass) command line tool. The secret goes from a file or environment variable straight into a [burnpass.link](https://burnpass.link) link that opens once, and from a revealed link straight into a file or your clipboard. Claude only ever handles the link.

## Install

In Claude Code:

```bash
claude plugin marketplace add burnpass-link/burnpass
claude plugin install burnpass@burnpass
```

## What you can ask

- "Share DB_PASSWORD from .env with BurnPass, expiring in an hour."
- "Reveal this link into .env.local as STRIPE_API_KEY: https://burnpass.link/s/..."
- "Ask Sam for the staging Stripe key with BurnPass." Then, once Sam has replied: "Save the reply into .env as STRIPE_API_KEY."
- "Destroy the link I just made."

When a link is revealed without a file to save to, the secret goes to your clipboard and clears after 45 seconds. Claude doesn't print it unless you ask.

## What it runs and sends

The skill runs `npx --yes burnpass@0.1.2`, which npm downloads the first time. It needs Node 20.19 or later and a shell, so it works in Claude Code.

The CLI encrypts the secret on your computer with AES-256-GCM and sends only the ciphertext to `https://burnpass.link/api`. The key travels after the `#` in the link, which is never sent to the server. Requests are encrypted the same way, and replies use a key pair made on your computer. Manage tokens and reply links are kept in `~/.config/burnpass/links.json`, readable only by you, so you can destroy a link or reveal a reply later.

The CLI's source is in [packages/cli](https://github.com/burnpass-link/burnpass/tree/main/packages/cli), and every npm release is published from GitHub Actions with provenance.

## License

[MIT](LICENSE)
