-- TREYAM Hub: bring-your-own storage for memory and library files (M7, draft for review).
-- Backends are implemented in packages/artifact-storage. Postgres 16+.

ALTER TABLE accounts DROP CONSTRAINT accounts_storage_backend_check;
ALTER TABLE accounts ADD CONSTRAINT accounts_storage_backend_check
  CHECK (storage_backend IN ('hub', 's3', 'google_drive'));

ALTER TABLE projects DROP CONSTRAINT projects_storage_backend_check;
ALTER TABLE projects ADD CONSTRAINT projects_storage_backend_check
  CHECK (storage_backend IN ('hub', 's3', 'google_drive'));

-- A user's link to storage they own: a Google Drive grant or an S3-compatible bucket.
-- Disconnecting sets revoked_at (and revokes the Drive grant); rows are kept because
-- library_files still name them, so the files stay listable and can be moved elsewhere.
CREATE TABLE storage_connections (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('s3', 'google_drive')),
  label       text NOT NULL, -- Google account email, or bucket name
  -- Non-secret settings: S3 endpoint, region, bucket, prefix, access key id.
  config      jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Encrypted with the Hub's KMS key; never returned to clients.
  -- Drive: the OAuth refresh token (scope drive.file). S3: the secret access key.
  secret      bytea NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz
);
CREATE INDEX storage_connections_account_idx ON storage_connections (account_id);

ALTER TABLE accounts ADD COLUMN storage_connection_id uuid
  REFERENCES storage_connections(id) ON DELETE RESTRICT;
ALTER TABLE projects ADD COLUMN storage_connection_id uuid
  REFERENCES storage_connections(id) ON DELETE RESTRICT;
CREATE INDEX accounts_storage_connection_idx ON accounts (storage_connection_id);
CREATE INDEX projects_storage_connection_idx ON projects (storage_connection_id);

-- Each file remembers where it was written, so switching a project's backend only affects new
-- files until the user moves the old ones.
ALTER TABLE library_files DROP CONSTRAINT library_files_backend_check;
ALTER TABLE library_files ADD CONSTRAINT library_files_backend_check
  CHECK (backend IN ('hub', 's3', 'google_drive'));
ALTER TABLE library_files ADD COLUMN storage_connection_id uuid
  REFERENCES storage_connections(id) ON DELETE RESTRICT;
ALTER TABLE library_files ADD COLUMN content_type text NOT NULL DEFAULT 'application/octet-stream';
ALTER TABLE library_files ADD CONSTRAINT library_files_connection_check
  CHECK ((backend = 'hub') = (storage_connection_id IS NULL));
CREATE INDEX library_files_connection_idx ON library_files (storage_connection_id);
