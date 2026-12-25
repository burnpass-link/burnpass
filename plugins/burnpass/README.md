# BurnPass for Claude

Ask Claude to share a password or API key, and it turns it into a BurnPass link that opens once.

Claude works with the link. The secret goes straight from your file into the link, and from a link straight into your file or clipboard, so it stays out of the chat. Claude doesn't print a secret unless you ask it to.

## Things to ask

| You say | Claude does |
| --- | --- |
| "Share DB_PASSWORD from my env file, expiring in an hour." | Makes a one-time link from that key. |
| "Put this link in my env file as STRIPE_API_KEY." | Saves the secret into that file. |
| "Reveal this link." | Copies the secret to your clipboard for 45 seconds. |
| "Ask Sam for the staging Stripe key." | Makes a request link for you to send Sam. |
| "Save Sam's reply into my env file as STRIPE_API_KEY." | Saves the reply into that file. |
| "Destroy the link I just made." | Turns the link off before anyone opens it. |

## How it works

- Claude runs the open source BurnPass command line tool on your computer.
- The secret is encrypted on your computer. Only the encrypted text is sent to BurnPass.
- The key is the part of the link after the hash sign, which never reaches the server.
- Each link opens once, then the secret is gone.
- The links you made and the requests you're waiting on are remembered on your computer, so you can destroy them or save a reply later.

## Good to know

- Link previews only load a page with a button, so they don't use a link. A scanner that clicks buttons could, so add a passphrase for anything important.
- Revealing a link uses it up, so don't ask Claude to check a link you meant to pass on.
- If you want a passphrase on a secret, type it in your own terminal. Claude would otherwise see it.

## Requirements

- Claude Code
- Node 20.19 or later

## Source and install steps

The tool's code, its releases and the install steps are in the top-level README of this repository.

## License

MIT, in the LICENSE file next to this README.
