# Eddy

**English** | [한국어](README.ko.md)

Use Codex models from your ChatGPT subscription inside the Claude app (Claude Desktop), in the same conversation as Claude. Eddy follows the Codex model list automatically and adds the latest Sol, Astra, Terra and Luna models to the Code tab picker. Switch between Claude and GPT in the same conversation, and see automatic reasoning effort (Auto) and your Claude and Codex usage limits under the prompt.

Windows and macOS.

## Requirements

- The Claude app (Claude Desktop)
- A ChatGPT subscription with Codex (Plus or higher)
- Node.js 24 or newer, and Git
- Codex CLI: `npm install -g @openai/codex`

## Install with an agent

Paste this into Claude or Codex:

> Install Eddy from https://github.com/damagethundercat/eddy on my computer. Clone the repository, follow AGENTS.md, and tell me when a login window or a confirmation dialog appears.

## Install yourself

In a terminal (PowerShell on Windows, Terminal on macOS):

```sh
git clone https://github.com/damagethundercat/eddy.git
cd eddy
node bin/eddy.js install
```

You only need to do two things during the install:

1. Sign in to ChatGPT in the browser window that opens.
2. Allow the system dialog that asks to trust the Eddy certificate (macOS may ask for your password).

When it finishes, quit the Claude app completely and open it again. Start a new session in the Code tab and pick a Codex model from the model picker. You can switch back to a Claude model and continue the same conversation.

If your default `node` is older than 24 (common with nvm or Homebrew on macOS), run the commands with Node 24, for example after `nvm use 24`.

## Using it

- **Auto** under the prompt picks the reasoning effort for each request while you use a Claude model. Click it to turn it on or off.
- **⚙** or `/eddy` opens the settings. The top right shows the 5-hour and weekly usage of Claude and Codex. The Claude numbers appear after your first Claude request through Eddy.
- Eddy starts when you log in to your computer. The Claude app cannot connect while Eddy is stopped, so if something is wrong, check `node bin/eddy.js status` and start it with `node bin/eddy.js start`.
- Update: `node bin/eddy.js update`
- Uninstall: `node bin/eddy.js uninstall`, then reopen the Claude app.
- Eddy only acts in Claude app sessions. To route the terminal's Claude Code through Eddy as well, run `node bin/eddy.js connect cli` (this affects every terminal Claude Code on the machine, including agent runners).
- New Codex versions of Sol, Astra, Terra and Luna appear on their own: Eddy reads Codex's model list at startup and every six hours (reopen the Claude app to see them). In `config.json` in the state folder (`~/.eddy` by default), `chatgpt.effortCap` caps a family's effort (for example `{"astra":"high"}`) and `chatgpt.models` replaces the automatic list.

## How it works

Eddy is a local proxy for the Claude app. It trusts a certificate created on your machine to read the app's requests to Anthropic, sends the ones for GPT models to Codex with your ChatGPT login, and passes everything else to Anthropic unchanged. The certificate and your login stay in `~/.eddy`; `uninstall` removes the trust and the connection.

Details for agents and troubleshooting are in [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE)
