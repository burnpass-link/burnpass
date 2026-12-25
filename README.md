# BurnPass tools

You need to give an AI agent a key, or get one from a teammate, but you don't want it pasted into a chat. BurnPass moves it through a one-time link and a file.

To see the commands:

```bash
npx burnpass
```

Open source tools for [burnpass.link](https://burnpass.link), the site for sharing a password through a link that works once.

Everything here encrypts on your own machine. The BurnPass server only ever stores ciphertext, and the keys travel after the `#` in a link, which browsers never send to a server.

## Packages

| Package                                | What it is for                                                                   |
| -------------------------------------- | -------------------------------------------------------------------------------- |
| [`burnpass`](packages/cli)             | The command line tool, `npx burnpass share < password.txt`, and a local MCP server, `npx burnpass mcp`. |
| [`@burnpass/crypto`](packages/crypto)  | The encryption and link formats the site uses, for anyone building on the API.   |

## Claude plugin

[`plugins/burnpass`](plugins/burnpass) is a Claude plugin with a skill that teaches Claude to share and request secrets with the CLI, without the secret appearing in the conversation:

```bash
claude plugin marketplace add burnpass-link/burnpass
claude plugin install burnpass@burnpass
```

For other AI tools, the CLI also runs as a local MCP server. See [Using it with AI agents](packages/cli#as-an-mcp-server). Its tools are listed [on Glama](https://glama.ai/mcp/servers/burnpass-link/burnpass).

## Working on this repo

You need Node 22 or newer to build. The published packages run on Node 20.19 and later.

```bash
npm install
npm run check
npm test
npm run build
```

## Releasing

To release a package, bump `version` in its `package.json` in a pull request. Once it's merged into `main`, the Publish workflow puts every package whose version isn't on npm yet onto npm, `@burnpass/crypto` before `burnpass`. It publishes with npm trusted publishing, so no npm token is kept in the repo and each release carries provenance.

Releasing `burnpass` also publishes `packages/cli/server.json` to the MCP Registry as `io.github.burnpass-link/burnpass`. Bump `version` in `server.json` (both places) together with `package.json`; a test fails if they differ.

The plugin always has the same version as the CLI it runs. When you release `burnpass`, set the same version in `plugins/burnpass/.claude-plugin/plugin.json` and in the `burnpass@x.y.z` pin in `plugins/burnpass/skills/burnpass/SKILL.md`; a test fails if they differ.

## Reporting a security problem

Please email security@burnpass.link instead of opening a public issue. See [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
