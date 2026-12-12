# Installing and working on Eddy

Talk to the user in their language. The user mainly uses the Claude app (Claude Desktop). The goal of an install is that the app's Code tab shows the Codex models and the Eddy menu. "Connect Claude" or "connect Claude Code" means connecting the Claude app; `install` does all of it.

Do not connect the terminal (`connect cli`) unless the user explicitly asks to use Eddy from the terminal too. That connection sends every terminal Claude Code on the machine (agent runners included) through Eddy, so they all lose their connection whenever Eddy is stopped. Tell the user this first.

## Install

1. Check the requirements: Node.js 24 or newer, Git, Codex CLI. If one is missing, tell the user how to install it (Codex: `npm install -g @openai/codex`). If the shell's default `node` is older than 24 (common on macOS with nvm or Homebrew), switch with `nvm use 24` or run every later command with the full path of Node 24. Eddy records the Node and Codex it was installed with and uses them for autostart and from the app.
2. Clone the repository into a folder it can stay in (`git clone https://github.com/damagethundercat/eddy.git`). Moving the folder later needs a new install.
3. In the repository run `node bin/eddy.js install`. It is safe to run again and skips what is done. In order it: creates the certificates, opens the ChatGPT sign-in, starts Eddy and registers it to start at login, registers the Eddy menu for the Claude app, trusts the certificate and connects Claude Desktop, and adds the Sol sub-agent.
   - The user finishes the ChatGPT sign-in in the browser. Tell them a window is opening and wait. If your shell times out, run `install` again after they have signed in.
   - The user allows the certificate in an OS dialog (macOS may ask for their password). If it is declined or fails, `install` stops and prints why and the exact command to run again. If the dialog cannot appear from your session (agents, remote shells), give the user that command to run in Terminal or PowerShell themselves.
   - If Claude Desktop has no active third-party profile, Eddy creates one for itself. An existing profile only gets its proxy value changed and is restored on disconnect.
4. When it finishes, tell the user to quit the Claude app completely and open it again (macOS: menu bar Claude → Quit Claude, Windows: tray icon → Quit), start a new session in the Code tab, and check that the model picker offers Codex models and the prompt shows Auto and ⚙. To check yourself, `node bin/eddy.js doctor` should show `router: normal`, `autostart: true`, `desktopCaTrusted: true` and `connected.desktop: true`.

There is no need to run the steps one by one. The single commands (`setup`, `login`, `start`, `autostart`, `connect desktop|mod|cli`) are for troubleshooting.

## Cautions

- The Eddy menu (Auto, /eddy, usage) acts only in sessions the Claude app draws. Terminal and agent-runner Claude Code that read the same settings are left alone.
- Claude Desktop sends nothing to Claude while its connected Eddy is stopped. That is why `install` registers the login autostart. `stop` disconnects the app until the next login or `start`.
- Never print sign-in files or tokens.
- Never bypass certificate trust or change OS security settings without the user's approval.

## Troubleshooting and updates

- The server certificate lasts a year; Eddy issues a new one with the same CA a month before it ends. No new approval is needed.
- `node bin/eddy.js doctor` shows the Node and Codex paths, certificates, sign-in, router, autostart and connections.
- `node bin/eddy.js logs 30` shows routing failures. `CHATGPT ... -> 200` is a request Codex accepted; requests sent to Claude instead are marked.
- If the app cannot connect, check `status` first and `start` Eddy if it is stopped.
- `node bin/eddy.js update` fast-forwards when the working tree is clean and restarts a running Eddy. Reopen the Claude app afterwards.
- `node bin/eddy.js uninstall` undoes the Desktop, menu and terminal connections, the autostart, the certificate trust and the unedited Sol agent. It keeps the state folder (`~/.eddy` by default) with the sign-in and certificates.

## Structure and checks

- `bin/eddy.js` is the command line. `src/switch.js` handles the connections (desktop, mod, cli) and certificate trust; `src/autostart.js` the login autostart (macOS LaunchAgent, Windows scheduled task).
- `src/router.js` and `src/routing.js` decide where a request goes; `src/providers/chatgpt` converts between the Messages and Responses formats. `src/quota.js` collects usage limits.
- `src/bootstrap.js` adds the model choices. `mod/hooks` draws Auto, the status and the usage panel.
- `src/catalog.js` loads `models.json` from Eddy's state folder. The router refreshes it from Codex at startup and every six hours.
- In `config.json`, `chatgpt.models` overrides the automatic model table as written. Optional `chatgpt.effortCap` caps an automatic model family (for example, `{"astra":"high"}`) and defaults to `{}`, allowing supported levels from `low` through `max`.
- Run `npm test` and `npm run test:mod` (needs the `claude` CLI). If PowerShell blocks npm scripts, use `npm.cmd`.
- Integration tests use other ports and a separate `EDDY_HOME` and `CLAUDE_CONFIG_DIR`.
- Never ship certificates, logs, OAuth files or real user settings.
