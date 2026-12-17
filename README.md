# TREYAM Assistant

An open-source personal AI assistant that works like a project workspace: one project chat, a
coordinator that splits work into threads, shared project memory and files, several repositories
per project, and any coding agent (Claude Code, Codex, Antigravity, Gemini CLI, OpenCode or any
ACP agent) running on any of your own devices.

> **Unofficial fork.** TREYAM Assistant is based on the MIT-licensed
> [T3 Code](https://github.com/pingdotgg/t3code) source code. It is not affiliated with, endorsed by,
> or maintained by T3 Tools, Inc. See [NOTICE.md](./NOTICE.md).

## Status

Early development. Phase 1 brings Claude Projects-style features to an open, self-hostable stack.
See the [phase 1 spec](./docs/treyam/phase-1-spec.md).

## How it fits together

| Layer       | What it is                                                                                                      | Where it lives                            |
| ----------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| **Hub**     | Accounts, projects, project chat, coordinator, threads, memory, library, device registry, connectors, scheduler | `apps/hub` (new)                          |
| **Node**    | Runs on each device you connect (Mac, Windows, Linux, server, VPS) and drives the agent harnesses there         | `apps/server` (from the T3 Code fork)     |
| **Clients** | Web, desktop (Electron) and mobile (Expo) apps                                                                  | `apps/web`, `apps/desktop`, `apps/mobile` |

Devices can be bound to your whole account (every project may use them) or to specific projects
only. Project memory and files can be stored in the Hub or in your own Google Drive.

## Agents and accounts

TREYAM runs each vendor's official agent, unmodified, on your own device. You sign in through the
vendor's own sign-in flow, or bring your own API key. TREYAM never collects or stores your Claude,
OpenAI or Google credentials, and never pays for or resells model usage on your behalf.

## Development

The Node and clients are inherited from T3 Code; see
[docs/operations](./docs/operations) for the development runbook and the upstream README in
[docs/upstream-t3code-README.md](./docs/upstream-t3code-README.md).

## License

MIT. See [LICENSE](./LICENSE) and [NOTICE.md](./NOTICE.md).
