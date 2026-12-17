-- The sign-in provider's user id (a Clerk user id), so a session token maps to one account.
ALTER TABLE accounts ADD COLUMN identity_subject text UNIQUE;
