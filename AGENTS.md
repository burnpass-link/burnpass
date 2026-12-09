# BurnPass tools

Open source tools for burnpass.link: the `burnpass` CLI and local MCP server, the `@burnpass/crypto` package, and the Claude plugin. Everything encrypts on the user's machine; the BurnPass server only ever stores ciphertext.

## Project Layout

- `packages/crypto/`: the `@burnpass/crypto` package. Encryption, key derivation and the share link, request link and reply link formats. No Node or browser APIs beyond Web Crypto.
- `packages/cli/src/`: the `burnpass` CLI. `commands.ts` parses arguments and prints; `secrets.ts` and `secretRequests.ts` do the work and return what happened; `secretInput.ts` and `revealDestination.ts` read and write secrets.
- `packages/cli/src/mcp/`: the local MCP server (`burnpass mcp`) and the folders it is allowed to read and write.
- `packages/cli/server.json`: the MCP Registry entry. Its version must match `package.json`.
- `plugins/burnpass/`: the Claude plugin. Its skill runs a pinned CLI version.
- `packages/*/tests/`: the tests. CLI and MCP tests run against a fake BurnPass server (`packages/cli/tests/fakeBurnPass.ts`).

## Commands

- Install: `npm install` (Node 22 or newer)
- Lint, format and typecheck: `npm run check` (fix with `npm run check:fix`)
- Test: `npm test`
- Build: `npm run build`

Run `npm run check` and `npm test` before every commit.

## Security Rules

- A secret never leaves the machine unencrypted, and never appears in output, logs, errors or test snapshots.
- The MCP server has no tool that reveals a secret into the conversation. Secrets go in from files and replies go out to files.
- The MCP server only reads and writes inside the folders it was started with, after resolving symlinks. It refuses the disk root and the home folder.
- Link keys stay after the `#`. Never put a key, passphrase or secret in a URL path or query.

## Conventions

- Write expressive, direct TypeScript. Favor clear domain names, short cohesive functions, and shallow structure over layers of indirection. Write no comments: if code needs one, rename or extract until it doesn't.
- Keep work and printing apart: functions in `secrets.ts` and `secretRequests.ts` return what happened, and `commands.ts` or the MCP tools decide how to tell the user.
- Avoid piles of flags and long `if`/`else` chains over several optional values. Model each choice as one discriminated union (`{ kind: 'file'; path } | { kind: 'envFile'; path; key }`) and `switch` on `kind`.
- Throw `CommandError` with a message a person can act on. Say what happened and what to do next.
- Keep tests focused on behavior a user sees: run the command or call the MCP tool against the fake server and check the outcome. Test names are plain sentences about what happens, such as `a reply is not saved outside the project folder, and stays waiting`.
- Releasing: bump `version` in the package's `package.json` (and both versions in `server.json` for the CLI) in a pull request. The Publish workflow publishes on merge.

## Naming

A name must say what the thing is or does, in this product's words. If a name needs a comment to explain it, it is the wrong name.

- **Use the domain vocabulary, the same word everywhere** (code, CLI flags, MCP tool names, tests, README copy): secret, share link, link key (the part after `#`), passphrase, passphrase proof, manage token, reveal, destroy, expire; for requests: secret request, request link (sent to the other person), reply link (kept by the requester), label (what was asked for), label key, requester name, reply, cancel; for the MCP server: allowed folders, project folder. One concept, one word. Never mix synonyms such as message/note/item for "secret", or directory/folder.
- **Types are nouns for what they hold**: `SharedSecret`, `SecretRequest`, `FileDestination`, `SecretFileSource`.
- **Functions are verb + object for what they do**: `shareSecret`, `saveReplyToFile`, `revealAndForgetReply`. Functions that only compute are named for what they return: `describeExpiry`, `describeFailure`. Functions that parse and validate input start with `read`: `readExpiry`, `readFileDestination`. A name must not hide a side effect, and must not claim one that doesn't happen.
- **Booleans read as yes/no questions**: `isError`, `doesFileExist`, `shouldPrint`.
- **Constants say their unit or limit**: `CLIPBOARD_CLEAR_DELAY_SECONDS`. Lookup maps read as `X_BY_Y`: `COMMAND_BY_NAME`. Patterns end in `_PATTERN`.
- **Classes and errors are nouns**: `CommandError`, `ApiRequestError`.
- **MCP tool names are snake_case verb + object** in the same vocabulary: `share_secret_from_file`, `cancel_secret_request`.
- **Banned as whole names or vague parts**: data, info, item, value (unless it really is an input's value), stuff, thing, temp, obj, result, handle, process, manager, helper, util, misc, wrapper, magic. No abbreviations beyond id, url, api, iv, env.
- **No AI or marketing words in code or copy**: seamless, robust, leverage, powerful, enhanced, smart, ultimate, effortless, unlock, empower, delightful.

## Before Every Commit and Pull Request

1. Reread every name the diff adds or renames and check each one against the Naming rules above.
2. In the pull request description, list those names with one line each on why it passes, so the check can be seen in review.
3. Check that no comment, flag pile or banned word came in with the change.
