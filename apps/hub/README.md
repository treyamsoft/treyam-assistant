# TREYAM Hub

The Hub is the hosted (or self-hosted) control plane. It does not run agents. It decides what
should run and where, and relays the work to the Nodes on the user's devices.

Responsibilities, by milestone (see [phase 1 spec](../../docs/treyam/phase-1-spec.md)):

| Milestone | Hub part                                                                             |
| --------- | ------------------------------------------------------------------------------------ |
| M1        | Accounts and sign-in, projects, threads, messages (Postgres)                         |
| M2        | Device pairing, account or project bindings, permission levels, Node gateway         |
| M3        | Thread routing to a device and harness; relay of the Node's thread stream to clients |
| M4        | Coordinator in the project chat                                                      |
| M5        | Instructions, memory (`MEMORY.md` + notes), library                                  |
| M6        | Multiple GitHub repos per project, PR watching                                       |
| M7        | Google Drive as storage backend                                                      |
| M8        | Scheduler and MCP connectors                                                         |

The data model lives in [`schema/0001_init.sql`](./schema/0001_init.sql). It is a draft for review
before M1 code is written.

## Security rules

- Nodes dial out to the Hub; the Hub never needs inbound access to a user's machine.
- A Node enforces its own bindings: it refuses any thread for a project it is not bound to, and
  any action above the binding's permission level, even if the Hub asks.
- The Hub never stores vendor agent credentials (Claude, OpenAI, Google). Users sign in on the
  Node through each vendor's own flow, or store their own API key on the Node.
