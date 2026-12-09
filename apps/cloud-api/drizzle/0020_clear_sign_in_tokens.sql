-- The tokens Google and GitHub handed over at sign-in, which earlier builds stored in plain text.
-- Nothing in the app reads them, and each person's next sign-in stores new ones, encrypted
-- (`account.encryptOAuthTokens` in src/accounts/adapters/auth/betterAuth.ts), with no ID token.
-- So they are cleared rather than encrypted, which SQL cannot do with Better Auth's cipher.
UPDATE "account" SET "access_token" = NULL, "refresh_token" = NULL, "id_token" = NULL;
