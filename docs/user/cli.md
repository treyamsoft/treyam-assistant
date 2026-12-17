# CLI reference (`treyam`)

The `treyam` command runs and manages TREYAM servers, background services, remote access, threads, workflows, and diagnostics. Run `treyam --help` or `treyam <command> --help` for full flags.

See [Install TREYAM](./install.md#command-line) for installation (`curl -fsSL https://treyam.in/install.sh | sh`, `irm https://treyam.in/install.ps1 | iex`, or `npx treyam@latest`).

## Running and connecting

| Command                          | Description                                                                                                                          |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `treyam [path]` / `treyam start` | Start a foreground server and open the web app (optionally in a project directory).                                                  |
| `treyam serve`                   | Start the server without opening a browser (`--lan`, `--tailscale-serve`, `--host`, `--port`, `--base-dir`).                         |
| `treyam app [path]`              | Open a directory as a project/thread in the running desktop app.                                                                     |
| `treyam up`                      | Interactive setup for remote access (TREYAM Connect and/or LAN) plus background service (`--connect`, `--lan`, `--no-lan`, `--yes`). |
| `treyam connect`                 | Manage TREYAM Connect (`treyam connect`, `--for <email>`, `request`, `status`, `login`, `logout`, `link`, `unlink`).                 |
| `treyam status`                  | Show how other devices can reach this host (`--json`).                                                                               |
| `treyam pair`                    | Generate a one-time pairing URL / QR code (`--tailscale`, `--scope <scope>`).                                                        |

## Background service and updates

| Command                   | Description                                                                                                                                         |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `treyam service`          | Manage the background service (`install`, `status`, `restart`, `uninstall`, `protect [--undo]`). See [Background service](./background-service.md). |
| `treyam update [version]` | Update `treyam` and the service (`--channel nightly`, `--allow-downgrade`, `--yes`).                                                                |
| `treyam install`          | Install this version as the `treyam` command. To install the background service, run `treyam service install`.                                      |
| `treyam uninstall`        | Remove the launcher, background service, and downloaded versions (keeps `~/.treyam/userdata` and `service.env`).                                    |

## Threads, projects, and workflows

| Command           | Description                                                                                                                                                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `treyam thread`   | Script threads on the host (`start`, `send`, `show`, `configure`, `list`; supports `--wait`, `--json`, `--worktree`, `--provider`, `--model`, `--option`). See [Host scripts](./outside-agents.md#host-scripts-treyam-thread). |
| `treyam project`  | Manage projects on the host (e.g. `treyam project add <path> --track <folder>`).                                                                                                                                               |
| `treyam workflow` | Start and steer durable workflows (`start`, `list`, `show`, `resume`, `cancel`, `questions`, `signal`, `withdraw`, `hooks`, `store`). See [Workflows](./workflows.md).                                                         |

## Environments, auth, themes, and policy

| Command              | Description                                                                                                                                                                               |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `treyam environment` | Name this environment on every device (`treyam environment name "Big Box"`, `--reset`), or link peer environments (`link <addr> --pairing-code <code> --access <mode>`, `--from <file>`). |
| `treyam auth`        | Manage pairing codes, sessions, and TREYAM Connect device approvals (`pairing create`, `session list/revoke/issue`, `connect-device list/approve/revoke`).                                |
| `treyam theme`       | Manage server-published themes (`set <id>`, `clear`, `show`). See [Appearance](./appearance.md#environment-themes).                                                                       |
| `treyam policy`      | Validate, inspect, and generate MDM/GPO templates for [managed policies](./managed-policy.md) (`check`, `show`, `settings`, `templates`).                                                 |

## Diagnostics and maintenance

| Command                | Description                                                                                                |
| ---------------------- | ---------------------------------------------------------------------------------------------------------- |
| `treyam doctor`        | Inspect database size and reclaim disk space (`--dry-run`, `--fix`); names a settings file it cannot read. |
| `treyam browser setup` | One-time Linux host setup (AppArmor sandbox profile, libraries, fonts) for the headless preview browser.   |
| `treyam browser open`  | Open a URL in the thread's built-in browser or the default browser; Linux terminals use it as `BROWSER`.   |
| `treyam trace summary` | Summarize local server trace latency and errors (`--since 30m`, `--limit 50`).                             |
| `treyam triage`        | Launch Claude Code, Codex, or Antigravity in your terminal with the TREYAM triage playbook.                |
| `treyam feedback`      | Send or inspect agent feedback reports (`list [--json]`, `--kind`, `--subject`, `--expected`, `--actual`). |
