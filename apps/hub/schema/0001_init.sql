-- TREYAM Hub: initial data model (draft for review, Postgres 16+).
-- Every table that belongs to a project carries project_id so access checks are one join away.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE accounts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email           text NOT NULL UNIQUE,
  display_name    text NOT NULL,
  -- Where memory and library files live by default: 'hub' or 'google_drive'.
  storage_backend text NOT NULL DEFAULT 'hub' CHECK (storage_backend IN ('hub', 'google_drive')),
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE devices (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id       uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name           text NOT NULL,
  os             text NOT NULL CHECK (os IN ('macos', 'windows', 'linux', 'android', 'ios')),
  -- Ed25519 public key the Node generated at pairing; the Node signs its gateway handshake with it.
  public_key     bytea NOT NULL UNIQUE,
  -- Harnesses the Node reported, e.g. ["claude-code","codex","agy","opencode"].
  harnesses      jsonb NOT NULL DEFAULT '[]'::jsonb,
  last_seen_at   timestamptz,
  revoked_at     timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX devices_owner_idx ON devices (owner_id);

CREATE TABLE projects (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id          uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name              text NOT NULL,
  instructions      text NOT NULL DEFAULT '',
  storage_backend   text CHECK (storage_backend IN ('hub', 'google_drive')), -- NULL = account default
  drive_folder_id   text,
  default_device_id uuid REFERENCES devices(id) ON DELETE SET NULL,
  default_harness   text,
  default_model     text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  archived_at       timestamptz
);
CREATE INDEX projects_owner_idx ON projects (owner_id);
CREATE INDEX projects_default_device_idx ON projects (default_device_id);

-- A device is usable by a project if it has an account binding, or a project binding for that project.
CREATE TABLE device_bindings (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id        uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  scope            text NOT NULL CHECK (scope IN ('account', 'project')),
  project_id       uuid REFERENCES projects(id) ON DELETE CASCADE,
  permission       text NOT NULL CHECK (permission IN ('read', 'write', 'run', 'full')),
  allowed_folders  text[] NOT NULL DEFAULT '{}',
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK ((scope = 'account' AND project_id IS NULL) OR (scope = 'project' AND project_id IS NOT NULL))
);
CREATE UNIQUE INDEX device_bindings_account_uq ON device_bindings (device_id) WHERE scope = 'account';
CREATE UNIQUE INDEX device_bindings_project_uq ON device_bindings (device_id, project_id) WHERE scope = 'project';
CREATE INDEX device_bindings_project_idx ON device_bindings (project_id);

CREATE TABLE project_repos (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  owner_name     text NOT NULL,
  repo_name      text NOT NULL,
  default_branch text NOT NULL DEFAULT 'main',
  UNIQUE (project_id, owner_name, repo_name)
);

CREATE TABLE threads (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('coordinator', 'task')),
  title       text NOT NULL,
  state       text NOT NULL DEFAULT 'working'
              CHECK (state IN ('working', 'blocked', 'review_ready', 'done', 'failed', 'stopped')),
  device_id   uuid REFERENCES devices(id) ON DELETE SET NULL,
  harness     text,
  model       text,
  effort      text,
  branch      text,
  -- The Node's own thread id for this thread (TREYAM orchestration id).
  node_thread_id text,
  resolved_at timestamptz,
  remind_at   timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX threads_one_coordinator_uq ON threads (project_id) WHERE kind = 'coordinator';
CREATE INDEX threads_project_updated_idx ON threads (project_id, updated_at DESC);
CREATE INDEX threads_device_idx ON threads (device_id);

CREATE TABLE messages (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id   uuid NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  author_kind text NOT NULL CHECK (author_kind IN ('user', 'agent', 'system')),
  author_id   uuid REFERENCES accounts(id) ON DELETE SET NULL,
  -- 'text', 'checklist', 'decision', 'file', 'relay'
  body_kind   text NOT NULL DEFAULT 'text',
  body        jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messages_thread_created_idx ON messages (thread_id, created_at);

CREATE TABLE reactions (
  message_id uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  actor      text NOT NULL, -- account id or 'agent:<thread id>'
  emoji      text NOT NULL,
  PRIMARY KEY (message_id, actor, emoji)
);

CREATE TABLE memory_docs (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  path       text NOT NULL CHECK (path LIKE '/%'),
  content    text NOT NULL,
  version    bigint NOT NULL DEFAULT 1, -- optimistic concurrency: writers send the version they read
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, path)
);

CREATE TABLE library_files (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  path         text NOT NULL,
  size_bytes   bigint NOT NULL CHECK (size_bytes >= 0),
  sha256       bytea NOT NULL,
  backend      text NOT NULL CHECK (backend IN ('hub', 'google_drive')),
  backend_ref  text NOT NULL, -- object key or Drive file id
  source_thread_id uuid REFERENCES threads(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, path)
);
CREATE INDEX library_files_thread_idx ON library_files (source_thread_id);

CREATE TABLE connectors (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  project_id  uuid REFERENCES projects(id) ON DELETE CASCADE, -- NULL = all projects
  name        text NOT NULL,
  mcp_url     text NOT NULL,
  -- Encrypted with the Hub's KMS key; never returned to clients.
  auth_secret bytea,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX connectors_account_idx ON connectors (account_id);
CREATE INDEX connectors_project_idx ON connectors (project_id);

CREATE TABLE triggers (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  thread_id   uuid REFERENCES threads(id) ON DELETE CASCADE, -- NULL = wake the coordinator
  cron        text,          -- recurring
  run_at      timestamptz,   -- one-off
  prompt      text NOT NULL,
  enabled     boolean NOT NULL DEFAULT true,
  CHECK (cron IS NOT NULL OR run_at IS NOT NULL)
);
CREATE INDEX triggers_project_idx ON triggers (project_id);
CREATE INDEX triggers_thread_idx ON triggers (thread_id);
CREATE INDEX triggers_due_idx ON triggers (run_at) WHERE enabled AND run_at IS NOT NULL;
