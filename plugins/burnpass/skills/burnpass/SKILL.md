---
name: burnpass
description: Share a password, API key or other secret through a burnpass.link link that opens once, or ask someone for one, with the burnpass CLI. The secret goes from a file or environment variable to the link, and from a revealed link to a file or the clipboard, so it never appears in the conversation. Use when the user wants to send, share, hand over, request or receive a password, token, API key, .env value or other credential, or pastes a burnpass.link link.
---

# Share secrets with BurnPass

BurnPass encrypts a secret on this computer and stores only ciphertext on burnpass.link. The key travels after the `#` in the link. Each link opens once, then the secret is gone.

Your job is to move secrets between files, environment variables, links and the user's clipboard **without reading them yourself**. The CLI does the reading and writing, so the secret stays out of the conversation and its transcript.

## Running the CLI

Run the CLI as `npx --yes burnpass@0.3.0`. In the commands below, `burnpass` stands for that. It needs Node 20.19 or later. Run `burnpass help` if you need the full usage.

`share` and `request` print one link on stdout. Notices and errors go to stderr. A failed command exits with 1 and says what to do.

## Rules

- Never read, print, echo or `cat` a secret, or a file or variable that holds one. Point the CLI at the file with `--file` or `--env` instead.
- Never pass `--print` unless the user asked to see the secret in the conversation. Revealing copies to the clipboard by default, which keeps it out of the chat.
- Never reveal a share link the user means to send to someone else. Revealing uses it up.
- Always quote links in shell commands. Without quotes the shell drops everything after `#`, and the link can't be decrypted.
- To check a revealed secret landed in a file, check for the key, not the value: `grep -c '^DB_PASSWORD=' .env`.
- If the user pastes a secret into the chat, tell them it's now in the transcript. Suggest they put it in a file or environment variable themselves and point you at that, and consider rotating it.

## Share a secret

Pick the source the secret already lives in:

```bash
burnpass share --file .env --key DB_PASSWORD
burnpass share --env DEPLOY_TOKEN
burnpass share --file ./credentials.txt
```

Add `--expires 1h`, `1d`, `3d` or `7d`. The default is `1d`. Use a shorter expiry when the user expects the other person to open it soon.

Give the user the link and remind them:

- It opens once. Chat apps that preview links can use it up, so sending it in a message without a preview, or by email, is safer.
- They can destroy it before it's opened with `burnpass destroy "<link or secret id>"`. That only works on the computer that shared it.

### Passphrases

A passphrase is a second thing the other person must know, sent separately. `--passphrase` asks for it in a terminal, which you don't have. Either:

- tell the user to run `burnpass share --passphrase ...` in their own terminal, or
- if they already set the passphrase in an environment variable before starting this session, use `--passphrase-env NAME`.

Don't make up a passphrase yourself: you would have seen it.

## Reveal a share link

When the user gives you a burnpass.link `/s/` link and wants the secret:

```bash
burnpass reveal "https://burnpass.link/s/abc123#key"
burnpass reveal "https://burnpass.link/s/abc123#key" --save-to .env --as DB_PASSWORD
burnpass reveal "https://burnpass.link/s/abc123#key" --save-to ./secret.txt
```

- With no `--save-to`, it copies the secret to the clipboard and clears it after 45 seconds. Tell the user to paste it now.
- `--save-to PATH --as NAME` writes `NAME=value` into a `.env` file. It creates the file if needed, keeps the other lines, and replaces `NAME` if it's already there. Ask before replacing a key the user may still need.
- `--save-to PATH` alone writes a new file and refuses to overwrite one.
- Where there's no clipboard, such as over SSH, it stops before revealing and asks for `--save-to` or `--print`. Use `--save-to`.
- If the secret has a passphrase, the CLI needs `--passphrase-env NAME`. Ask the user to set it before starting the session, or to run the reveal in their own terminal. Wrong passphrases count down to the secret being destroyed.

If the user pasted the link with extra text stuck on the end, strip it before revealing. Never guess or repair the part after the `#`. A link that is cut short is refused and the secret stays, but not every secret can be checked this way, so a full-length link with a wrong key can still delete it.

## Ask someone for a secret

When the user needs a secret from someone else:

```bash
burnpass request "Stripe API key for staging" --name "Sam from Northwind"
```

The label says what's being asked for and `--name` says who's asking. Both are encrypted. It prints a request link for the user to send to the other person, who replies in their browser.

Once they've replied, save the reply straight into a file:

```bash
burnpass reveal <request id> --save-to .env --as STRIPE_API_KEY
```

The request id is the part of the request link after `/r/` and before `#`. The reply link and manage token are kept on this computer, so `reveal` with the request id works here only. If nobody has replied yet it says so; try again later.

To withdraw a request nobody has answered: `burnpass cancel <request id>`.

## When something fails

- "That secret is gone": it was opened or destroyed, or it has expired. The user should ask the sender for a new link, and if they never opened this one, ask the sender to change the password too.
- "This link looks changed or incomplete": the secret is still safe. The user should ask the sender for the full link.
- "so it's saved in FILE instead": the secret was opened but could not be saved or copied where asked, so the CLI kept it in a private file in the BurnPass config folder. Tell the user where the file is. Never read the file yourself, because the secret must not enter the conversation.
- "There's no reply yet": the other person hasn't answered the request.
- "This link couldn't open the secret, and the secret is now deleted": the user should ask the sender for a new link.
- A file "already exists": pick a new path, or use `--as NAME` to add to a `.env` file.
