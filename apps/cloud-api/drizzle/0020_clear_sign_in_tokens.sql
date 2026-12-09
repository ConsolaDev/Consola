-- The tokens Google and GitHub handed over at sign-in, which earlier builds kept in plain text.
-- Nothing in the app reads them, and no sign-in keeps them any more (the `account` hooks in
-- src/accounts/adapters/auth/betterAuth.ts), so they are cleared.
UPDATE "account" SET "access_token" = NULL, "refresh_token" = NULL, "id_token" = NULL;
