# TREYAM Assistant

An open-source personal AI assistant that works like a project workspace: one project chat, a
coordinator that splits work into threads, shared project memory and files, several repositories
per project, and any coding agent (Claude Code, Codex, Antigravity, Gemini CLI, OpenCode or any
ACP agent) running on any of your own devices.

## Status

Early development. Phase 1 brings project workspaces to an open, self-hostable stack. See the
[phase 1 spec](./docs/treyam/phase-1-spec.md).

## How it fits together

| Layer       | What it is                                                                                                      | Where it lives                            |
| ----------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| **Hub**     | Accounts, projects, project chat, coordinator, threads, memory, library, device registry, connectors, scheduler | `apps/hub`                                |
| **Node**    | Runs on each device you connect (Mac, Windows, Linux, server, VPS) and drives the agent harnesses there         | `apps/server`                             |
| **Clients** | Web, desktop (Electron) and mobile (Expo) apps                                                                  | `apps/web`, `apps/desktop`, `apps/mobile` |

Devices can be bound to your whole account (every project may use them) or to specific projects
only. Project memory and files can be stored in the Hub or in your own Google Drive.

## Agents and accounts

TREYAM runs each vendor's official agent, unmodified, on your own device. You sign in through the
vendor's own sign-in flow, or bring your own API key. TREYAM never collects or stores your Claude,
OpenAI or Google credentials, and never pays for or resells model usage on your behalf.

## Development

See the [development runbook](./docs/operations/00_development.md) and the
[docs index](./docs/README.md).

## License

MIT. See [LICENSE](./LICENSE) and [NOTICE.md](./NOTICE.md).
