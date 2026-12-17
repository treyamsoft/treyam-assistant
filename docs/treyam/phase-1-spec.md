# Phase 1 spec: Claude Projects parity

The editable version of this spec lives in a shared doc:
https://claude.ai/artifact/YFXGExF2TY2tBcEPa8wp7y. This file is the in-repo copy of its decisions.

## Decision

TREYAM is a fork of T3 Code (decided 17 Dec 2026). The forked T3 server becomes the **Node** that
runs on each user device and drives the agent harnesses. New code goes into the **Hub**
(`apps/hub`), which owns accounts, projects, the coordinator, threads, memory, library, device
bindings, connectors and the scheduler.

## Claude Projects features to match

| Area         | Feature                                                              | Phase 1     |
| ------------ | -------------------------------------------------------------------- | ----------- |
| Conversation | One project chat per project, talking to a coordinator               | Yes         |
| Conversation | Coordinator routes asks to new or existing threads and reports back  | Yes         |
| Conversation | One thread per task, each its own agent session on its own branch    | Yes         |
| Conversation | Thread states: working, blocked, review ready, done, failed, stopped | Yes         |
| Conversation | Progress checklist, reactions, decision cards                        | Yes         |
| Conversation | Threads message each other and the coordinator                       | Yes         |
| Context      | Project instructions                                                 | Yes         |
| Context      | Shared memory: `MEMORY.md` index plus one note per subject           | Yes         |
| Context      | Library of uploads and thread outputs                                | Yes         |
| Code         | Several repos per project; branches, tests, draft PRs, PR watching   | Yes         |
| Tools        | MCP connectors per project                                           | Yes         |
| Devices      | Use the user's own machines                                          | Yes (Nodes) |
| Automation   | Scheduled tasks and self-reminders                                   | Yes         |
| Settings     | Model and effort per coordinator and thread; usage per project       | Yes         |
| Access       | Steer from phone; work continues when the laptop is closed           | Yes         |

## What TREYAM adds

1. **Device binding at two scopes.** Account-bound devices serve every project; project-bound
   devices serve only their projects. Each binding has a permission level (read, write, run, full)
   and allowed folders. The Node enforces bindings itself.
2. **Any harness per thread.** Claude Code, Codex, Antigravity (`agy`), Gemini CLI, OpenCode or any
   ACP agent, chosen per thread, through T3 Code's existing provider adapters.
3. **Several repositories per project**, checked out into one multi-repo worktree on the device.
4. **Bring-your-own storage.** Memory and library in the Hub (default) or the user's Google Drive.

## Milestones

1. **M0 Foundation.** Import T3 Code, attribution, rebrand checklist, Hub data model draft. (This PR.)
2. **M1 Hub core.** Accounts and sign-in (GitHub, Google), projects, threads, messages; web screens
   for project list, project chat and thread view.
3. **M2 Device pairing.** Node pairs by one-time code, dials out over an encrypted WebSocket,
   reports OS and harnesses; devices page with account or project bindings.
4. **M3 Threads on devices.** Pick device, harness, model and repo per thread; relay the Node's
   thread stream; states, checklist, reactions, decision cards.
5. **M4 Coordinator** in the project chat, with tools to start and message threads, use memory and
   post decision cards.
6. **M5 Memory, library and instructions**, injected into every new thread.
7. **M6 Repos and PRs** via a GitHub App.
8. **M7 Google Drive storage.**
9. **M8 Scheduler and connectors.**
10. **M9 Release:** desktop and mobile builds, one-command self-host, public repo (after the
    rebrand checklist is complete).

## Legal rules

- Run every vendor agent unmodified, on the user's own device, signed in by the user through the
  vendor's own flow or the user's own API key. Never collect or store Claude.ai credentials or
  session tokens, and never pay for or resell model usage
  ([Anthropic legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)).
- The coordinator is an agent too: it runs on a user's Node or the user's own API key.
- Follow the T3 Code trademark policy: own name and icons, clearly unofficial, plain-text
  attribution only.

## Open questions

- Final product name and the licence for new code (MIT to match upstream, or Apache 2.0).
- Who hosts the public Hub, and whether there is a paid tier.
- Confirm with Anthropic that driving Claude Code through the Agent SDK with the user's own
  subscription is allowed for this product; API-key mode is safe either way.
