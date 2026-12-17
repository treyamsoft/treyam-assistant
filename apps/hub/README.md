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
| M7        | Bring-your-own storage: Google Drive or an S3-compatible bucket                      |
| M8        | Scheduler and MCP connectors                                                         |

The data model lives in [`schema/`](./schema/), applied in file order. It is a draft for review
before M1 code is written.

## Storage

Memory and library files go through [`@treyam/artifact-storage`](../../packages/artifact-storage),
one `ArtifactStore` per project, chosen by the project's `storage_backend` (or the account's):

- `hub`: a directory on the Hub host. The default; nothing to set up.
- `google_drive`: `My Drive/TREYAM/<project>` in the user's Drive. The grant uses the
  `drive.file` scope, so TREYAM sees only the files it created. Deleting a file moves it to Drive's
  trash. The Hub operator needs a Google OAuth client (web application) whose redirect URI points
  at the Hub; the refresh token is stored encrypted in `storage_connections`.
- `s3`: any S3-compatible bucket the user brings (AWS S3, Cloudflare R2, Backblaze B2, MinIO,
  Wasabi), addressed path-style.

Each `library_files` row keeps the backend and connection it was written to, so changing a
project's backend only affects new files.

## Devices

A Node pairs with an account through a one-time code from the Hub (ten minutes, one use, only its
hash stored) and the Ed25519 public key it generated; afterwards it signs each gateway handshake
with that key ([`pairing.ts`](./src/pairing.ts)). A device serves nothing until it is bound:

- An **account** binding serves every project of the device's owner.
- A **project** binding serves that project, and wins over the account binding there, so one
  project can get a narrower (or wider) permission or folder list.
- Permission levels nest: read < write < run < full. An empty folder list allows any folder.

The rules live in [`hubBindings.ts`](../../packages/shared/src/hubBindings.ts) so the Node can apply the same ones, and
[`DeviceRegistry.ts`](./src/DeviceRegistry.ts) holds pairing, binding and revoking. The HTTP API
for them is `HubApi` in [`@treyam/contracts/hub`](../../packages/contracts/src/hub.ts). Another
account's device or project answers 404, the same as a missing one, so ids do not leak.

## Running

`pnpm --filter @treyam/hub start` applies the migrations in [`schema/`](./schema) and serves the API.
It reads `TREYAM_HUB_DATABASE_URL`, `TREYAM_HUB_CLERK_SECRET_KEY` (the same Clerk instance as
TREYAM Connect), and optionally `TREYAM_HUB_CLERK_AUDIENCE`, `TREYAM_HUB_HOST` (default
`127.0.0.1`) and `TREYAM_HUB_PORT` (default `8790`). An account is created the first time its Clerk
user signs in.

On the machine to pair, `treyam hub pair <code> --url <hub>` sends the code with the public half of
the Node's existing environment key; `treyam hub status` and `treyam hub forget` show and drop the
pairing.

A paired Node keeps a WebSocket open to `/v1/gateway`: it signs the Hub's challenge with its device
key, then receives its bindings, again whenever they change, and `revoked` when the device is
revoked. The Node checks Hub work against those bindings itself (`HubGateway.allows` in
`apps/server`). `POST /v1/projects/:projectId/threads` sends a thread down that connection. The machine starts it
only in a folder its binding allows and that is a TREYAM project there, with the project's default
model; the binding's level sets the agent mode (read: plan only, write: ask before changes, run:
edits auto-accepted, full: full access). Change notices and live connections are in-process, so a Hub run as several processes needs a shared
channel such as Postgres `LISTEN/NOTIFY` first.

## Security rules

- Nodes dial out to the Hub; the Hub never needs inbound access to a user's machine.
- A Node enforces its own bindings: it refuses any thread for a project it is not bound to, and
  any action above the binding's permission level, even if the Hub asks.
- The Hub never stores vendor agent credentials (Claude, OpenAI, Google). Users sign in on the
  Node through each vendor's own flow, or store their own API key on the Node.
