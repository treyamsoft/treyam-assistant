-- One-time codes that pair a Node with an account. Only a hash of the code is kept; a code works
-- once and for ten minutes.
CREATE TABLE pairing_codes (
  code_hash   text PRIMARY KEY,
  account_id  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pairing_codes_account_idx ON pairing_codes (account_id);
