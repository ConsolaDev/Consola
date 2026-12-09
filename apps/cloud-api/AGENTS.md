# AGENTS.md

This file guides coding agents working in `apps/cloud-api`
(`@consola/cloud-api`), Consola Cloud's API. `CLAUDE.md` imports it with
`@AGENTS.md`, so Claude Code reads it too. The repository's guide is the root
`AGENTS.md`, and setup is in `README.md`. Paths below are relative to
`apps/cloud-api`.

## What the app is

One app, with one database and one migration chain, hosted in one region
(the deployment's `REGION`). It listens on `127.0.0.1:3100` unless `API_HOST`
and `PORT` say otherwise (not `HOST`, which some shells export). The web app
(`apps/cloud-web`) reaches it through the web app's own origin, since Vite
proxies `/api` here; the shared pool's runners reach it over the runner's
routes, which serve every workspace (below, "The runner pool"); GitHub reaches
it with the App's webhooks; the session gateway
(`apps/session-gateway`) asks it where a session's host is (below, "The
session gateway"); the relay (`apps/relay`) asks it what a run's token
reaches, and reports its calls (below, "The relay").

It holds three kinds of data, in three parts of the app (below):

- **accounts**: people, their sign-ins (Google, GitHub, an emailed code) and sessions, the workspaces
  they make, and who is in each with which role, in Better Auth's tables;
- **company content**: what a workspace makes and keeps, under the Warp model
  (decided 2026-11-22: Consola hosts the runners and keeps what a workspace
  makes): its teams, factories with their files, runs, cloud sessions and
  the records of their conversations, GitHub
  installations, the tokens minted for them and GitHub's events, and each
  factory's Slack app with the Slack accounts people linked;
- **the public plugin catalog**: what public GitHub repositories hold of agent
  plugins, read with no credential and kept once for every workspace (below,
  "Plugins"). It is platform data, a level above workspaces, as accounts are.

Until 2026-11-26 these were two apps, `cloud-global` and a regional cell,
joined by an outbox, a cell token and an event relay. They were merged
("Cloud · Design: One cloud app, one database",
https://linear.app/consola/document/cloud-design-one-cloud-app-one-database-401-bfb98a2a64db).
A later split must stay a data move, not a rewrite. The parts, the
boundary between them and the two rules are what keep it so.

## The three parts

```
src/
  shared/       what more than one part uses: plain TypeScript, no I/O
  accounts/     domain/ application/ adapters/{auth,persistence,http}
  company/      domain/ application/ adapters/{persistence,http,github,slack,sealing,token,runner,clock,host,relay}
  catalog/      domain/ application/ adapters/persistence
  compose.ts  main.ts  config.ts  startupError.ts  seed.ts    the composition ring
  http/         the ring's front door (frontDoor.ts) and health check (health.ts)
  persistence/  the ring's one database and its migrations (database.ts)
  testing/      the HTTP suites' helpers (harness.ts), for the ring's tests alone
```

- `accounts` holds people, sign-in, sessions, workspaces and membership. Its
  code came from `cloud-global`.
- `company` holds what a workspace holds, GitHub included. Its code came from
  the cell, with `cloud-global`'s GitHub code.
- `catalog` holds the public plugin catalog (`createCatalog`,
  `createCatalogStore`). It holds no credential and reaches no network of its
  own: the ring hands it a reader of GitHub that takes none.
- `shared` holds the regions (`REGIONS`, `isRegion`, `Region`), the workspace
  roles (`WORKSPACE_ROLES`, `isWorkspaceRole`, `WorkspaceRole`), and what
  `company` and `catalog` both need of plugins: the lists Consola keeps
  (`pluginLists.ts`), how a list's entries are read (`pluginSync.ts`,
  `syncEntries`), where an entry's plugin is (`pluginPlace.ts`, `placeOf`) and
  the queue syncs run in (`lanes.ts`). It
  imports nothing outside itself and does no I/O, and any file may import it.

**The boundary**, which `src/boundary.test.ts` enforces:

- `company/**` never imports `accounts/**`, `better-auth` or `@better-auth/*`;
- `accounts/**` never imports `company/**`;
- `catalog/**` imports neither, and neither imports it, tests included: the
  ring hands `company` the catalog through the port `company` declares
  (`PublicPluginCatalog`), and the catalog what the workspaces use of it
  (`CatalogUsers`);
- all may import `shared/`;
- only the composition ring imports more than one part. It is where they meet: it
  builds the one HTTP app and hands it to each part, wires the membership port
  (`MembershipReader`, which `company` declares and `accounts` implements) and
  the session reader (`whoIsAsking`, from accounts' `currentSession`), and
  hands accounts' stores the hooks that keep company's teams true to who is,
  or will be, in a workspace (`openWorkspace` and the others, below, "A
  workspace is born whole" and "Members");
- inside each part, the layer rules hold (below, "The layers");
- of the workspace's packages, only `@consola/runner-protocol` and
  `@consola/factory-spec` may be imported, and only from `company` and from
  the ring's own tests, which drive `company` as a runner would; `catalog`
  imports the latter alone, which reads marketplaces and plugins;
- test files keep their exemption from the layer rules, except that a part's
  file, test or not, leaves its part only for `shared/` and `src/config.ts`
  (`PART_MAY_REACH`, each with its reason): never for the other part, and
  never for the ring (`compose.ts`, `persistence/`, `http/`, `testing/`,
  `main.ts`…), which brings the other part and Better Auth in. So a company
  test uses a fake `MembershipReader`, and never imports Better Auth. Only
  the ring's tests wire the parts, and only a test imports `src/testing/`.

## The two rules

Two rules keep the data splittable, and each is a test in `src/rules.test.ts`.
It reads the one Drizzle schema and every migration (`drizzle/*.sql`), so a
table or column that only a migration makes is checked too, and company's
code, for the second rule (below, "No reaching across"). It also proves, on
a fixture schema, a fixture migration and fixture sources, that each of its
checks fails when the rule is broken.

### Every company table carries its workspace id

Every table has `workspace_id text not null`, except the accounts tables and
one company table, `pool_runner` (`WORKSPACE_FREE_TABLES`, below).
`ACCOUNT_TABLES` names each accounts table, with its reason:

| Table | Why it has no `workspace_id` |
| --- | --- |
| `user`, `account`, `session`, `verification` | accounts: a person, the Google or GitHub account they sign in with, their sessions, a sign-in in progress (a provider's state, an emailed code's hash) |
| `organization` | the workspace registry: its id is the workspace id |
| `member`, `invitation` | Better Auth's membership, keyed by `organization_id` |
| `person_preference` | accounts: a person's own settings (the theme they chose), the same in every workspace |

The catalog's tables have none either, since what they hold is no
workspace's. `CATALOG_TABLES` names each, with its reason:

| Table | What it holds |
| --- | --- |
| `public_plugin_listing` | a public list of plugins, by its repository's id on GitHub, its ref and the folder a link names |
| `public_plugin_listed` | each plugin that list names, as the list says it |
| `public_plugin_entry` | each plugin of it that was read, and where that led |
| `public_plugin` | a public plugin's folder, of a repository at a commit |
| `public_plugin_file`, `public_plugin_file_path` | each file's text, once, by its SHA-256, and which folders hold it |

This is no exception to company's rule: a catalog table is not company's, and
three checks keep it so. No column of one may hold a workspace or a person; no
foreign key crosses between the catalog and another part, either way; and no
file of another part declares or names a catalog table, nor the catalog's
files another part's.

One company table belongs to no workspace, and so has none either.
`WORKSPACE_FREE_TABLES` names it, with its reason:

| Table | Why it has no `workspace_id` |
| --- | --- |
| `pool_runner` | a runner of a pool, as its long poll last said: the shared pool serves every workspace, so its runners belong to none ("Cloud · Design: Shared runner pools", "Pools and routing", https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38) |

Such a table is exempt from this rule alone. It is no accounts table: the
next rule holds for it (no foreign key into accounts, no email, no person's
name), and a key into it is no key into accounts. A table any of the three
lists names must exist, or the test fails.

Any other table without the column fails the test. So a new table is a company
table, and carries `workspace_id`, an accounts or a catalog table, added to
`ACCOUNT_TABLES` or `CATALOG_TABLES` with its reason, or, rarely, a company
table that belongs to no workspace, added to `WORKSPACE_FREE_TABLES` with its
reason.

### Company data refers to people only by id

- **No foreign key out.** No table outside `ACCOUNT_TABLES` has a foreign key
  into one of them: not into `user`, `account`, `session` or `verification`,
  and not into `organization`, `member` or `invitation` either. A company row
  names a person or a workspace by its id alone, so
  `github_installation.connected_by` holds the person's id with no foreign
  key.
- **No names or emails.** No company column's name contains `email`. A column
  named `name`, or ending in `_name`, fails unless the allow-list in the test
  names it with what it holds: today `team.name` (the team's name),
  `factory.name` (the factory's) and `slack_app.team_name` (the Slack
  workspace's). So `person_name`, `author_email` and `display_name` fail.
- **No reaching across.** Company code never imports accounts' files or Better
  Auth (`src/boundary.test.ts`), and the accounts tables live only in
  `accounts/adapters/persistence`. Company shares the one database client, so
  it could still read an accounts table without an import, and
  `src/rules.test.ts` reads every file in `company/`, tests included, for
  that too: no Drizzle builder there declares a table or a view named after an
  accounts table (`pgTable`, `pgView`, `pgMaterializedView`, any case; a name
  it cannot read fails, and so do `pgTableCreator` and `pgSchema`, which it
  cannot judge), and no string or template literal names one as SQL does:
  quoted (`"user"`, exactly, since a quoted name keeps its case) or bare after
  `from`, `join`, `into`, `update`, `references` or `table` (any case), or
  through `sql.identifier`. Company's own tables (`team_member`,
  `cloud_session`) and comments do not count.
- **Names come from accounts.** A person's name or email reaches a page only
  through accounts' own use case, `GET /api/me/workspace/members`, as the web
  app's Teams page does.

**Whom the rule covers.** Consola's accounts: the people in `user`. What
GitHub says about its own users is the company's content, as it was in the
cell: a push's commit authors in `github_event.payload`, and
`github_installation.account_login` on a personal account. It stays in
company tables.

Company code that reads an accounts table "just this once" (a join for a
person's name, say) is what the rule exists to stop. Ask the
`MembershipReader`, or leave the name to the page.

## The layers

Each part is built in rings, and imports point inward only.

### accounts

- `accounts/domain/` holds the rules and the types they speak of: who may join
  (`joinRule.ts`: `joinRefusal`, `domainMayJoin`), the ways to sign in and which a deployment offers
  (`signInMethods.ts`: `SIGN_IN_METHODS`, `offeredSignInMethods`, an emailed
  code's length, life and tries), a new account's name (`nameForNewAccount`
  in `person.ts`), a sign-in code's email (`signInCodeEmail.ts`), whom a
  request came from (`clientAddress.ts`: `forwardedFor`, `LOOPBACK_PROXIES`),
  what a new workspace needs (`checkNewWorkspace`) and who owns it
  (`CREATOR_ROLE`), which workspace a new session opens
  (`defaultActiveWorkspace`), who may change how a workspace looks
  (`mayManageWorkspace`) and the icons it may wear (`WORKSPACE_ICONS`,
  `checkWorkspaceIcon` in `workspaceIcon.ts`), and `Workspace`, `MyWorkspace`,
  `Person` and `SignedIn`; a person's own settings (`preferences.ts`:
  `THEMES`, `DEFAULT_PREFERENCES`, `checkTheme`); and what people in a workspace may do
  (`memberRules.ts`: `mayInviteAs`, `mayManage`, `memberActions`,
  `wouldLeaveNoOwner`) and what an invite is (`invitation.ts`: states, limits,
  `judgeAcceptance`; `invitationEmail.ts`: the email's words). It is plain
  TypeScript, with no I/O and no package.
- `accounts/application/` holds the use cases (`createWorkspace`,
  `listMyWorkspaces`, `setActiveWorkspace`, `setWorkspaceIcon`,
  `listActiveWorkspaceMembers`, `workspaceForNewSession`,
  `accountToCreate`, `sessionRefusal`, `sendSignInCode`, `describeMe`,
  `readPreferences`, `setTheme`, `checkHealth`) and, in `ports.ts`, the
  stores and probes they need. A use case is a plain function that takes its
  ports first, and is handed what it cannot read itself: `createWorkspace` is
  handed the deployment's region.
- `accounts/adapters/` implements the ports with a library, one folder each:
  - `persistence/` is Drizzle: Better Auth's tables (`auth-schema.ts`,
    generated), one store per port, which `stores.ts` builds together, and
    `createMembershipReader` (`membershipReader.ts`), which is structurally
    `company`'s `MembershipReader` and imports nothing from `company`;
  - `auth/` is Better Auth (`betterAuth.ts`). Its hooks call use cases and run
    no query of their own;
  - `tokens/` makes an invite's token and its hash (`inviteTokens.ts`), and
    `email/` is the Resend mailer (`resendMailer.ts`), which imports no SDK;
  - `http/` is accounts' routes: `contract.ts` declares them, and `app.ts`
    registers them (`ACCOUNT_ROUTES`, `registerAccountRoutes`). Each route asks
    a use case and maps its answer to a status and a body.

### company

- `company/domain/` holds the rules and the types they speak of: who is asking
  (`caller.ts`: `admitCaller`, `Caller`), teams (`team.ts`), factories
  (`factory.ts`) and their templates (`factoryTemplates.ts`), runs (`run.ts`,
  and an agent run's team, `runAgents.ts`),
  cloud sessions (`cloudSession.ts`),
  their records (`sessionRecord.ts`: `SessionRecord`, `consolaEnd`,
  `sealedRecordTag`) and their sandbox links (`sandboxLink.ts`:
  `mayOpenSandboxLink`, `mayShareSandboxLink`, `sandboxLinkView`),
  a workspace's model keys (`modelKeys.ts`: `checkModelKey`,
  `modelKeyBinding`, `ModelKeyView`),
  agent runs (`agentRun.ts`, with `startOfPlan`, how every start a plan
  makes is read back), text cut to one line (`oneLine.ts`: `cutTo`,
  `oneLineOf`, `firstLineOf`), requests from the web (`webRequests.ts`:
  `checkRequestText`) and agent runs' follow-ups (`followUp.ts`:
  `followUpBody`, `followUpReach`; `hostAddress.ts`: `hostAddressAllowed`,
  the session host addresses the app calls), and GitHub: who may connect it,
  whether a Connect's state finishes in this session, which installations a
  person administers and whether a choice of them is this session's to make
  (`connections.ts`: `mayManageConnections`, `checkInstallState`,
  `checkInstaller`, `administeredInstallations`, `newInstallChoice`,
  `choiceOutcome`, `checkInstallChoice`, `candidateOf`), what a webhook delivery's
  headers name, the installation its payload came through and whether it says
  that installation changed (`webhooks.ts`: `readDeliveryHeaders`,
  `installationOfEvent`, `changesInstallation`), and what each GitHub token's
  purpose may have and whether GitHub granted it (`gitHubTokens.ts`:
  `TOKEN_PURPOSES`, `scopeFor`, `grantedAsAsked`), and Slack (`slack.ts`: a
  factory's app and its states, the manifest, the credentials check, the
  "Add to Slack" state, one-time links; `slackEvents.ts`, `slackRequests.ts`
  and `slackThread.ts`: the messages taken, what the bot says, a request's
  turns, and what a request is told of its thread), MCP connections (`mcpConnections.ts`,
  and signing in to one, `mcpSignIn.ts`: the client chosen, the sign-in page's
  address, `iss`, the state, when a token is refreshed),
  the relay (`relay.ts`: a run's `RelayRun`, `RelayResolve` and
  `RelayCall`, `readRelayCalls`, `toolsUnderGrant`) and agent plugins
  (`plugins.ts`: a source's kind, `sourceKindOf`, what a link may be, `readLink`,
  when an update is offered, `updateOf`, what a plugin needs, `dependencyState`,
  who may open a source's plugins, `mayReadSource`; below, "Plugins"). It is plain TypeScript,
  with no I/O, and no package but the two shared ones (below).
- `company/application/` holds the use cases: `checkHealth`; the teams' in
  `teams.ts`; the factories' in `factories.ts` (`factoryTemplates` too), and
  their stars' (`factoryStarsOf`, `starFactory`, `unstarFactory`) in
  `factoryStars.ts`; the
  runs' in `runs.ts`; the demo seed's `seedEveryWorkspace` (`seedDemoRuns.ts`),
  with `seedCodeReviewTeam` and `seedDemoAgentRun`; the agent runs'
  `startAgentRunsFor` and `startAgentRun` in `agentRuns.ts`; what every request
  for a factory's orchestrator checks first and how it then starts,
  `prepareOrchestratorStart`, `startOrchestratorSession`,
  `startOrchestratorSessionWithRun` and `failStart`, in
  `orchestratorStart.ts`; a person's session with a factory,
  `startWebSession`, in `webSessions.ts`; the cloud
  sessions' `sessionOptions`, `startSession`, `queueOnPool`, `listSessions`,
  `getSession`, `stopSession`, `applyRunnerUpdate` and `issuePass`; a session's record's
  `receiveRecordMessage`, `sealUnfinished` and `getSessionRecord`, in
  `sessionRecords.ts`; the shared pool's `queueStart`,
  `lookForWork`, `claimLease`, `renewHeldLease`, `applyLeasedUpdate`,
  `receiveLeasedRecord`, `releaseLease`, `askToStop`, `poolStartFacts` and
  `sweepPool`, in `runnerPool.ts`; what a claim and a renewal hand a pool's
  runner, `claimSession` and `renewSession` (with their `ClaimPorts`), in
  `runnerClaims.ts`; a session's sandbox links' `keepSandboxLink`,
  `listSandboxLinks`, `setSandboxLinkScope`, `sandboxLinkAddress` and
  `gatewaySandboxLink`, in `sandboxLinks.ts`; an agent run's
  `sendFollowUp`, in `followUps.ts`; and GitHub's `listConnections`,
  `startGitHubInstall`, `finishGitHubInstall`, `readGitHubChoice`,
  `connectChosenInstallation`, `disconnectGitHub`, `receiveGitHubWebhook` and
  `mintGitHubToken`, with a session's repository and token (`coveredRepositories`,
  `pinRepository`, `mintSessionToken` and `sessionGitTokens`, in
  `sessionGitTokens.ts`). `ports.ts` holds the stores,
  the probes, the `MembershipReader`, the `TeamStore`, the `FactoryStore`, the
  `FactoryStarStore`, the
  `RunStore`, the `CloudSessionStore`, the `ConversationRecordStore` (with
  `RecordCopyPorts` and `SessionRecordPorts`), the `RunnerLeaseStore` (the
  shared pool's leases and runners, with `QueuedStart` and `ClaimResult`),
  the `PoolPorts` with the credential ports (`ModelKeyReader`,
  `SessionRepositories`, `SessionGitTokens`), the `SessionPool` (whoever runs
  a workspace's sessions: every start, stop and option read goes through it),
  the `PassSigner`, the `HostChannel`, `Ids`, the `Clock`, the
  `AgentRunPorts` and the `FollowUpPorts`; `gitHubPorts.ts` holds GitHub's:
  the GitHub App, the Connect state's signer and the choice's
  (`InstallChoiceSigner`), the webhook signatures, the
  installation and token-mint stores, and the `GitHubEventStore`;
  `slackPorts.ts` holds Slack's: the `SlackApi`, the `SecretSealer`, the
  "Add to Slack" state's signer, `LinkTokens` and the Slack stores. Slack's
  use cases are `getSlackApp`, `saveSlackCredentials`, `startSlackInstall`,
  `finishSlackInstall` and `disconnectSlack` (`slackApps.ts`), and
  `requestSlackLink`, `linkedPersonOf`, `viewSlackLink`, `confirmSlackLink`,
  `listMySlackLinks` and `unlinkSlack` (`slackLinks.ts`); its requests' are
  `receiveSlackEvent` (`slackEvents.ts`), `handleSlackEvent` (`slackRequests.ts`),
  `answeringInSlack` (`slackAnswers.ts`) and `showStatus` and `markAnswered`
  (`slackStatus.ts`), the bot itself `botOf` (`slackBot.ts`). MCP connections'
  are `createMcpConnections` (`mcpConnections.ts`), signing in to one
  `createMcpSignIn` (`mcpSignIn.ts`), what a connection's calls carry
  `createMcpCredentials` (`mcpCredentials.ts`), and the relay's
  `createRelayRuns` (`relayRuns.ts`), whose ports are in `connectionPorts.ts`
  (the `ConnectionStore`, the `BoundSealer`, the `RelayProbe`, the
  `RelaySignIn`, the `SignInStateSigner`, `SignInRandom`, `RelayTokens`
  and the `RelayTokenStore`). Agent plugins' are `createPlugins` and
  `installedPlugins` (`plugins.ts`), with what they answer in
  `pluginViews.ts`, a private source's syncs in `pluginSync.ts`
  (`createPluginSyncs`), how its repository is read with the workspace's
  credential in `pluginRepositories.ts`, and their ports in `pluginPorts.ts`
  (the `RepositoryReader`, the `PluginStore`, the `PublicPluginCatalog` and
  `InstalledPlugins`). The catalog's own use cases are `createCatalog`
  (`catalog/application/catalog.ts`). A workspace's model keys' are
  `createModelKeys` (`modelKeys.ts`). An agent run's relay, kept sealed on its
  lease and opened for its claim, is `sealRunRelay` and `openRunRelay`
  (`runRelay.ts`). A use case is a plain function that takes its
  ports first.
- `company/adapters/` implements the ports with a library, one folder each:
  - `persistence/` is Drizzle: the tables (`tables.ts`, which also holds
    `workspace_model_key`, whose store is `modelKeys.ts`; GitHub's
    `github_installation`, `github_token_mint` and `github_event` in
    `gitHubTables.ts`; and Slack's in `slackTables.ts`, which company's
    `schema` holds with `tables.ts`), one store per port, which `stores.ts`,
    `gitHubStores.ts` (`createGitHubStores`) and `slackStores.ts`
    (`createSlackStores`) build, and `openWorkspace` (`teams.ts`). The
    shared pool's `runner_lease` and `pool_runner` are in `tables.ts`, and
    their store is `runnerLeases.ts` (`createRunnerLeaseStore`), whose
    compare-and-sets are below ("The runner pool"), with `leaseRows.ts`, the
    held-at rule it shares with the records' store;
  - `http/` is company's contract (`contract.ts`, GitHub's routes in
    `gitHubContract.ts`, Slack's in `slackContract.ts`), the routes (`app.ts`:
    `COMPANY_ROUTES` and `registerCompanyRoutes`; `gitHub.ts`: `GITHUB_ROUTES`
    and `registerGitHubRoutes`; `slack.ts`: `SLACK_ROUTES` and
    `registerSlackRoutes`; and each area's own file: `teams.ts`,
    `factories.ts`, `runs.ts`, `cloudSessions.ts`, `webSessions.ts` (a
    person's session with a factory, from the web app), `webhooks.ts`,
    `modelKeys.ts`: `MODEL_KEY_ROUTES`, with its contract in
    `modelKeysContract.ts`, and `runner.ts`: `RUNNER_ROUTES`,
    `registerRunnerRoutes` and this copy's held polls, `createPollWaits`, with
    its contract in `runnerContract.ts`; below, "The runner pool"), and the
    caller check in front of them (`caller.ts`, below, "Who is asking"). Each
    route asks a use case and maps its answer to a status and a body;
  - `github/` is GitHub's REST API over `fetch`, and `node:crypto`: the app
    (`gitHubApp.ts`, which reads the app's `.pem` with `loadGitHubAppKey`),
    the signed state of a Connect (`installStateSigner.ts`) and choice of
    installation (`installChoiceSigner.ts`), each on `createSignedTokens`
    (`signedTokens.ts`) under a key of its own, and the webhook signature
    check (`webhookSignatures.ts`). It is the only code that holds the GitHub
    App's private key, client secret and webhook secret. It also reads
    repositories for agent plugins (`repositoryReader.ts`, over GitHub's API
    and archives, and `tar.ts`, which reads an archive in memory; below,
    "Plugins");
  - `slack/` is Slack's Web API over `fetch` (`slackApi.ts`), the signed
    state of an "Add to Slack" (`installStateSigner.ts`) and the one-time
    links' tokens (`linkTokens.ts`), with `node:crypto`;
  - `sealing/` seals and opens what the app keeps secret with AES-256-GCM
    (`secretSealer.ts`), as two sealers on keys of their own: the
    connections' (Slack's client and signing secrets and bot tokens, as v1,
    and MCP connections' API keys, as the row-bound v2 that names its key id)
    under `CONNECTION_SECRETS_KEY`, so rotating it makes every MCP connection
    read `needs_reconnect` until its key is entered again, and the sessions' (what a session's host needs
    to be reached, below, "The session gateway") under `SESSION_SECRETS_KEY`.
    It is the only code that names a cipher (`src/boundary.test.ts`,
    `SEALING`);
  - `token/` is jose: the `PassSigner`, on the app's pass key, with the public
    half it derives, the `AppDocumentGrantSigner`, app documents' grants on
    the same key under a `typ` of their own, and the `SandboxLinkGrantSigner`
    (`linkGrants`), sandbox links' grants under another (`passSigner.ts`);
  - `clock/` is the machine's clock, the `Clock`, and its timers, the `Waits`;
  - `runner/` is how the app reaches the runners: the `SessionPool`'s
    adapter, `createLeasedPool` (`leasedPool.ts`, over the shared pool's use
    cases and `PoolPorts`). The runners reach the app on the runner's routes
    (`http/runner.ts`), never the other way. With no runner configured,
    compose hands every use case `NO_RUNNERS` instead (`compose.ts`), whose
    every start answers `no_runner`;
  - `host/` is the `HostChannel`, how the app reaches a running session's
    host, over `fetch`, at the address its runner reported, with the headers
    its sandbox needs (`hostChannel.ts`), to an address the deployment calls
    (`SANDBOX_HOST_SUFFIXES`, `LOCAL_SANDBOXES`; below, "Agent runs");
  - `relay/` is the `RelayProbe` and the `RelaySignIn`, the relay's internal
    door over `fetch`, at `RELAY_INTERNAL_URL` alone (`relayProbe.ts`,
    `relaySignIn.ts`), the Google ID tokens both sign their calls with on
    Cloud Run, from the metadata server (`googleIdTokens.ts`), and, with
    `node:crypto`, a run's relay tokens (`relayTokens.ts`; below, "The relay")
    and an MCP sign-in's state and PKCE (`signInSecrets.ts`; below, "Signing
    in to an MCP server"); and whether two hosts are one site (`sites.ts`, the
    one import of `tldts`, which holds the Public Suffix List).

### The composition ring

- `src/compose.ts` is the one place adapters are built and handed the ports
  they need (`composeApi`), and the one place a startup step would live. It
  builds the one `OpenAPIHono`: the front door first (`createFrontDoor`,
  `src/http/frontDoor.ts`: each request's id and its access line, the origin
  check, the body-error answers, `defaultHook` and the 500; below,
  "Logging"), then accounts' routes (`registerAccountRoutes`), company's
  (`registerCompanyRoutes`), GitHub's (`registerGitHubRoutes`) and the other
  company areas', the shared pool's runners' (`registerRunnerRoutes`) among
  them, then the health check. `ROUTES` holds every
  route the app serves through the contract: `ACCOUNT_ROUTES`,
  `COMPANY_ROUTES`, `GITHUB_ROUTES`, the other areas' lists (`RUNNER_ROUTES`
  among them) and `RING_ROUTES`. `ORIGIN_EXEMPT` is what the front door's
  origin check leaves alone (below, "Workspaces"). `composeApi` is async,
  because reading the GitHub App's key
  and importing the pass key are. A GitHub key file that cannot be read or
  holds no RSA private key, or a pass key that is no Ed25519 private key,
  fails there as a `ConfigError`, which `main.ts` reports like any other
  configuration problem. Adapters call use cases themselves; what they never
  do is build another adapter. The one exception is
  `src/accounts/adapters/auth/cli-config.ts`, which builds the stores and
  `createAuth` for Better Auth's schema CLI: it is tooling, and never runs in
  the service.
- `src/http/health.ts` is the ring's one route of its own, `GET /api/health`
  (`RING_ROUTES`, `registerHealthRoute`): 200 `{ ok: true }` when each part's
  `checkHealth` says it can work, else 503 `{ ok: false }`, a check that
  throws counting as one that cannot. It needs no session and no
  `x-consola-workspace`. Like the front door, it knows neither part: it is
  handed their checks.
- `src/persistence/database.ts` opens the one database (`openDatabase`:
  `pglite:memory`, `pglite:<folder>`, or `postgres://` through a pool, whose
  lost connections it logs at `warn` with their cause) and
  migrates the one chain (`migrateDatabase`). A query that gets no
  connection in `CONNECT_TIMEOUT_MS` (Postgres not answering, or the pool's
  ten all busy) fails as `Could not get a database connection: …`, naming
  both, with pg's error as its cause (a query's and a transaction's alike), so its request answers 500 in seconds instead of
  waiting out Cloud Run's request timeout, and a start that cannot reach the
  database fails in seconds too. Nothing bounds a query once it has its
  connection: there is no statement or query timeout. Each part gets its Drizzle
  instance on the same client (`AppDatabase`: `accounts`, `company`,
  `catalog`), and
  types its stores over its own tables alone. The one schema (`SCHEMA`) is put
  together only here, where every part's tables are visible, and this is where
  the creation transaction is handed from accounts to company:
  `workspaceOpening`, which `compose.ts` hands accounts' stores, is the
  `onCreated` hook that runs `company`'s `openWorkspace` on accounts'
  transaction, with the one cast of the transaction (`inCompany`), commented
  there. `membershipChanges` hands accounts' member and invite stores the
  other four (below, "Members"). `compose.ts` spreads the ring's hooks into the
  stores when the app is built, so a test that spies on a hook sets it before
  the app is built (`restart({})`).
- `src/main.ts` loads the environment (`.env`, for any variable the shell
  leaves unset), opens and migrates the database, calls `composeApi` and
  serves, logging its startup lines at `info`. A failure to start is one line
  at `error`, `Consola Cloud cannot start.`, with its `problems` and, when
  something threw, the cause as `err`. With a runner configured it calls `api.pool?.startSweeping()` once
  the server listens, and on the way out `api.pool?.close()` ends the held
  polls (204) and the sweep's run in flight, then the server closes, and it
  waits for every token's refresh under way (`settled`) before the database
  closes last. As it starts and every ten minutes it runs `sweep`, which
  forgets expired sign-ins to MCP servers in every workspace.
- `src/startupError.ts` words a failure to start, with every secret the
  configuration holds hidden (`secretsOf`, below).
- `src/config.ts` parses the environment, and names every secret value it holds
  (`secretsOf`: `BETTER_AUTH_SECRET`, the Google and GitHub client secrets,
  the webhook secret, the database's address and any password in it, as
  written and decoded, `RUNNER_SECRET`, `RUNNER_SECRET_PREVIOUS`, the pass
  key's private part, `CONNECTION_SECRETS_KEY`, `SESSION_SECRETS_KEY`,
  `GATEWAY_SECRET`, `RELAY_SECRET`, `RESEND_API_KEY` and the client secrets of
  `MCP_OAUTH_CLIENTS`). `config.test.ts`
  fails when a setting named like a secret is not among them, unless it names
  why it is not one (`privateKeyPath`, a path; `passPrivateKey`, an object
  whose private part is listed; the relay's `internalIdToken`, a kind of
  token). It parses `REGION` too (one of
  `REGIONS`, `eu` when unset). It is shared configuration that any adapter may
  read, so it stays a pure parser with no I/O, and imports only `shared/`,
  whose regions it checks `REGION` against. So it reads addresses (`API_HOST`,
  `TRUSTED_PROXIES`) with Zod, not `node:net`. `GITHUB_API_URL` is a seam for
  tests that run a stand-in GitHub, refused unless `LOCAL_SANDBOXES=true`; then
  an `https:` origin, or `http:` on loopback, and nothing else (no path, query
  or credentials, and a problem never quotes it). With it set every REST call
  goes there, and the GitHub adapter logs one line naming the origin;
  `github.com` (sign-in, the install page) does not move.
- `src/seed.ts` is the demo seed's entry (below, "Runs").

### Logging

The app logs through `@consola/logging` (`packages/logging/AGENTS.md`):
one JSON line per event on stdout. Each part declares its own `Log` port in
its `application/ports.ts` (`debug`, `info`, `warn`, `error`, `child`, each a
message and its fields), and neither `domain` nor `application` imports the
package. `compose.ts` makes the one logger, `createLog({ service:
'cloud-api', secrets })`, and hands it to every adapter and use case that
logs. Its `secrets` are every value `secretsOf` names, the GitHub App's
private key, and the installation tokens the GitHub adapter keeps while it
keeps them (`heldTokens`), read for every line, so each is scrubbed from it.
A test hands `composeApi` a `makeLog` of its own; the HTTP suites' harness
logs into `memoryLog`, read as `harness.logged`. `main.ts` and `seed.ts` make
their own loggers, with the configuration's secrets once it is read.

- **Levels.** `info` for what happened as intended (the startup lines, a run
  started, a follow-up delivered, what was said in Slack, a webhook recorded,
  each answer's access line); `warn` for handled trouble (a refusal, GitHub,
  Slack or the relay not answering, a thing skipped, a lost Postgres
  connection); `error` for a caught exception or a broken invariant (a store
  that threw, the pool's sweep failing, work after an answer failing, a 500,
  a failure to start, with its `problems`); `debug` for a Slack event dropped
  as not for the bot.
- **Fields.** A caught error is `err`, logged whole as the package serializes
  it: its class, its message's first line, its stack's frames, `code` (a
  database's SQLSTATE) and its causes, never a query's parameters. The ids at
  hand are fields (`sessionId`, `workspaceId`, `factoryId`, `connectionId`,
  `port`). Never a header, a body, a token, a pass, a grant, a cookie, a URL
  or a config, as a field or in a message. Four causes are left out, each
  for a credential no scrub knows: a relay probe's throw in
  `mcpConnections.ts`, which can quote an MCP server's address (the relay's
  own probe never throws); a failed call of the relay's sign-in routes
  (`relaySignIn.ts`), which can quote what it sent; a GitHub read of the
  repository reader (`repositoryReader.ts`), whose download address carries
  its own short-lived leave; and a run's relay tokens that could not be made
  (`handAgentRun`), whose cause could quote one just made. Each logs the
  error's kind (`kind`) alone.
- **Requests.** The front door runs every `/api` request inside `inRequest`,
  its id the caller's `x-request-id` when that is a plain token, else a new
  one, so every line logged meanwhile carries it, and every answer, a 403 or
  a 500 included, says it back in `x-request-id`. One line at `info` logs each
  answer: the method, the matched route's template (`/api/teams/:teamId`),
  the status and the milliseconds, never the path, its values or the query.
  `/api/health` is not logged. An error no route handled is logged at `error`
  with its cause and the route, and answered 500 `{ error: 'internal_error' }`,
  `Cache-Control: no-store`.

## The dependency rule

- `domain` imports only its own part's `domain` and `shared/`. `application`
  imports only its own part's `domain` and `application`, and `shared/`.
  Neither imports a package (in `company`, but the two shared packages below)
  or a `node:` builtin, and neither refers to a global that reaches the
  machine: `process`, `fetch`, `require`, `XMLHttpRequest`, `WebSocket`, the
  timers (`setTimeout`, `setInterval`, `setImmediate`), `globalThis` or
  `global`.
- An adapter imports its own part's `domain` and `application`, `shared/`,
  its own folder and `src/config.ts`. It never imports the composition ring,
  the other part or another adapter, except that accounts' `auth` may import
  accounts' `persistence`. Beyond that:
  - in `accounts`:
    - `adapters/http` never imports `better-auth`, a database library
      (`drizzle-orm`, `@electric-sql/pglite`, `pg`), `jose`,
      `adapters/persistence` or `adapters/auth`. Sign-in reaches it as
      `handleAuth` and `currentSession`, which `compose.ts` passes in;
    - `adapters/persistence` never imports `hono`, `better-auth` or `jose`;
    - `adapters/auth` never imports `hono`, `jose`, `adapters/http` or a
      database library: its hooks call use cases, and the stores run the
      queries. It may import `adapters/persistence`, because Better Auth's
      Drizzle adapter needs the database and its schema;
  - in `company`:
    - `adapters/http` never imports a database library or `jose`;
    - `adapters/persistence` never imports `hono` or `jose`;
    - `adapters/token` is the one place in the app that imports `jose`, and
      never imports `hono` or a database library;
    - `adapters/github` never imports `hono`, a database library or `jose`. It
      signs its app token with `node:crypto`, and reaches the routes only as
      the `GitHubApp`, `InstallStateSigner`, `InstallChoiceSigner` and
      `RepositoryReader` ports;
    - `adapters/slack` and `adapters/sealing` never import `hono`, a database
      library or `jose`; they reach the routes only as their ports, which
      `compose.ts` hands in. No file but `adapters/sealing` names a cipher
      (`createCipheriv`, `createDecipheriv`), tests aside;
    - `adapters/clock` imports no package;
    - `adapters/runner` never imports `hono`, a database library, Better
      Auth or `jose`: it is the shared pool's `SessionPool` over its use
      cases, and the runner's routes are `adapters/http`'s;
    - `adapters/host` never imports `hono`, a database library or `jose`: it
      is handed a signed pass, and calls the host with `fetch`;
    - `adapters/relay` never imports `hono`, a database library or `jose`: it
      calls the relay's internal door with `fetch`, and makes tokens with
      `node:crypto`.
- The ring's folders have rules of their own. `http/` imports neither part,
  only `shared/`, and no database, auth or token library: the front door and
  the health check are handed what they need. `persistence/` imports only
  the parts' `adapters/persistence` and `shared/`, and no HTTP, auth or
  token library. `testing/` is imported only by tests.
- No file, tests included, imports another app, a workspace package
  (`@consola/*`, `consola`, the desktop) or one of t3's own packages
  (`@t3tools/*` and `t3`, its server), with two exceptions, the shared
  packages, which `company` alone may import, from any layer, `domain` and
  `application` included, and the ring's own tests too. Only an entry point
  counts: a path inside one is refused.
  - `@consola/runner-protocol` (`packages/runner-protocol`, MIT), what the app
    and its runners say to each other: the shared pool's requests and answers,
    the readers of a repository and a harness, the session pass's claims, a
    follow-up for an agent run's host, and the frame of an ended session's
    record with the rules that copy it out (below, "An ended session's
    record"). The protocol calls the app the cell. It does no I/O, which its
    own boundary test proves. Before changing it, read
    `packages/runner-protocol/AGENTS.md`.
  - `@consola/factory-spec` (`packages/factory-spec`, MIT), the factory files'
    schema and parser every runner shares, with which `company` checks the
    files it stores (below, "Factories"). It parses texts it is handed and
    does no I/O.

  And one more, the logger: `@consola/logging`, by its main entry point, in
  the ring and the adapters alone (its `createLog`, `inRequest`,
  `requestIdFrom` and `REQUEST_ID_HEADER`), never in `domain`,
  `application`, `shared` or `config`, which keep their part's `Log` port
  (above, "Logging"); and `@consola/logging/testing`, its memory logger, in
  test code and `testing/` alone. Nothing imports its `instrument` entry,
  which `node --import` loads before the app.
- **No conversation package, ever.** No file, tests included, imports a
  package that reads or drives a conversation's items, by any spelling, a
  path into its folder included, and none is a dependency of the app or of a
  workspace package it depends on (`CONVERSATION_PACKAGES` in
  `src/boundary.test.ts`: `@consola/conversation` and `conversation-*`,
  `orchestration`, every `harness-*`, the agent CLIs' protocols, the
  closed-source agent SDKs the harnesses drive and their platform
  packages (`@anthropic-ai/claude-agent-sdk`, `@cursor/sdk`), and t3's own
  packages they came from, `@t3tools/*` and `t3`). The app keeps a session's
  record as opaque JSON and reads only its frame, with
  `@consola/runner-protocol`, so a new kind of item needs no deploy of the app
  (below, "An ended session's record").
- Test code is exempt from the layer rules, because it wires real pieces
  together the way `compose.ts` does. Test code is a test (`*.test.ts`) or a
  test's helpers (`*.test-helpers.ts`, beside the module they help test, such
  as `database.test-helpers.ts`), held alike. A part's test code still leaves
  its part only for `shared/` and `config.ts`, never for the other part or
  the ring, and company's never imports Better Auth.
- `tsconfig.build.json` leaves test code and `testing/` out of `dist`, so
  nothing else imports them, and nothing else imports a development
  dependency (`drizzle-kit`, `vitest`…), which `dist` does not have. A
  helper a test needs is named `*.test-helpers.ts`, or it ships.

`src/boundary.test.ts` enforces the rule and the boundary. It reads every
file's imports from the TypeScript syntax tree (`import`, `import type`,
`export … from`, dynamic `import()`), and the globals `domain` and
`application` refer to. Only a reference counts, directly or through
`globalThis`, never a property or a member that shares the name
(`request.process`, `{ fetch: 1 }`). A file that sits in no layer fails it
too. The rules are data at its top (`LAYERS`, which holds every part and
`shared`, and `NEVER`), so a new layer or folder is added there first. It also
reads every package in the workspace and checks that each one but the two
shared ones and the logger is refused, so a new package is covered without
being named.

## Who is asking

A company route learns who is asking from the request's Better Auth session
cookie, and from nothing else: not a query parameter, a body or another
header. The workspace is the session's active one, and the role is read from
`member` for that request.

- **The pieces.** `requireCaller` (`company/adapters/http/caller.ts`) is the
  Hono middleware every company route takes as its route `middleware`, never
  through `app.use`. It asks `whoIsAsking` (`WhoIsAsking`, which the ring
  builds from accounts' `currentSession`) for the person, the session and its
  active workspace (`SignedInPerson`: `personId`, `sessionId`,
  `activeWorkspaceId`), reads `x-consola-workspace` (`WORKSPACE_HEADER`),
  reads the person's role in the session's active workspace, and only that
  one, through the `MembershipReader` (`roleOf`), once the header names it,
  and hands the three to `admitCaller` (`company/domain/caller.ts`). The
  `Caller` it admits (the person's id, the session's id, the workspace's id
  and the role, no more) is set on the context (`c.var.caller`). The
  session's id is there for GitHub: a Connect's signed state names the
  session it began in, so only that session can finish it ("Connections").
  Only `admitCaller` makes a `Caller`: a type-only brand keeps a hand-written
  one from type-checking.
- **The order, and the answers.** `admitCaller` refuses, in this order:
  1. no session: 401 `signed_out`;
  2. no `x-consola-workspace`: 400 `invalid_request`;
  3. a session with no active workspace: 409 `no_active_workspace`;
  4. a header that names another workspace than the session's active one:
     409 `workspace_switched`, which the web app reads as `switched`;
  5. no role in `member` for the person in that workspace (never a member, or
     removed): 403 `not_a_member`.

  Each body is exactly `{ error }`, and the contract declares them once
  (`callerFailures`). `caller.test.ts` tests each refusal, and the order when
  two apply.
- **The header is only a guard.** Another tab can switch the session's active
  workspace while a page still shows the first one. Every company request
  carries the workspace its page shows, and a mismatch is refused before
  anything is read or written, so a page never acts in a workspace it does not
  show. The workspace still comes from the session, never from the request,
  and route paths carry none.
- **The role is live.** It is read from `member` on every request, so someone
  removed from a workspace is refused on their very next request, and a
  changed role counts on the next one. There is no token to outlive a change,
  and no grace period.
- **A workspace's rows.** A route never takes the workspace it acts in from
  the request (path, query, body or header). A use case that reads or writes a
  workspace's rows takes the `Caller` and scopes every query by its
  `workspaceId`, so a person in one workspace cannot reach another's rows. A
  role check is the use case's too, from `caller.role`.
- **Routes without a session.** `GET /api/health`, GitHub's webhooks
  (`POST /api/github/webhooks`, signed instead, below), the GitHub callback
  (`GET /api/github/callback`, a redirect, which reads the session itself
  through `whoIsAsking`), Slack's callback (`GET /api/slack/oauth/callback`,
  a redirect whose signed state says who started it, below, "Slack"), Slack's
  events (`POST /api/slack/events/{factoryId}`, signed with the factory's
  signing secret, below, "Requests from Slack"), the session gateway's
  routes (`GET /api/gateway/sessions/{sessionId}/route`,
  `GET /api/gateway/sessions/{sessionId}/app-documents/{attachmentId}`,
  `GET /api/gateway/sessions/{sessionId}/links/{port}` and
  `POST /api/gateway/sockets/check`, behind the gateway's secret, below, "The
  session gateway"), the relay's (`POST /api/relay/resolve` and
  `POST /api/relay/calls`, behind the relay's secret, below, "The relay"),
  an MCP sign-in's callback (`GET /api/mcp-connections/oauth/callback`, a
  redirect that reads the session itself, and whose signed state says who
  began it) and Consola's Client ID Metadata Document
  (`GET /api/mcp-connections/oauth/client-metadata.json`, which services
  fetch; below, "Signing in to an MCP server"),
  the shared pool's runners' (`GET /api/runner/work` and the seven
  `POST /api/runner/sessions/{sessionId}/…`, behind the pool's tokens, below,
  "The runner pool"), and an invite's preview (`GET /api/invitations/{token}`, the token is the
  secret, below, "Invites") take no `requireCaller` and no
  `x-consola-workspace`,
  since no page calls them through the client. A new one needs a reason as
  good, and the company suite's "every route" test has to name it
  (`OPEN_ROUTES`).
- **Changes are behind the origin check.** Company changes are authorised by
  the cookie, so they sit behind the front door's origin check (403
  `bad_origin`, below, "Workspaces"), like accounts' changes.

## Signing in

Better Auth signs people in (`adapters/auth/betterAuth.ts`), three ways, each of
which signs up too: the first sign-in with a verified address makes the
account. A person whose verified address is the same on two ways is one
account: Better Auth links a provider's account to the person's when the
provider says the address is verified.

- **Google**, always (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`), asking which
  account (`prompt=select_account`).
- **GitHub**, when its sign-in app is configured (`GITHUB_SIGN_IN_CLIENT_ID`,
  `GITHUB_SIGN_IN_CLIENT_SECRET`, both or neither, `config.githubSignIn`): a
  GitHub OAuth app of its own, never Consola's GitHub App, which connects
  repositories ("Connections"). GitHub's address counts as verified only as
  its `/user/emails` says.
- **A code sent by email**, when there is a mailer (`RESEND_API_KEY`,
  `EMAIL_FROM`; the suites' recording fake): Better Auth's email OTP plugin,
  six digits, kept hashed, working once, for ten minutes and three wrong tries
  (`signInMethods.ts`). Only its two routes are open
  (`EMAIL_CODE_PATHS`: `POST /api/auth/email-otp/send-verification-otp` and
  `POST /api/auth/sign-in/email-otp`); every other route the plugin brings
  (verifying an address, a password reset, changing an address) is closed, as
  the organisation plugin's are, and a code of any kind but `sign-in` sends
  nothing. The email's words are `signInCodeEmail`'s, through
  `sendSignInCode`. The plugin answers every send alike, so a send that fails
  is only reported, in a line naming neither the address nor the code.

**Who may join** (`joinRefusal`): a verified address, and during early access
one at a domain `ALLOWED_EMAIL_DOMAINS` lists (`config.allowedEmailDomains`,
lowercase, matched exactly; unset lets every verified address in). It is asked
before an account is made (`accountToCreate`) and before every new session
(`sessionRefusal`), so every way to sign in meets it, an account made before
the rule included. A refusal goes back as its code, `email_not_verified` or
`early_access_only`, which the web app words. Two more places hold the domain
alone, since nothing is verified yet or the session predates the rule:

- **No code goes to another domain.** A global `before` hook
  (`codesOnlyForAllowedDomains`) answers
  `POST /api/auth/email-otp/send-verification-otp` 403 `early_access_only`
  before a code is made. The plugin's own `sendVerificationOTP` cannot refuse:
  Better Auth swallows what it throws. The answer says what the deployment
  allows, never whether the address has an account.
- **An open session at another domain reaches nothing.** `currentSessionOf`
  reads such a session as none, so every route, company's included through
  `whoIsAsking`, answers 401 `signed_out` from the next request on, without
  deleting a row, and its cookie is not renewed. A session whose address stopped being verified stays, as
  invites expect (`judgeAcceptance`).

Every new account goes through `accountToCreate`: `joinRefusal` first, then its
name, `nameForNewAccount` (the provider's, or the one typed on the sign-up
form, cleaned and cut to 80 characters; with none, the address before the
`@`). `GET /api/sign-in/methods` (`offeredSignInMethods`) says which ways the
deployment offers, to anyone, signed in or not: it says what is set up, never
who has an account. The sign-in page marks "Last used" from a cookie Better
Auth's last-login-method plugin sets beside the session's once a sign-in
succeeds (`LAST_SIGN_IN_COOKIE`, `rememberedSignIn`): readable by the page (not
httpOnly), the session cookie's other attributes, 30 days, holding only the
way (`google`, `github` or `email`, `signInMethodOf`). Nothing of it is
written to the database, and signing out leaves it.

**The tokens a sign-in hands over are never kept.** Nothing in the app calls
Google or GitHub as the person, so `account` keeps none of their access,
refresh or ID tokens: the `account` hooks null all three on every write
(`NO_PROVIDER_TOKENS`). A kept token would work for anyone with a copy of the
database, and Google's ID token signs its person in here until it expires.
Better Auth's own routes that hand a session its tokens, refresh them or call
the provider with them are closed (`PROVIDER_TOKEN_PATHS`), so a stolen
session yields no provider token.

- A feature that needs to act as the person asks the provider for a token of
  its own, with its own scopes. It does not start keeping these.
- Migration `0020` cleared the tokens earlier builds kept. One written by an
  older build while a deploy rolls out still signs in, and the person's next
  sign-in clears it.

**A session in use outlives its 7 days.** Better Auth extends a session in
the database about once a day while it is used, and renews its cookie only on
the answer to the request that extended it. So every read of a session hands
on what it sets (`SessionReader`: `currentSessionOf`, `whoIsAskingOf`), and
the routes put each `Set-Cookie` line on their answer: accounts' through
`sessionOf`, company's through `requireCaller` and the GitHub callback
(`answerSetting`). A reader that dropped them would leave the browser's cookie
to run out 7 days after sign-in, however often the session is used. A read
with no live session sets nothing, not even the clearing of a dead cookie: an
answer to a request sent before a new sign-in would clear the new cookie. The
contract declares no `Set-Cookie`, as it declares no `x-request-id`: any
answer that read a session may carry one, and the edge passes it on as it
came.

**Whom the rate limit counts.** Better Auth limits sign-in per client address
(three tries every ten seconds), which it reads from `x-forwarded-for`, a
header any caller can write. So each request from a socket reaches Better Auth
with its connection's own address added at the header's right end, on the
request itself (`addClientAddress`, `adapters/http/clientAddress.ts`, over
`forwardedFor`). Never hand on a new `Request` instead: the server then cannot
clear a body nobody read, and ends a kept-open connection a proxy may have sent
another person's request on. Better Auth reads the header from that end, skips the trusted proxies
(`advanced.ipAddress.trustedProxies`) and takes the first address left:

- A caller that is no trusted proxy is the client, whatever it wrote.
- Trusted are the proxies on this machine (`LOOPBACK_PROXIES`: Vite's, in
  development) and those `TRUSTED_PROXIES` names (`config.trustedProxies`:
  addresses and ranges, never `/0`). Name every hop: one left out is taken for
  the client, so everybody behind it shares one limit.
- A trusted range must hold proxies alone, and be as narrow as it can, never
  an address a proxy sees callers from (a VPN's, a cluster's pods or nodes):
  Better Auth skips a trusted caller too and takes what that caller wrote. So
  each proxy must see real client addresses. In Kubernetes, that is
  `externalTrafficPolicy: Local` on the ingress's Service, or the load
  balancer's own equivalent; otherwise the ingress sees a node's address.
- A trusted proxy must add its caller's address to the header, or set the
  header to it. One that passes its caller's header on unchanged lets callers
  pick their address.
- With `API_HOST` not loopback, nothing but those proxies may be able to reach
  the API's port, nor any of them past the one before it.
- With every hop trusted (a browser on this machine, in development) or no
  address to the connection, a request has no client: all of those share one
  limit, and Better Auth says so once, in a warning.

A request made in process (a suite's `app.request`) has no socket, and its
header goes as it is. `auth.api` limits nothing and reads no address, so only
`handleAuth` needs this; a session's `ip_address` is written there too.

## Workspaces

A workspace is the top level people see, as in Notion: a company, a team, or
only you. In the database it is Better Auth's `organization` row, whose id is
the workspace id a company table carries, and a person is in it through a
`member` row; everything Consola says, its API included, says "workspace".
Anyone signed in can make one, belong to several and switch between them.

**The routes are Consola's own, not Better Auth's**, and they are accounts':

- `GET /api/me`: the person, and their session's active workspace with their
  role in it (`workspace`, null when there is none);
- `PUT /api/me/workspace` `{ workspaceId }`: makes one of the person's
  workspaces active (`setActiveWorkspace`); one they are not in is 404, like
  one that does not exist;
- `PUT /api/me/workspace/icon` `{ icon }`: sets the active workspace's icon,
  or takes it off (null) (`setWorkspaceIcon`). Only an owner or an admin may
  (`mayManageWorkspace`; anyone else is 403 `not_allowed`), read from the
  database, never the request. An icon is one of `WORKSPACE_ICONS`, the
  desktop app's own ids (`workspaceIcon.test.ts` reads its
  `shared/workspaceIcons.ts` and fails when the two differ), so a workspace
  known to both wears the same icon; anything else is 400 `icon_unknown`.
  It writes the icon alone, into Better Auth's `organization.logo`, which
  reads back as no icon when it holds anything else (`iconOf`);
- `GET /api/me/workspace/members`: the active workspace's members, each with
  their id, name, email, image and role, in the order they joined
  (`listActiveWorkspaceMembers`). Every member may list them: company data
  names people by id only (rule 2, above), so this is how the web app puts a
  name to them. No workspace open is 409 `no_active_workspace`;
  one the person is not in is 403 `not_a_member`. The answer also says what
  the caller may do (`canInvite`, `inviteRoles`, and per member `actions`), so
  the web app never reads a role (below, "Members");
- `PATCH /api/me/workspace/members/{personId}`, `DELETE` the same path and
  `POST /api/me/workspace/leave`: a member's role, their removal and leaving
  (below, "Members");
- the invites' routes, `/api/me/workspace/invitations…`, `/api/invitations/…`
  and `/api/me/invitations…` (below, "Invites");
- `GET /api/workspaces`: the person's workspaces, in the order they joined.
  Every workspace an answer names carries its `icon` and `canManage`, whether
  the person may change it (`mayManageWorkspace`), so the web app shows its
  controls by what the server says, never by reading the role;
- `POST /api/workspaces` `{ name, slug }`: makes one (`createWorkspace`), in
  the deployment's region (below, "Regions"). The creator is its owner and
  their session opens it. A request `checkNewWorkspace` refuses is 400 with
  every problem named; a slug any workspace has is 409 `slug_taken`. The
  workspace is born whole (below).

Better Auth owns sign-in and sessions and nothing else. Its organisation
plugin stays for its tables (`organization`, `member`, `invitation` and the
session's `active_organization_id`), and every route it brings is closed:
`closedPaths` reads them from the plugin itself and hands them to
`disabledPaths`, so a route a Better Auth upgrade adds is closed too. Why:

- the region stays `input: false`, so nothing Better Auth accepts can ever
  carry one. Its own create route would need `input: true`, which would open
  `organization/update` to it as well, guarded only by a hook;
- the rules are domain functions a use case calls, never a hook threaded
  through Better Auth's routes, its error shapes or its role checks;
- a workspace, its first member and its first team are written in one
  transaction (`WorkspaceStore.create`, below);
- one way to make, list or switch workspaces, so the web app and later
  clients never have two to choose from.

A member's role is one of `WORKSPACE_ROLES` (`owner`, `admin`, `member`, in
`shared/`), and the stores read back only a listed one (`roleOf`). A
person is in a workspace by making it, as its `owner` (`CREATOR_ROLE`), or by
accepting an invite ("Invites"): signing in joins nothing. Roles, removal,
leaving and invites are routes of Consola's own too, on Better Auth's
`member` and `invitation` tables, and keep the workspace's teams true to
`member` in the same transaction (below, "Members"). One row per person and
workspace (`member_organization_user_unique`). Better
Auth's `delete-user` route stays off (its default): deleting an account would
take its `member` rows with it, past that hook, so turning it on means taking
the person out of every team first. A new session starts in the workspace
`defaultActiveWorkspace` picks (the one last active, else the first joined,
else none). `SessionStore` writes the active workspace on the `session` row
itself, which is right only while Better Auth's cookie cache stays off: with
it on, a session would keep the workspace in its cookie, and "Who is asking"
would read a stale one.

A request that changes something (`POST`, `PUT`, `PATCH`, `DELETE`) must come
from the web app's origin (`PUBLIC_URL`), or it is 403 `bad_origin`, as Better
Auth requires of its own routes: the session cookie is SameSite=Lax, which
another site on the same host, any other localhost port, would still be sent.
The check is the front door's (`createFrontDoor`), for every route of both
parts. Two kinds of path are exempt (`ORIGIN_EXEMPT` in `compose.ts`, handed
to the front door as `originExempt`, where an entry ending in `/` names every
path under it and any other one exact path): everything under `/api/auth/`,
Better Auth's own routes, which check their own trusted origins
(`PUBLIC_URL`); GitHub's webhook deliveries,
`POST /api/github/webhooks`, which carry no cookie and no Origin, and whose
signature is what is checked ("Webhooks"); and every factory's Slack events,
under `/api/slack/events/` (`SLACK_EVENTS_PATH_PREFIX`), signed the same way
("Requests from Slack"); and the session gateway's check of its sockets,
`POST /api/gateway/sockets/check` (`GATEWAY_SOCKET_CHECK_PATH`), which carries
the gateway's secret and no cookie ("The session gateway"); and the relay's
resolve and calls, `POST /api/relay/resolve` and `POST /api/relay/calls`
(`RELAY_RESOLVE_PATH`, `RELAY_CALLS_PATH`), which carry the relay's secret
and no cookie ("The relay"); and every call of the shared pool's runners,
under `/api/runner/` (`RUNNER_PATH_PREFIX`), which carry a pool token and no
cookie ("The runner pool"). `src/accountsApp.test.ts` pins
accounts' route list, so a new route is added there on purpose.

## A workspace is born whole

- **One transaction.** `POST /api/workspaces` writes the `organization` row,
  its owner's `member` row, the workspace's first team and the owner's place
  in that team, in one transaction. Accounts' `WorkspaceStore.create`
  (`createWorkspaceStore(db, { onCreated })`) writes the first two and calls
  its `onCreated` hook inside the same transaction, with the new workspace's
  id and its owner's. The ring sets the hook to `company`'s `openWorkspace`
  (`company/adapters/persistence/teams.ts`), which makes the first team and
  puts the owner in it, and changes nothing when it runs twice. A hook that
  throws rolls the whole workspace back, so no `organization` row is ever left
  without its owner, its first team and the owner's place in it.
- **Nothing waits for a workspace.** Company content is in the same database,
  so there is no copy of the workspace to wait for, and no route answers that
  a workspace is pending.
- **Team membership is kept honest in code**, since no foreign key reaches
  `member` (rule 2): adding a person to a team first asks the
  `MembershipReader` whether they are in the workspace (409
  `not_a_workspace_member` if not). `team_member` keeps its foreign key to
  `team`.
- **Adding and removing members** use the same kind of hook, in the same
  transaction as their change to `member` (below, "Members"): joining puts
  the person in the workspace's first team, and leaving takes them out of
  every team. A role change keeps the teams a member is in, so a person taken
  out of the first team is not put back by one.

## Preferences

A person's own settings, kept on their account rather than in any workspace,
so they are the same in every workspace and every browser the person signs in
on. Today that is their theme, which the web app's Settings › Appearance
chooses (`apps/cloud-web/AGENTS.md`, "Appearance").

- **The routes** are `GET /api/me/preferences` (the person's settings, or
  `DEFAULT_PREFERENCES` for someone who never chose: `{ theme: 'system' }`)
  and `PUT /api/me/preferences/theme` (`{ theme }`, one of `THEMES`:
  `system`, `light`, `dark`, the desktop app's ids; anything else is 400
  `theme_unknown`, a body of the wrong shape 400 `invalid_request`). Both need
  a session and nothing else: they name no workspace and take no
  `x-consola-workspace`, so a session with no workspace open has them, and a
  page another tab switched changes them alike. The change sits behind the
  origin check (403 `bad_origin`), as every change does.
- **One row per person who chose** (`person_preference`, an accounts table:
  `user_id` as its key, into `user` with a cascade, so it goes with the
  account), written only when they choose; someone with no row has the
  defaults. A theme read back that is not one of `THEMES` (written by a build
  that knew another) reads as the default, never an answer the contract
  refuses.
- **A new setting** joins `Preferences` (domain, contract and the table), with
  a route of its own beside the theme's, so a change sends one field and
  never overwrites another browser's change to a different one.

## Members

Accounts' stores call the ring's hooks inside the transaction that changes
`member` or `invitation`, each on accounts' own transaction, which `company`'s
functions use as theirs (`inCompany`, `src/persistence/database.ts`). A hook
that throws undoes the whole change.

- `onCreated` (`WorkspaceStore.create`): `openWorkspace`, the workspace is
  born whole (above).
- `onLeft` (`MembershipWrites`, a removal or someone leaving; the same transaction also cancels the pending invites to their address in that workspace, calling `onInvitationClosed` for each, so an invite made in the gap before they joined cannot bring them back): `leaveWorkspace`
  takes the person out of every team there, drops their Slack links there, and
  forgets their sign-ins to its MCP connections (`forgetSignInsOf`; below,
  "Signing in to an MCP server"). The ring keeps what went (`compose.ts`'s
  `forgotten`) and revokes its tokens once the removal stands (`departures`).
- `onInvited` (`InvitationStore.create`): `holdInvitationTeams` holds the
  teams the invite joins them to (`invitation_team`, company's table, with its
  `workspace_id`). A team the workspace does not have makes the hook answer so,
  and the invite is rolled back (400 `team_unknown`).
- `onJoined` (`InvitationStore.accept`): `joinWorkspace` first clears any
  place or link left from an earlier stay, then puts the person in the first
  team and in every team the invite held, and lets go of the holds.
- `onInvitationClosed` (revoke, decline, and an accept by someone who is a
  member already): `dropInvitationTeams` lets go of the holds, so no team
  shows an invite nobody can accept.

The rules are `domain/memberRules.ts`, and the answers carry them so a page
shows controls by what the API says: an owner may give or invite as any role,
an admin as `admin` or `member` and may act on anyone but an owner, a member
may do none of it. The last owner can neither be demoted, removed nor leave
(409 `last_owner`).

- **The routes** are `PATCH` and `DELETE /api/me/workspace/members/{personId}`
  and `POST /api/me/workspace/leave`. Nobody removes themselves: they leave.
  Removal and leaving end the person's cloud sessions in the workspace too
  (`company`'s `cloudSessions`), and a removal stands when those cannot be
  ended: the failure is logged and not retried, so the sessions may keep
  running until they end on their own.
- **The writes lock, then judge.** `MembershipWrites` locks the workspace's
  owner rows, the target's and the asker's (`FOR UPDATE … ORDER BY id`, in id
  order so two changes never wait on each other in a circle), then judges the
  last-owner rule and the permission again on the locked rows, never on what
  the use case read before: a change that waited reads the rows as the other
  left them. Accepting locks the invitation row and share-locks the sender's
  and the person's `member` rows in the same id order.
- **Accounts routes that act on the active workspace** check
  `x-consola-workspace` as company's do (409 `workspace_switched`;
  `WORKSPACE_HEADER` lives in `src/shared/`). The ones that cannot, because
  the person is not in the workspace yet, say so (accepting and declining an
  invite, `GET /api/me/invitations`).
- **Concurrency is tested on PGlite**, which runs one transaction at a time,
  so these locks are right by reading, not by a test of two connections. Only
  an MCP sign-in's locks have a real-Postgres test ("Tests").

## Invites

An invite is a Better Auth `invitation` row (`email`, `role`, `status`,
`expires_at`, `inviter_id`) with this app's own columns beside it: the token's
hash, the last email's status and `invitation_send`, the log of emails sent.
The use cases are `accounts/application/invitations.ts`, the store
`adapters/persistence/invitationStore.ts`.

- **Who may.** An owner invites as any role, an admin as `admin` or `member`,
  a member not at all (`mayInviteAs`; 403 `not_allowed`). Resending, making a
  new link and revoking are `mayManageInvitation`: an owner for any invite, an
  admin for any but an owner's. The list (`GET …/invitations`, owners and
  admins) says `canManage` per invite. An invite may name teams (`teamIds`, at
  most 50) the person joins with it.
- **The token.** 32 random bytes, base64url (`inviteTokens.ts`); only its
  SHA-256 is stored, so the link cannot be read back: a new one is made by
  resending or `POST …/link`, and the earlier one stops working. The link is
  `<PUBLIC_URL>/#/invite/<token>`. The preview `GET /api/invitations/{token}`
  is open (a session is optional and no header is taken; it is in the company
  suite's `OPEN_ROUTES`): with a session, the answer also says whether the
  invite is for the person signed in (`forYou`). The token is the secret, and it shows a masked address (`maskEmail`) and never
  the invite's id. The token travels in that URL's path, so it appears in the
  access logs of any proxy in front of the API.
- **States.** The API says `pending`, `accepted`, `declined`, `revoked`,
  `expired` or `sender_cannot_grant`; the database keeps Better Auth's
  `pending`, `accepted`, `rejected` and `canceled`. `invitationState` reads
  the stored status first, then the expiry (seven days from the send), then
  whether the sender is still in the workspace with a role that may invite as
  the invite's: otherwise `sender_cannot_grant`, until someone resends it.
- **Accepting**, by link or by id (`POST /api/invitations/{token}/accept`,
  `POST /api/me/invitations/{invitationId}/accept`), judges in this order
  (`judgeAcceptance`): the person's address is verified and is the invited one,
  whatever its case (403 `invitation_for_another_email`); they are a member
  already and the invite is pending or accepted (the same answer as a first
  accept, 200: a pending one is used up); any other state is 410
  `invitation_closed`, with its state, as it is for a person who is not a member
  and whose invite is not pending (one who accepted and was removed since stays
  out on the same link); then they join, with the
  invite's role, and their session opens the workspace. The sender's standing
  is the fourth check, inside the state. Declining takes the first and third.
  `GET /api/me/invitations` lists the pending invites to the person's
  verified address, leaving out expired ones and ones whose sender cannot
  grant.
- **Limits and the send log.** With a mailer, at most 50 emails per sender
  (across workspaces), 50 per workspace and 3 per address in a workspace in 24
  hours; without one nothing is sent and only the limit of 200 pending invites
  per workspace holds. Each is 429 `invite_limit`. An address is
  at most 254 characters. A send is reserved inside the transaction of the
  change (`emailsLeft`) under `pg_advisory_xact_lock`, the sender's and then
  the workspace's, always in that order, and logged there; revoked invites
  count, and a failed send counts too, so inviting again and again never sends
  more. A resend gives the person as its sender and an expired invite a new
  week.
- **The mailer.** `RESEND_API_KEY` and `EMAIL_FROM`, both or neither
  (`config.ts` refuses one without the other). With both, `composeApi` builds
  the Resend mailer, which sends with `fetch`, times out and answers only
  `sent` or `failed`, and logs nothing of the message. With neither, no email
  goes: an invite is made, its link handed back, and its `emailStatus` is
  `off`. A new link (`…/link`) also sets `off`, since nobody was emailed it.
  No test reaches Resend: the suites hand `composeApi` a recording fake.
  Names in the subject are cut to 40 characters (`invitationEmail.ts`).

## Regions

Every workspace (the `organization` row) has a `region`, one of `REGIONS`
(`eu`, `us`, in `shared/`). The app runs in one region, the deployment's
`REGION` (`eu` when unset), and every new workspace takes it: the composition
hands `config.region` to `createWorkspace`, and `POST /api/workspaces` takes
no region. Nothing changes it afterwards:

- `WorkspaceStore.create` writes it only when it makes the row, and every
  store reads back only a listed region (`regionOf`);
- no route moves a workspace: Consola's routes make and switch, and set an
  icon, which writes `logo` alone; Better Auth's are closed. Its organisation
  plugin also declares the region with `input: false`, so nothing it would
  accept carries one;
- a new route or hook that writes `organization` must leave `region` alone,
  and `src/accountsApp.test.ts` checks that no route moves it.

The region stays on the record so that a workspace can later move to a
deployment in its own region as a data move. Moving data between regions, a
second region and an edge router are not built.

## The contract

`openapi.json`, at the app's root, is the API's contract. It is generated from
the composed app by `src/openapi.test.ts`
(`pnpm --filter @consola/cloud-api openapi:generate`), which fails while it is
stale. The web app's types are generated from it (`cloud-web`'s
`api:generate`), which reads it as a file, so a change here reaches the web
app through that file, and CI checks the web app with every change to this app
(`.github/scripts/ci-scope.mjs`).

- **Each part declares its own routes**, in its `adapters/http/contract.ts`
  (GitHub's in `company/adapters/http/gitHubContract.ts`), with
  `@hono/zod-openapi`'s `createRoute`, and registers them with `app.openapi`
  on the app it is handed (`registerAccountRoutes`, `registerCompanyRoutes`,
  `registerGitHubRoutes`), never with `app.get` or `app.post`. Each lists its
  routes (`ACCOUNT_ROUTES`, `COMPANY_ROUTES`, `GITHUB_ROUTES`), and `ROUTES`
  joins them, with the ring's health route. A route is added to its part's
  contract first, then implemented and listed.
- **Every status a route can answer is declared, with its body.** TypeScript
  refuses a handler answer the route does not declare, a missing field or a
  wrong literal, but not an extra field. That one the HTTP suites catch: they
  read every answer with the schema its route declares for its status
  (`answerOf`), and answers are strict objects (`z.strictObject`).
- **The app serves nothing the contract does not declare.**
  `openapi.test.ts` compares what the composed app serves with `ROUTES`, so a
  route registered with `app.get` and the like, or with `app.openapi` but left
  out of its part's list, fails it. `OUTSIDE_THE_CONTRACT` names the only
  exceptions, each with its reason: Better Auth's `/api/auth/*` and the
  origin check's middleware. Adding to it needs a reason as good.
- **A request schema checks shape, never rules.** It is never stricter than
  the domain rule behind it (`z.object`), and a route whose rules name
  problems hands a body of the wrong shape to them in its hook
  (`POST /api/workspaces` calls `checkNewWorkspace`), so every problem is
  still named. The one strict request body is a cloud session's start
  (`NewCloudSession`), because its rule is exactly `{ repository, harness }`
  (`readStartRequest`), so the schema is no stricter than the rule. The
  runner's routes take open bodies (`z.looseObject`, a message they carry an
  open object) and read the query as sent, so `@consola/runner-protocol`'s
  readers, which refuse a field they do not name, see every field. Any other
  wrong shape is 400 `invalid_request` (the front door's `defaultHook`), never
  the validator's own answer.
- **A body that is not JSON is refused before any route sees it**: 400
  `invalid_request` if it does not parse, 415 `unsupported_media_type` without
  a JSON content type (the front door's `onError`, since the validator throws
  before any hook). A session check runs before the body is read (route
  `middleware`), so a signed-out request is 401 whatever it sends.
- **The caller check's answers** (401 `signed_out`, 400 `invalid_request`,
  409 `no_active_workspace` and `workspace_switched`, 403 `not_a_member`) are
  declared once (`callerFailures`) and spread into every route behind
  `requireCaller`. A route of company's that changes something (POST, PUT,
  PATCH, DELETE) spreads `changeFailures` instead: the same, with the front
  door's 403 `bad_origin` in one union with `not_a_member`; a read never
  declares `bad_origin`. A route that answers one of those statuses itself (a
  409 `name_taken`, a 403 `not_allowed`) declares it after the spread, as one
  union with the caller's, since a status holds one answer.
- **A schema used both alone and nullable is a union at the nullable use**
  (`z.union([Named, z.null()])`): `.nullable()` on a named schema makes every
  use of the name nullable. `openapi.test.ts` checks no named schema is.

## Connections

A workspace connects GitHub by installing Consola's one GitHub App (decided
2026-11-21) on a GitHub account or organisation. Every member
sees what is connected; owners and admins connect and disconnect
(`mayManageConnections`, on `caller.role`). The app's four settings are
optional together (`config.ts`, `readGitHubApp`): with none set, `github` is
null, the routes say so, and the service still starts. Every route below is in
the contract (`gitHubContract.ts`: `getConnections`, `postGitHubInstall`,
`getGitHubCallback`, `getGitHubChoice`, `postGitHubChoice`,
`deleteGitHubInstallation`), the callback too: it answers only a redirect, and
`CALLBACK_RESULT` (`gitHub.ts`) names each way a Connect ends as the contract
lists them (`GITHUB_CALLBACK_RESULTS`). Connections, Install, the choice and
Disconnect take `requireCaller` (`callerFailures` for the reads,
`changeFailures` for the changes); the callback takes neither, and reads the
person and the active workspace through `whoIsAsking`.

**Why a Connect starts with GitHub's sign-in.** GitHub sends a person
back from its install page only after a new installation. On an account that
has the app already, the install page is that installation's Configure page,
and saving there sends no one back: GitHub redirects after an installation is
changed only to a Setup URL with "Redirect on update" ticked, and an app that
requests user authorization during installation, as Consola's must (the code
is how Consola checks the person against GitHub), cannot have a Setup URL
([GitHub Docs: About the setup URL](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/about-the-setup-url)).
GitHub's sign-in authorization for the app
(`https://github.com/login/oauth/authorize?client_id=…&state=…`, no
`redirect_uri`, so the app's callback URL) always sends the person back, with a
code and no `installation_id`. So a Connect starts there, and the install page
is where it goes next when the person has no installation to connect.

- `GET /api/connections`: the active workspace's installations, each with its
  account, when it was connected, its settings page on GitHub (`settingsUrl`)
  and its repositories as GitHub says now (`listed`, `gone` or
  `unavailable`), plus `canManage` and whether the app is `configured`. The
  repositories are asked of GitHub (an installation token for metadata read,
  kept in memory until five minutes before it expires) and never stored. An
  answer is reused for a minute, so a member reloading the page cannot spend
  the installation's rate limit, and dropped at once, with the token, when
  GitHub reports a change to the installation: a signed `installation` or
  `installation_repositories` delivery (any action) makes the GitHub App
  forget both (`GitHubApp.forgetInstallation`, below, "Webhooks"), so the
  next read lists what GitHub says now, with a new token.
  What an installation has been granted is read the same way
  (`GitHubApp.installationPermissions`: `GET /app/installations/{id}` as the
  app, kept a minute in a map of its own, dropped by `forgetInstallation`).
  It is `gone` for a 404 or a `suspended_at`, `unavailable` for any other
  answer (every 403 and 429 included: GitHub documents only 200 and 404 for
  that route) or a body Consola does not know, and neither is kept. A mint
  of an installation token reads a 403 as `gone` only when its body's
  `message` says the installation is suspended (the body is read bounded and
  never logged); a bare 403, such as a secondary rate limit, is `unavailable`. An owner
  accepting a new permission sends `installation` `new_permissions_accepted`,
  which `changesInstallation` already takes. Connections reads it beside the
  repositories, and each installation says whether its owner accepted
  Consola's Workflows permission (`workflows`, `workflowsAcceptance`):
  `accepted` where GitHub lists `workflows` at `write`, by the rule a
  session's token asks for it by (`grants`), so the page and the mint never
  disagree; `pending` where it does not, so session tokens are minted without
  it; `unknown` where the permissions were not read (`gone`, `unavailable`,
  or no app on this server).
- `POST /api/connections/github/install`: where a Connect goes,
  `{ url, installUrl }`, both carrying one signed state (below): `url` is
  GitHub's sign-in for the app, where Connect starts, and `installUrl` the
  app's install page, for installing it on another account. Members get 403
  `not_allowed`; an unconfigured app is 503 `github_not_configured`.
- `GET /api/github/callback`: the app's callback URL, where GitHub sends the
  person back (with "Request user authorization (OAuth) during installation"
  on), from signing in or from installing. It redirects to
  `<PUBLIC_URL>/?github=<result>#/settings/connections`, where `<result>` is
  `finishGitHubInstall`'s outcome in snake case (`connected`, `taken`,
  `not_installer`, …) or `signed_out`; to
  `<PUBLIC_URL>/?github=choose&choice=<a signed choice>#/settings/connections`
  when the person signed in and has installations to choose from; to
  `?github=taken_elsewhere&choice=<a signed choice>` when every installation
  they administer is held by another workspace; or on to the app's install
  page, with a fresh state, when they have none. The web app's
  Settings, on its Connections page, reads `github` and `choice` once and
  clears them. That address is the web app's (`CONNECTIONS_PAGE` in
  `gitHub.ts`), so the two change together.
- `GET /api/connections/github/choice?choice=<the signed choice>`: the
  installations the choice names (`{ candidates }`, each its id, its account
  and `heldElsewhere`).
- `POST /api/connections/github/choice` `{ choice, installationId }`: connects
  one of them, 200 `{ result: 'connected' }` (or `already_connected`).
- `DELETE /api/connections/github/installations/{installationId}`: removes the
  workspace's record. The app stays installed on GitHub until someone
  uninstalls it there. One the workspace does not hold, another's included,
  is 404 `installation_not_found`.

What a callback checks, in the order `finishGitHubInstall` checks it, each
before anything trusts the redirect:

1. **The state is this session's own.** `startGitHubInstall` signs the
   workspace, the person and the session with HMAC-SHA256 under a key derived
   from `BETTER_AUTH_SECRET` (HKDF, for this purpose only), for
   `INSTALL_STATE_LIFETIME_SECONDS`. A state from another session, another
   person's above all, is `bad-state`, and the code is never spent: a link
   someone else made cannot connect a workspace through you.
2. **The person is still an owner or admin** of the workspace the Connect was
   for, read through the `MembershipReader`. That workspace is the one
   recorded, whatever the session has active by then.

Back from installing the app, the redirect names the installation
(`installation_id`), and the callback records it:

3. **GitHub says this person administers the installation's account.** The
   `installation_id` in the redirect can be forged, so the one-time `code` is
   exchanged for the person's GitHub token, which is revoked once read and
   never stored or logged. `GET /user/installations` must list that id, and
   that alone is not enough: it lists an installation for anyone who can read
   one of its repositories, every member of an organisation included. So
   `checkInstaller` also needs the person to own the account: an active
   `admin` of the organisation (`GET /user/memberships/orgs/{org}`, which
   needs the app's Members organisation permission, read), or, for a
   personal installation, the person it is on (`GET /user`). Otherwise it is
   `not-account-admin`.
4. **No other workspace holds it.** `github_installation` is keyed by the
   installation id, so a second workspace's claim is `taken`, even at the
   same moment.

Back from signing in, the redirect names no installation, and the callback
offers the ones the person may connect (`chooseOrInstall`):

3. **GitHub lists what the person administers.** The code is exchanged and the
   token revoked as above, and `installationsOf` lists every installation of
   the app the person reaches (`GET /user/installations`), with their
   membership of each organisation. `administeredInstallations` keeps those
   `checkInstaller` lets them connect, by the very rule a fresh install has.
4. **Who holds them** (`InstallationStore.holderOf`). Those this workspace
   holds already are left out: Connections shows them connected. Those
   another workspace holds stay, marked `heldElsewhere`, a boolean that never
   says which workspace.
5. **Where it goes** (`choiceOutcome`). With one no workspace holds: a choice
   (`choose`). With only ones another workspace holds: `taken_elsewhere`, with
   a choice naming them, so the page says which accounts are connected
   elsewhere and offers to install the app on another account, rather than
   sending the person to an install page that would show those installations'
   Configure pages and never send them back. With none at all: the app's
   install page with a fresh state, and a fresh install comes back as above.
   The choice (`InstallChoice`, `newInstallChoice`) holds the workspace, the
   person, the session, until when (`INSTALL_CHOICE_LIFETIME_SECONDS`, five
   minutes), and each candidate's installation id, account (id, login and
   type) and `heldElsewhere`, the free ones first, at most
   `MAX_INSTALL_CANDIDATES` (20, each group in GitHub's order), never a GitHub
   token and never another workspace's id. It is signed with HMAC-SHA256
   under a key of its own, derived from `BETTER_AUTH_SECRET` for another HKDF
   purpose than the state's (`installChoiceSigner.ts`; both on
   `createSignedTokens`, `signedTokens.ts`), so a state is never read as a
   choice, nor a choice as a state.

The page reads the choice's candidates (`readGitHubChoice`) and sends back the
one the person picks (`connectChosenInstallation`), which checks, in order,
everything that can change since it was signed: the choice is this session's
own (400 `bad_choice` for one Consola did not sign, another session's or
another person's), in time (410 `choice_expired`) and for the workspace the
session has active now (409 `choice_for_another_workspace`,
`checkInstallChoice`); the installation is one of its candidates (400
`not_a_candidate`, `candidateOf`); the person is still an owner or admin, by
`caller.role` at this request (403 `not_allowed`); and no other workspace
holds it (409 `installation_taken`), asked of the store, never of the choice:
one the choice marked held elsewhere is refused while it still is, and
connects once that workspace lets it go. It writes the same `github_installation`
row a fresh install writes. The read checks the choice and the role too. The
choice is kept nowhere: each call checks it whole, so choosing again is
`already_connected`, and nothing but the row is stored.

A connected installation is a row of `github_installation`: its
`workspace_id`, the installation, the GitHub account it is on, who connected
it (`connected_by`, the person's id, with no foreign key) and when. The
repositories it covers are not kept: GitHub is asked for them each time. No
token, code, client secret or key is ever logged: a failed call logs what it
was and GitHub's status, at `warn`, and a call GitHub never answered its cause
as `err`.

## Webhooks

The GitHub App's webhooks reach `POST /api/github/webhooks`
(`postGitHubWebhook` in `gitHubContract.ts`, `adapters/http/webhooks.ts`). In
development a Cloudflare tunnel brings them to this machine (decided
2026-11-22; `README.md`, "Receive GitHub's webhooks"). Nothing is deployed.

- **In the contract, not outside it.** GitHub is the only caller, and it
  calls through no generated client, but every answer the route gives is
  Consola's own, so it is declared, typed and checked like any other route,
  as the callback is. The request is declared only in words (`description`):
  a body or header schema would make the library parse them before the
  signature is checked.
- **The signature comes first.** `GITHUB_WEBHOOK_SECRET` is optional, at
  least 32 characters, and never logged; with none set, every delivery is 503
  `webhooks_not_configured`. A body over `GITHUB_PAYLOAD_MAX_BYTES` (GitHub's
  own cap) is 413 `too_large` before it is read. Then `receiveGitHubWebhook`
  checks `X-Hub-Signature-256`, the HMAC-SHA256 of the body's bytes as they
  arrived, compared in constant time (`timingSafeEqual`,
  `webhookSignatures.ts`), before it reads a header or parses the body:
  unsigned, mis-signed or changed is 401 `bad_signature`. GitHub's SHA-1
  `X-Hub-Signature` is never read.
- **Then, in order:** the headers and the body (400 `invalid_delivery`: no
  `X-GitHub-Event` or `X-GitHub-Delivery`, ones GitHub does not write, or a
  body that is no JSON object); GitHub's `ping`, answered 200
  `{ result: 'pong' }` and recorded nowhere; the installation the payload names (`installationOfEvent`),
  which, for an event that says it changed (`changesInstallation`:
  `installation` or `installation_repositories`, any action), the GitHub App
  forgets at once (`forgetInstallation`: its listed repositories, its
  permissions and its token), whether or not a workspace holds it and before anything is
  recorded; and the workspace that holds it (`InstallationStore.holderOf`), where an
  event through none, or through one no workspace holds (installed on GitHub
  but never connected, or disconnected), is dropped and logged, 422
  `no_installation` or `unknown_installation`; then the record.
- **Recorded once.** `GitHubEventStore.record` keys each event by its
  workspace and `X-GitHub-Delivery`, and inserts on conflict doing nothing. An
  event recorded now is 201 `{ result: 'recorded' }`. A delivery recorded
  before (GitHub's Redeliver
  after a success, or a captured delivery replayed) changes nothing and is 409
  `duplicate_delivery`. A database that does not answer is 503 `unavailable`,
  and GitHub's Redeliver, which keeps the delivery's id, sends it again.
  GitHub signs the body only, not its headers, so a captured body replayed
  under a new delivery id would check; TLS on the tunnel is what keeps a
  delivery from being captured.
- **What is kept.** `github_event`, keyed by `workspace_id` and GitHub's
  `delivery_id`: the event's name, the installation, the payload as GitHub
  sent it and when it was received. The payload is GitHub's JSON as text, not
  `json` or `jsonb`: both refuse a `\u0000` escape, which a pull request's body
  or a comment can hold. What an event says is the company's content, kept for
  the workspace's runners and triggers. Every event is kept
  for now; how long is for them to decide.
- **A first recording starts agent runs.** For an event recorded now, and only
  then, the use case calls `startAgentRunsFor` (below, "Agent runs"). Whatever
  happens there never changes the answer.
- **What is logged** is one line per delivery (`webhookLine`): ids, the
  event's name, the installation, the workspace and the outcome, and the
  store's error as `err` when the database did not answer. A delivery's id
  and event are logged only once its signature checks. Never the body, a
  signature or the secret.

## GitHub tokens

The app holds the GitHub App's key, so it alone mints installation tokens,
and each one is narrowed to the repositories and permissions it is needed for
(decided 2026-11-21). The work a token is for (a factory pulled from a
repository or saved to one, or a run) asks
through an in-app use case, `mintGitHubToken(ports, { workspaceId,
installationId, purpose, repositoryIds })`, where `installationId` is the
installation the workspace holds, by its id on GitHub, and `ports` the
token-mint store, the GitHub App, the clock and a log. No route mints a
token. Its callers are agent plugins, for `plugin-read` (below, "Plugins"),
and a session's token (below).

**A session's token** (`sessionGitTokens.ts`). A cloud session works in one
repository, so its token is one `session` token for it. The lease pins the
repository by its GitHub ids (`pinRepository`: the installation and the
repository, found in the workspace's own installations' listings, in any
case) at the first mint, so a rename on GitHub still renews. `mintSessionToken`
asks for workflows only where the installation accepted them, and says whether
the token has them (`workflows`). Its order: this server has the app
(`not-configured`); the workspace holds the pinned installation, read from
`github_installation` before GitHub is asked anything, so another workspace's
id never reaches it (`installation-not-found`); GitHub's permissions for the
installation (`installation-gone` only when GitHub said 404 or suspended,
never for a rate limit, which is `unavailable`); then `mintGitHubToken`,
whose outcomes map to `minted`, `refused` with its reason (`invalid` is
`refused` too), or `unavailable`. `coveredRepositories` lists what the installations cover now:
a listing GitHub no longer has is skipped, and one that is unavailable makes
the whole answer unavailable, since a partial list would refuse a start it
should not. The shared pool's start facts read `coveredRepositories`, and a
runner's claim and renewal pin and mint (`runnerClaims.ts`; below, "The
runner pool"; Cloud · Design: Shared runner pools, "Credentials come with
each start: the git token").

**Proposed**, not yet confirmed:

- **The purposes fix the permissions** (`TOKEN_PURPOSES`): `review-run`,
  contents read and pull requests write, for at most 10 repositories;
  `factory-pull`, contents read, `factory-save`, contents write, and
  `plugin-read`, contents read, each for exactly one. A request names a
  purpose, never permissions. Pulling a factory or reading a plugin gets a
  read-only token: only saving writes. `session` (a cloud
  session's work, one repository) gets contents and pull requests write, and
  workflows write where the installation accepted it: its `optional` list is
  asked for only where the request's `granted` (the installation's permissions
  as GitHub lists them, read with `grants`) holds it at that level, else it is
  left out and `scopeFor` names it in `withheld`. The mint record keeps what
  GitHub granted, so a token without workflows is "as asked". A cloud
  session of the shared pool gets one at its runner's claim and again before
  it runs out (Cloud · Design: Shared runner pools).
- **What is checked, in order, before anything is minted:** the purpose's
  rules: at least one repository, never a whole installation, no more than it
  allows, none twice (`invalid`, every problem named); the installation is one
  the workspace holds, read from `github_installation`, so one workspace never
  gets a token for another's installation (`installation-not-found`); this
  server has the app (`not-configured`); GitHub still has the installation
  (`installation-gone`); and the installation covers every repository, as
  GitHub lists it (the list `GET /api/connections` reads, reused for a
  minute) (`not-covered`, naming each by id).
- **GitHub's answer is checked too.** The mint asks for `repository_ids` and
  `permissions` (`mintToken`), and a token is handed out only when GitHub
  says it carries exactly those repositories and permissions, plus metadata
  read (`grantedAsAsked`). Anything else is revoked (`DELETE
  /installation/token`), logged in one line by its ids alone (the workspace,
  the installation and the purpose; never the token or a repository's name),
  and refused (`not-as-asked`). GitHub refusing the
  scope (422: a permission the app lacks, or a repository it stopped
  covering) is `refused`. Each token is a new one: never kept, never reused,
  never the one the repositories are listed with. The one exception is a
  session's token, once handed out: its lease keeps it sealed, so the same
  runner's claim made again at the same lease number is answered it rather
  than a token minted again ("The runner pool", "The claim"). The use case
  itself still mints a new one each time it is asked.
- **Every token handed out is recorded first** (`github_token_mint`): its
  `workspace_id`, the installation, the purpose, the repositories by their
  GitHub ids, the permissions, and when it was minted and expires; never the
  token, and never a repository's name. One that cannot be recorded is
  revoked, and the request fails. There is no foreign key: a record outlives
  the installation and the workspace it speaks of.
- **Checked against GitHub** on 2026-11-22 with the development app: a token
  narrowed to one repository read it (200) and got 404 for another private
  repository of the same installation, listed one repository, could not write
  with read (403), and was 401 once revoked; a repository of another
  installation was 422. `src/gitHubApp.test.ts` replays those answers,
  through the use case.
- **What this does not do yet.** The use case says nothing of who or what
  asked (a person, a factory, a run): that stays with the work that asks.

## Teams

A workspace's teams are company content, because their names are the
company's information (decided 2026-11-21: teams own factories; a new
workspace starts with one team; no team-level roles). Better Auth's teams are
not used: they would put company content in accounts' tables. The rules are in
`domain/team.ts`, the use cases in `application/teams.ts`, the store in
`adapters/persistence/teams.ts` and the routes in `adapters/http/teams.ts`,
all under `company/`.

- **Two tables**, each with its `workspace_id`: `team` (`team_id`, which the
  app gives it, `name`, `is_first`) and `team_member` (`team_id`,
  `person_id`, `added_at`). A team member's row points at its team through
  both ids, so a place is always in a team of its own workspace. `person_id`
  is the person's id, with no foreign key (rule 2): only a member of the
  workspace is put in one of its teams (below), and a member who leaves
  or is removed leaves every team in the same transaction ("Members").
- **The first team.** Every workspace has exactly one (`team_first_unique`),
  called `FIRST_TEAM_NAME` (`General`) until someone renames it. It is made
  with the workspace, in the same transaction, by `openWorkspace`, with the
  owner in it. It can be renamed, and its members taken out, but it is never
  deleted (409 `first_team`), so every factory always has a team to belong
  to.
- **Names** are trimmed, 1 to `TEAM_NAME_MAX` characters with no control
  character (`checkTeamName`, every problem at once as 400 `invalid_team`),
  and unique in the workspace whatever their case (`team_name_unique`, on
  `lower(name)`; 409 `name_taken`).
- **Who may do what** (`mayManageTeams`): owners and admins make, rename and
  delete teams and choose their members, and see every team; a member sees
  only the teams they are in, and is refused any change (403 `not_allowed`).
  The list says which (`canManage`), so the web app shows controls by the
  answer, never by the role.
- **The role a caller acts with** is `caller.role`, read from `member` for
  this request (`mayManageTeams`, `teamsSeenBy`), so someone demoted or
  removed is refused from their next request on.
- **A team lists only the workspace's members now.** A place outlives a person
  who leaves the workspace until something takes them out of every team, so
  every answer drops the places of people the `MembershipReader` no longer
  lists (`memberIds`, `withCurrentMembers`), in the order they joined.
- **The order of the checks** is the same in every change: the caller's role
  (a member is refused without anything being read), then the name, then what
  the store finds. A team id is looked up in the caller's workspace alone, so
  another workspace's team is 404 `team_not_found`, never changed.
- **Members** are added by their id, `PUT
  /api/teams/{teamId}/members/{personId}`, and only if the
  `MembershipReader` says they are in the workspace (409
  `not_a_workspace_member`); adding someone already in the team, or taking out
  someone not in it (`DELETE`), changes nothing.
- **A team that owns a factory** is not deleted (409 `owns_factories`), below
  ("Factories").

## Factories

A workspace's factories are company content, with their files (decided
2026-11-22: a factory's definition is saved in Consola's backend, or pulled
from a git repo). The rules are in `domain/factory.ts`, the use cases in
`application/factories.ts`, the store in `adapters/persistence/factories.ts`
and the routes in `adapters/http/factories.ts`, all under `company/`.

- **Three tables**, each with its `workspace_id`: `factory` (`factory_id`,
  which the app gives it, `name`, `team_id`, `source`, `latest_version`),
  `factory_version` (`version`, `saved_by_person_id`, `saved_at`) and
  `factory_file` (`path`, `content`), a row per file of a version. A factory
  points at its team through both ids, so its team is always one of its own
  workspace, and a version points at its factory, and a file at its version,
  the same way.
- **Stars are each person's own** (`factory_star`: `workspace_id`,
  `person_id`, `factory_id`, `starred_at`, gone with its factory). A person
  stars a factory they see, `PUT /api/factories/{factoryId}/star`, and takes
  the star off with `DELETE` the same path, each 204 and safe to send again
  (a second star keeps the first `starred_at`); a factory they do not see is
  404 `factory_not_found`, and nothing is written. Every factory an answer
  holds (the list, one factory, a made or changed one) carries `starredAt`,
  the caller's own, or null (`withStar`, the store's `starredBy`). A star
  outlives its person's sight of the factory: it is kept, read only beside
  the factories they see now, and shows again if they see it again. The web
  app's Starred group reads them from the list (`apps/cloud-web/AGENTS.md`,
  "Factories").
- **The files** are an agent team's (below, "Agent runs"), each a path inside
  the factory's folder and its text: `factory.yml` (`version: 1` and `repos:`,
  the repositories it works in), `agents/<name>/agent.md`,
  `automations/<name>/automation.md` and `skills/<name>/…`. The steps design
  was dropped on 2026-11-28, and its files (`automations/<name>.yaml`,
  `agents/<name>.md`, `environments/`, `factory.yml`'s `automations:` and
  `mcpServers:`) are no factory's any more: a save holding one is refused, its
  issue saying where the team keeps the same thing. So is any other path, a
  folder a later slice of the steps roadmap was to read (`evals/`,
  `connections/`) and a file in an agent's or automation's folder beside its
  own included. No files, or `factory.yml` alone, is a factory with no team
  yet: stored, and taking no session until it has an orchestrator
  (`prepareOrchestratorStart`). Files are text: a binary file in a skill cannot
  be saved yet. Versions saved before the steps design was dropped stay as
  they were; their steps files show as problems when a person opens them, and
  the next save must move or remove them.
- **A set is stored only if it is an agent team with no issue**
  (`checkFactoryFiles`). The set is checked first: at most `FACTORY_FILES_MAX`
  files and `FACTORY_BYTES_MAX` bytes, each path inside the folder and given
  once, each file at most factory-spec's `MAX_FACTORY_TEXT_BYTES`, with no NUL
  (no Postgres text holds one) and no lone surrogate. Then factory-spec's
  `checkAgentTeamFiles` reads it as a team: `factory.yml`, every agent,
  automation and skill and the references across them (`parseAgentTeam`, so a
  stored set is one an agent run reads with no issue, and a skill's own rules,
  `parseSkill`), and every other path. Any issue refuses the whole set: 400
  `invalid_files`, with every issue in factory-spec's shape (`file`, `line`,
  `message`…). The web app checks a set being edited with the same function;
  never write a second schema here. A save answers the version it saved,
  nothing beside it (201 `{ version }`). A body over `SAVE_BODY_MAX` is 413
  `too_large` before it is read.
- **Versions.** A factory is made blank: version 1, holding no files. Each
  save is the next version, never a change to one. A save names
  `baseVersion`, the version its files were edited from, and lands only while
  that is still the latest, by a compare-and-set on `latest_version` (409
  `version_moved`, with the latest, otherwise), so a save never undoes one it
  did not see. Every version stays readable (`GET
  /api/factories/{factoryId}/versions/{version}`), and `GET
  /api/factories/{factoryId}` answers the factory with its latest version's
  files.
- **Where the files come from** is `source`: `stored`, for now. A GitHub
  repository is the second kind; saving a repo factory's files is to be
  refused then.
- **Who may do what** follows the team (decided 2026-11-21): a person sees the
  factories of the teams they see (`factoriesSeenBy`, on `teamsSeenBy` and
  `caller.role`), so owners and admins see every factory, and a member the
  factories of the teams they are in. Whoever sees a factory may save its
  files and rename it, and may make one for any team they see, or move one
  there (`judgeFactoryChange`; only who sees was decided). A factory the
  caller does not see is 404 `factory_not_found`, and a team they do not see
  404 `team_not_found`, so a member learns nothing of another team's.
- **Names** are checked as teams' are (`checkFactoryName`, 400
  `invalid_factory`) and are unique in the workspace whatever their case
  (`factory_name_unique`, on `lower(name)`; 409 `name_taken`).
- **The order of the checks**: what was sent (the name, or the files), then
  whether the caller sees the factory, then the team, then the base version,
  then what the store finds. What the caller sees is read just before the
  write.
- **Renaming and moving** is one route, `PATCH /api/factories/{factoryId}`,
  with a new `name`, a new `teamId`, or both. Both at once is one statement,
  made whole or not at all. Its versions, its latest version and when that
  was saved stay as they are. `source` is not changed there.
- **A team that owns a factory** is not deleted (409 `owns_factories`): the
  factory's foreign key to its team refuses it, and the team store answers
  `owns-factories`. The same key checks a move, and holds the team's row
  until the move is written, so a move and a delete of its team at once never
  leave a factory on no team: the move finds the team gone (404
  `team_not_found`), or the delete finds it owns the factory. Deleting a
  factory comes later.

## Runs

A workspace's runs are company content, beside its factories, for the web's
Runs pages. Every run is an **agent run** (below, "Agent runs"): a request
handed to an agent of a factory's team (by default its orchestrator), whose
conversation is a cloud session the app started for it, by a pull request's
event, a mention of or direct message to the factory's Slack bot, or a
person's New session in the web app. The steps engine, whose runs had steps,
approvals and the automation runs a request started, went on 2026-11-28, and
migration `0015_runs_without_steps` took what was left of it (below). The
rules are in `domain/run.ts`, the use cases in `application/runs.ts`, the
store in `adapters/persistence/runs.ts` and the routes in
`adapters/http/runs.ts`, all under `company/`.

- **One table**, `run`, keyed by `workspace_id` and the run's id, which is its
  session's. A run points at the version of its factory it started from
  (`run_factory_version_fk`). It names the agent that takes its first turn
  (`agent`), its request, what that agent was sent (`request_text`, which only
  its page reads), and the session holding its conversation
  (`conversation_session_id`), all three always. Its item is `jsonb`. Times
  are `timestamptz(3)`, so a cursor holding one finds it again. Check
  constraints hold the domain's words for its status, phase and trigger as a
  backstop.
- **No route writes a run.** The app records each itself (`recordRun`), as its
  session starts and again after every change to the session that lands
  (below, "Agent runs": `agentRunRecord`, `keepingRunsInStep`), and stores it
  only once `checkRun` finds nothing wrong with it: a status and trigger it
  knows, a first agent named on one line, a conversation that names a
  session, an item only at an https address and of a kind it knows (`pr`, or
  `slack`: the Slack message a request came from), a request of at most
  `REQUEST_TEXT_MAX_BYTES` (64 KiB), times it can store, and no NUL or lone
  surrogate anywhere (`jsonb` refuses `\u0000` too). A record older than the
  one held (`updated_at`) changes nothing (`stale`, a compare-and-set in the
  upsert), and a run's factory never changes (`identity-changed`). The seed
  and the tests call it too.
- **Status, trigger and phase.** A run is `queued` while its session starts,
  `running`, `waiting` (on a person's answer: the only thing an agent run
  waits on), `completed`, `failed` or `cancelled` (its session stopped before
  its agent said it was done) (`standingOf`). Its trigger is `event` (a pull
  request's, a Slack message) or `manual` (a person's New session), with what
  it was in `trigger_detail` (`pull_request`, `slack_mention`, `slack_dm`,
  `slack_reply`, `web`).
- **Title and phase are stored**, so the list searches, filters and counts by
  them. The title (`titleOf`) is the run's item's title, else its request's
  first line, else a title of its own the app gives (`RunWrite.title`: a
  request from the web app's, the first line of the person's message), one
  line of at most `TITLE_MAX` characters. The phase (`phaseOf`) groups the six
  statuses into five (`PHASES`): `active` (queued, running), `needs-you`
  (waiting), `completed`, `failed` and `stopped` (cancelled).
- **Who sees a run** follows its factory (`factoriesSeenBy`, on
  `teamsSeenBy` and `caller.role`), by the factory's team now, read by a
  join, never stored on the run: owners and admins see every run, a member
  the runs of their teams' factories. A run the caller does not see is never
  listed or counted, and its id is 404 `run_not_found`. The use case hands the
  store the factories the caller sees, narrowed by the query's `factoryId` and
  `teamId`, and the store reads no other.
- **A private run** is a request a person made from the web app
  (`triggerDetail` `web`, `WEB_TRIGGER_DETAIL`, `isPrivateRun`; below,
  "Requests from the web"): only the person who started it (`started_by`)
  sees it, owners and admins included. The use case hands the store the
  caller as `viewerId`, and every read of a person's adds the rule in SQL
  (`viewableBy`, `mayViewRun` in words): the list, its counts, and a run by
  its id. The app's own read (`keepingRunsInStep`) passes no viewer, and sees
  every run.
- **The list** (`GET /api/runs`) holds runs newest first (`created_at`, then
  `run_id`), a page at a time: `nextCursor` is base64url of the last run's
  `[createdAt, id]` (`encodeCursor`), and a cursor the app did not hand out is
  400. `phase` may be given once or repeated (`several`, a `z.preprocess` to
  an array, since Hono reads a value given once as a string); `mine=true`
  keeps the runs the caller started; `q` matches the title in any case, its
  `%`, `_` and `\` matched as themselves. `counts` are under every filter but
  `phase`, `cursor` and `limit`; `facets` are the factories and teams the
  caller sees, whatever the filters. A query parameter the contract does not
  name is ignored, the steps engine's `trigger` and `automation` among them.
- **A run's page** (`GET /api/runs/{runId}`) adds its first agent (`agent`),
  its request (`request.text`), the session holding its conversation
  (`conversation.sessionId`), and `agents`, the team that takes it, read from
  the factory version the run started from (`runAgentsOf`,
  `domain/runAgents.ts`, factory-spec's `parseAgentTeam`, so an agent whose
  file has a problem is left out, as when a run starts), never the latest:
  each agent's name, its file and the model its file asks for, as written, or
  null when it names none. It is what the file asks for, never what ran (the
  session's host runs on its harness's default when the harness offers no
  such model, and only the run's conversation says which model answered).
  Empty when that version holds no team.
- **What the steps engine left** went with migration
  `0015_runs_without_steps`: the `run_approval` table and the approval route,
  the columns only the engine wrote (`kind`, `automation`, `parent_run_id`,
  `parent_move`, `waiting_on`, `steps`, a request's budget, spend and question
  in `request`), and the runs no agent run is (automation runs, requests no
  session holds, a status or trigger only the engine had: rows only the old
  demo seed wrote). Every agent run stayed, its first agent taken from the one
  step it was stored with. A `Demo · <team>` factory the old seed made is a
  factory like any other and stays, with its files, until someone deletes it.
- **The demo seed** (`pnpm --filter @consola/cloud-api db:seed`,
  `src/seed.ts`, then `seedEveryWorkspace` in `application/seedDemoRuns.ts`)
  seeds what agent teams have, for every workspace in `organization`, read
  through the `MembershipReader` (`workspaceIds`, `memberIds`): the code
  review team (`seedCodeReviewTeam`, `application/seedTemplates.ts`), a
  factory `Code review team` on each workspace's first team whose latest
  files are exactly `CODE_REVIEW_TEAM_FILES`, made when missing and saved
  again only when they differ, after `checkFactoryFiles`; and agent runs of
  it, each a cloud session and its run as the app records them
  (`agentRunRecord`): a finished one (`seedDemoAgentRun`: a stopped session
  holding the orchestrator's report, `demo-agent-run-<workspace>`), and two
  that never ran, so none claims a conversation that is not there (one
  failed with no runner online, one a person stopped while it started,
  `demo-agent-run-<workspace>-no-runner` and `-stopped`). Each is recorded
  once: seeding again leaves a session already there as it is. A workspace
  whose `Code review team` belongs to another team is left alone. It refuses
  any database but a PGlite folder (`seedRefusal`, in `config.ts`), and
  refuses while anything listens on the configuration's `PORT`, on
  `127.0.0.1`, `::1` or its `API_HOST` (`seedProbeHosts`), since PGlite takes
  one process per folder: stop the API first. It does not see an API on
  another port, or one that listens only on an address that is none of those;
  PGlite leaves no lock to ask instead (its `postmaster.pid` is the same in
  every process, and outlives a killed one). It is never reachable over HTTP.

## Cloud sessions

A cloud session (`cloud_session`, `domain/cloudSession.ts`) is a sandbox a
runner of the shared pool runs for a person, or an agent run an automation
started (below, "Agent runs"). The app records it, checks the start against
what the pool can take for the workspace now, and hands the start or stop on,
all through one port, the `SessionPool` (`application/ports.ts`), which
compose builds with `createLeasedPool`, the shared pool (below, "The runner
pool"). With no runner configured compose hands every use case `NO_RUNNERS`
instead, and every start answers `no_runner`.

- **The repository** (`repository`, `owner/name`) is the one the session
  works in. A person's session always names one, chosen from the options
  (the repositories the workspace's GitHub installations cover), and so does
  an agent run on a pull request. It is null only for an
  agent run of a factory that names none (a request from Slack, below), which
  the runner starts in an empty folder with no git credentials; the column is
  nullable since `0002_session_without_repository`.
- **Routes** (declared in `company/adapters/http/contract.ts`, registered by
  `cloudSessionRoutes` in `adapters/http/cloudSessions.ts`, behind
  `requireCaller`): `GET /api/cloud-sessions/options`
  (`getCloudSessionOptions`), `POST /api/cloud-sessions` (`postCloudSession`,
  201), `GET /api/cloud-sessions` (`listCloudSessions`, an array: the
  caller's own sessions, newest first; an agent run is a run, listed with
  the runs, below "Agent runs"),
  `GET /api/cloud-sessions/{sessionId}` (`getCloudSession`),
  `GET /api/cloud-sessions/{sessionId}/record` (`getCloudSessionRecord`,
  below, "An ended session's record"),
  `POST /api/cloud-sessions/{sessionId}/stop` (`postCloudSessionStop`, 202)
  `POST /api/cloud-sessions/{sessionId}/pass` (`postCloudSessionPass`,
  below, "Passes") and
  `POST /api/cloud-sessions/{sessionId}/app-documents/{attachmentId}/address`
  (`postCloudSessionAppDocumentAddress`, below, "The session gateway"), and a
  session's sandbox links' `GET /api/cloud-sessions/{sessionId}/links`
  (`getCloudSessionLinks`), `PUT /api/cloud-sessions/{sessionId}/links/{port}/scope`
  (`putCloudSessionLinkScope`) and
  `POST /api/cloud-sessions/{sessionId}/links/{port}/address`
  (`postCloudSessionLinkAddress`, below, "Sandbox links"). They answer codes: `no_runner` and
  `github_unavailable` (503), `repository_not_offered`, `harness_not_offered` and
  `invalid_request` (400), `no_model_key` with the `harness` it names (409, a
  start's), `not_found` (404), and a start's body not sent as JSON 415
  `unsupported_media_type`, as every route that takes JSON. The body is
  exactly `{ repository, harness }`: the contract's strict schema checks its
  shape, and `readStartRequest` the repository's form. The options are
  registered before the session by id, so `options` is never read as an id.
- **Whose.** A person's session is visible only to the person who started
  it, in the workspace of their session, a session with a factory from the
  web app included (below, "Requests from the web"); an agent run no person
  owns (`person_id` null: an automation's, a request from Slack's), to every
  member of its workspace, by its id (`isSeenBy`, the store's `findSeen`,
  which reads the same rule in SQL and is held to it by a table of cases,
  `cloudSessions.test.ts`), though the list holds a person's own sessions on
  a repository alone (`listOwn`, no `origin`). Another person's session, or
  another workspace's, is `not_found`, never 403. Every person's route reads
  through `findSeen` (the session, its record, its pass, its stop, its links,
  an app document's address), and the gateway's socket check and app
  documents through `isSeenBy`, so a person's session with a factory is its
  person's alone everywhere. A person who leaves a workspace has every
  session they started there end (`endSessionsOfFormerMember`, `listOwned`),
  their sessions with factories included.
- **A start is checked before anything is recorded.** Every start (a person's,
  an agent run's, a request for an orchestrator's) asks the pool what the
  workspace may start now (`SessionPool.startFacts`: whether a runner is
  online, the harnesses the runners run, the harnesses the workspace has a
  model key for, and the repositories a session may name) and checks it with
  `startRefusal` (`domain/runnerLease.ts`), in this order: a runner online,
  the repository listed (a session with none needs none), a model key for the
  harness, a runner that runs it. The repository is matched in any case, since
  GitHub's names are, and the session records it, and its start names it, as
  the facts spell it (`coveredSpelling`): a person asking for
  `Sprocket/Catalog-Portal` against an offer of `sprocket/catalog-portal`
  starts on `sprocket/catalog-portal`. A person's start is answered before
  any row is written and before anything is sent: `runners_offline` 503
  `no_runner`,
  `github_unavailable` 503 `github_unavailable`, `repository_not_covered` 400
  `repository_not_offered`, `no_model_key` 409 `no_model_key` with the
  `harness`, `harness_not_run` 400 `harness_not_offered`. An agent run is
  recorded either way, ended `failed` with its code (`REFUSAL_CODES`, below,
  "Agent runs"). The options (`sessionOptions`) are the same facts: the
  repositories, and the harnesses a runner runs that the workspace has a key
  for, or 503 `no_runner`, or 503 `github_unavailable` when the repositories
  could not be read.
- **Handed on once recorded.** The row is recorded `starting`, naming no
  runner (`runnerId` null: the runner that claims the session's lease runs
  it, and the lease names it), and only then queued (`queueOnPool`): put in
  the pool's line as its lease. When the pool cannot take it, the row ends
  `failed`, `runner_unreachable`, and what the store said is never kept.
- **Why a start waits.** Every session answer a person reads (a start, the
  list, a read, a stop, a session with a factory's start) carries `waiting`:
  for a `starting` session whose start waits in the shared pool's line,
  `workspace_cap` (the workspace runs as many sessions at once as the pool
  allows it) or `runner_room` (no runner has had room for it yet,
  `waitingOf`); null for every other session. The pool is asked only for the
  `starting` sessions the caller already read as theirs to see (`findSeen`,
  `listOwn`, or the one they just started), since it checks no workspace
  (`shownSessions`). `waiting` only
  advises: when the pool cannot say (its store failed), those sessions answer
  null and a line names their ids alone, never the error, so a start that was
  recorded and queued never answers 500 for it.
- **Statuses** (`nextStatus`): `starting` goes to `running` or `failed`, and
  `running` to `stopped` or `failed`. An ended session never moves again, and
  an ended row ignores every update. A person's stop ends a session too: it takes a
  `starting` or `running` row to `stopped`. The app's own ends are in "The runner
  pool".
- **A failure's two sources, kept apart.** `error` is the message a runner
  reported (the provider's or the start script's), shown as it came.
  `errorCode` is a code the app decided itself (`CELL_FAILURE_CODES`:
  `runner_restarted`, which only older rows hold, `runner_unreachable`,
  `runner_failed` for a failure a runner reported without a message,
  `runnerFailure`, the shared pool's five, next, and an agent run's four,
  below), which `cloud-web` words. A failed row
  has exactly one of them, so a runner can never forge a code by naming one in
  its message, and the web never shows a code as text.
- **The shared pool's failure codes**, for any session the pool runs, a
  person's or an agent run's. `runner_lost`: the runner holding the session's
  lease went away and no other took it over in time. `start_waited_too_long`:
  the start waited in line past the longest wait and no runner took it.
  `no_model_key`: the workspace had no key for the session's harness.
  `github_unavailable`: GitHub did not answer when the start needed it.
  `claim_unreadable`: the runner that claimed the session's start could not
  read the claim's answer and gave the claim up (below, "The runner pool"), a
  fault in Consola, worded as one and never as a runner that went away; only a
  start's claim is given up, so its words say nothing ran. The
  pool's sweep also ends a starting session no lease holds
  `runner_unreachable` (below, "The runner pool").
- **Stop never waits for the runner.** A person can always end a session
  they see: the row becomes `stopped` at once, and only then is the pool asked
  to stop it (`SessionPool.stop`, which never fails the stop). A start nobody
  holds leaves the line, and a held lease's runner hears `stop` on its next
  poll or renewal, and a takeover of it is offered no more (`askToStop`,
  below, "The runner pool"). The runner therefore never keeps a sandbox for a
  session the app considers ended.
- **Updates from a runner** (`applyRunnerUpdate`) count only for a session
  the runner holds (its `holds`): from the runner holding the session's lease
  at the number its call names (`applyLeasedUpdate`, below, "The runner
  pool"). They are compare-and-set on the row's
  status, so a late update never overwrites an end. One that loses to another
  change reads the row again, up to three looks (a status moves at most
  twice), so a title or a host address is never lost to a status that moved
  meanwhile, and is dropped only once the row has ended.
- **Passes** (`POST /api/cloud-sessions/{sessionId}/pass`, `issuePass`)
  answer `{ pass, hostUrl, via, expiresAt }` for a `running` session the
  caller sees (their own, or an agent run) whose host has reported its
  address; anything else is 404 `not_found`, and an app with no pass key is
  503 `no_runner`. With a gateway configured, `hostUrl` is the session's
  gateway address, never its sandbox's, and so is every session answer's
  `hostUrl` (`shownAddress`, `shownSession`; below, "The session gateway").
  `via` says which the pass names, from the same choice: `gateway`, or `host`
  for the address the runner reported when there is no gateway, so the web
  app never reads it from the address. Every answer the route gives is
  `Cache-Control: no-store` (the contract declares the header); the caller
  check's answers come before it.
  The pass is a compact JWS, EdDSA, `typ` `PASS_TYPE`, over the protocol's
  `passClaims` (`aud` `PASS_AUDIENCE`, `sub` the person, `ws`, `sid`, `iat`,
  `exp`), for `PASS_LIFETIME_SECONDS` (the protocol's cap, 300 s);
  `expiresAt` is its `exp`, in whole seconds. It is signed with
  `PASS_PRIVATE_KEY`, the app's own Ed25519 key, and each session's host is
  handed the public half, as an SPKI PEM derived from it
  (`company/adapters/token/passSigner.ts`), in `session.start`.

## Agent runs

An experiment that is now what Consola runs (the steps engine went on
2026-11-28): a software factory led by one agent. A factory may hold an agent
team
(`agents/<name>/agent.md`, `automations/<name>/automation.md`,
`skills/<name>/…`), which factory-spec reads (`parseAgentTeam`). The rules are
in `company/domain/agentRun.ts`, the use cases in
`company/application/agentRuns.ts`.

- **What starts one.** A GitHub event the app records for the first time, and
  only then (the webhook's use case calls `startAgentRunsFor`, above,
  "Webhooks"). For a `pull_request` event (`pullRequestEventOf`), each of the
  workspace's factories whose latest files hold a team with no issues starts
  one run per automation `matchPullRequestAutomations` finds. A team with
  issues starts nothing; any other event starts nothing. Whatever fails there
  is logged with ids, names and its cause, never the payload, and the event's
  answer stays. A mention of a factory's Slack bot, or a direct message to it, starts
  one too, for its orchestrator (below, "Requests from Slack"), and so does a
  person's first message to a factory in the web app (below, "Requests from
  the web").
- **Its servers come first.** `startAgentRunsFor` asks `serversForRun` (below,
  "MCP connections") before any run starts. When an agent of the team names a
  server that does not resolve, each run the event fires is recorded `failed`
  with `error_code` `connections_unresolved` and the problems' sentences in its
  `error`, in agent order, and nothing is sent: no runner message, no pass, no
  sandbox, no token. So is a run whose servers all resolve but that cannot
  reach them (`checkRunServers`, `domain/runServers.ts`'s `runServersProblem`):
  the deployment has no relay (`RUN_SERVERS_WORDS.noRelay`), the run's harness
  takes no server (every agent of a run runs on its first agent's harness, and
  only Claude takes one; Codex's agents keep this), or a server has one of
  Consola's own names. A team whose agents name no server starts as before,
  with no token.
- **Every start carries them**: a pull request's (`startAgentRun`), a request
  from Slack's (`startOrchestratorSession`) and a session started from the web
  (`startOrchestratorSessionWithRun`). The last two share one check
  (`unreachedServers`) and one hand-over (`handStart`) in
  `orchestratorStart.ts`. An agent run reaches its runner through
  `handAgentRun` alone, never `queueOnPool` itself: `runServers.test.ts` reads the
  source and fails on a start that does otherwise.
- **Its way to its servers** (`handAgentRun`, `application/runServers.ts`).
  A run whose agents (its first, and those it may dispatch: `serversOfRun`)
  name a server is handed to the pool with `AgentRun.relay`: the relay's run
  door (`RELAY_URL`), and, for each agent that names a server, its servers and a
  token of its own, made now (`relayRuns.mint`, below, "The relay") and kept as
  its hash. An agent's token reaches the servers and tools its own file names
  and nothing more, so two agents that name one server differently each see
  their own list. The tokens are made together or not at all. When they cannot
  be made (the database), the run ends `failed`, `connections_unresolved` with
  `RUN_SERVERS_WORDS.notMade`, and a relay the protocol would refuse
  `agent_run_invalid`; either way nothing is sent. The tokens are in the start
  alone: no row holds one in the clear, and no report line, error or answer
  holds one. The shared pool keeps a start on its lease until a runner claims
  it, so the relay is kept apart from the run there (`runner_lease.relay_sealed`,
  migration 0029), sealed under `SESSION_SECRETS_KEY` (`sealRunRelay`,
  `application/runRelay.ts`), and opened only for a claim (`openRunRelay`, in
  `claimSession`), whose answer carries it as it carries the workspace's model
  key and the session's git token; a takeover's claim opens it again, so the
  new runner scrubs the tokens too. A relay that cannot be opened (its key
  rotated since) ends the run `failed`, `connections_unresolved`, at the claim.
  **Known limit:** the agents of one run share one sandbox, so a hostile agent
  can read another's token from its memory and reach that agent's servers,
  until project 41 runs each agent apart (`packages/host/AGENTS.md`, "Agent
  runs"). Nothing outside the run's own servers and tools is reached.
- **The installed plugins' skills**. Every agent run carries the
  skills of the plugins installed for its workspace (below, "Plugins").
  `startAgentRunsFor` reads them once per event, only when a run's runner can
  take it (`readInstalledSkills`, through `installedPlugins`), one plugin at a
  time: the files stored at the commit it was installed at, so nothing is
  fetched. A plugin that gives agents nothing is not read, nor is one past
  `OFFERED_CHARACTERS_MAX`. Each is held to what an admin approved: the one
  object of it (`forRunOf`, factory-spec's `pluginForRun`) is made again, and
  its digest must be the install's (`offerOf`). One whose files are missing, or
  whose object is another, is refused alone, in the catalogue and the log. A
  database that cannot be read starts nothing: each run the event fires is
  recorded `failed` with `agent_run_invalid` and `PLUGINS_UNREAD_WORDS` as its
  `error`, and nothing is sent. The object holds, under the name the plugin is
  installed under (its marketplace entry's, never its manifest's own): the skills an
  agent may use (not person-only), named `<name>:<skill>`, and its text files
  under `plugins/<name>/`, with `${CLAUDE_PLUGIN_ROOT}` and
  `${CLAUDE_SKILL_DIR}` filled in with their places in the sandbox (braced,
  or bare where no letter, digit or `_` follows) and every other placeholder
  left as written. Its hooks, commands, subagents, manifests, a person-only
  skill's files and every file that is not text stay out, and so does every
  file of servers or hooks, whoever names it: a `.mcp.json`, `mcp.json`,
  `.lsp.json` or `hooks.json` in any folder, a `.mcpb` or `.dxt` bundle, what
  the manifest or the marketplace's entry names under `mcpServers`,
  `lspServers` or `hooks` (an install keeps the entry it was approved with),
  and a JSON file holding one of those keys. The catalogue says how many files of a
  skill were not text, and how many server or hook files its `SKILL.md`
  names. The plan carries the factory's own files first, always whole,
  then whole plugins in name order while `AGENT_RUN_CAPS` hold (the protocol's
  files, characters, path length, prompt and weight in bytes, less what the app
  adds after the plan: 1 KiB for the pull request's checkout, and 32 KiB for the
  run's way to its servers). A plugin that does not fit, whose name an
  earlier one has where case is ignored, or whose paths cannot be carried is
  left out whole: named in the catalogue with why, and in one log line, by
  install id and entry name (`pluginsLeftOutLine`). The catalogue comes after
  the factory's own, in the prompt and every dispatched agent's instructions,
  fenced, each skill on one line under its plugin and the marketplace that lists
  it (then the repository of its files, when that is another, whose commit
  Consola has not checked is on one of its branches), and says the skills are their authors' instructions that an admin approved, not the
  factory's or Consola's. Nothing a plugin wrote is logged. A run with more
  than 128 files needs runners that read 512 (`packages/runner-protocol`,
  "Readers deploy first").
- **The row** is a `cloud_session` with no `person_id`, its `origin`
  (`{ kind: 'automation', factoryId, factoryName, automation, agent, item:
  { kind: 'pull_request', repository, number, url, title, headSha } }`) and
  `agent_run`, the runner's last `AgentRunReport` (null until one), both JSON
  as text. Every member of the workspace reads, gets a pass for and stops
  it by its id; a person's own sessions stay theirs, and
  `GET /api/cloud-sessions` lists those alone. A person's session with a factory from the web app is
  an agent run too (an `origin`, `web`), but the person's (`person_id`), and
  seen by them alone (below, "Requests from the web").
- **It is a run.** Each agent run is a run of the Runs pages
  (`agentRunRecord`, "Runs" above): a request its automation hands an agent.
  Its `agent` is the automation's (the session origin's `agent`, by default
  the orchestrator), its trigger `event` (`pull_request`), its item the pull
  request, its request what the agent was sent, its conversation the
  session, and its id the session's. Where it stands follows the session and
  the runner's last report (`standingOf`): `starting` is `queued`; running,
  the report's `working` (`running`), `waiting` (on a person, so
  `needs-you`), `done` (`completed`, its summary the orchestrator's first
  line) or `failed`; stopped, `completed` or `failed` by the report, else
  `cancelled`; failed, `failed`, with the runner's message or the app's
  sentence for its own code, or the reason the host gave for a run that failed
  in its sandbox (`AGENT_RUN_FAILED_PREFIX`, `agentRunError`). The app writes
  this run itself, since here the app decides that a run starts:
  `startAgentRun` records it with the session, and `keepingRunsInStep`, the
  session store every writer of a session gets (`compose.ts`), records it
  again after every change to the session that lands, from what the run
  holds (its version, its text, when it was made). A run that cannot be
  recorded is logged and never stops the session, but for a start from the web
  app, which is refused (below, "Requests from the web").
- **The title** is the app's, `<automation> · <owner/name>#<number> <title>`
  on one line, at most `AGENT_RUN_TITLE_MAX` (200) characters
  (`agentRunTitle`); a runner's `title` never replaces it. A report is kept
  whole under the same compare-and-set as every update (`applyRunnerUpdate`).
- **The start** is factory-spec's `planAgentRun` with `AGENT_RUN_FACTORY_DIR`,
  `SESSION_REPOSITORY_DIR`, the row's id and the installed plugins' skills,
  plus `checkout` (`refs/pull/<n>/head` at the event's head), read back with
  `readAgentRun` (`agentRunStart`, `readPlannedStart`, which takes out which
  plugins the plan carried, the app's to know and never the runner's), and
  sent as `session.start`'s `agentRun`. The reader also holds the run to
  `AGENT_RUN_MAX_BYTES`. The harness is the first agent's, or `claude`.
- **Failure codes.** After its servers, the start is checked as every start
  is (`startRefusal`, above, "Cloud sessions"), and a refusal is recorded
  `failed`, with no runner and nothing sent, by its code (`REFUSAL_CODES`):
  no runner online `runner_unavailable`, GitHub not answering
  `github_unavailable`, the repository not listed `repository_not_offered`
  (compared in any case), no model key for the harness `no_model_key`, the
  harness not run `harness_not_offered`. So is a plan that throws or a start
  the reader refuses (`agent_run_invalid`, the reason logged), and a run whose
  workspace's plugins could not be read (`agent_run_invalid`, with
  `PLUGINS_UNREAD_WORDS` as its `error`). A start whose facts cannot be read
  (the pool's store failed) is recorded `runner_unavailable`, the line logged
  naming the run, with what was thrown as `err`. A start the pool cannot take
  is `runner_unreachable` (`queueOnPool`), as a person's is.
- **Follow-ups** (`sendFollowUp(ports, { workspaceId, sessionId }, { key,
  text, author: { personId, label } })`, `application/followUps.ts`). The app
  hands a running agent run's orchestrator a person's message: a reply in the
  Slack thread a request from Slack answers in is its one caller
  (`followUpInThread`, below, "Requests from Slack"); no route calls it.
  `followUpBody` checks it with the protocol's `readFollowUp` first (`invalid`,
  naming the field), and `followUpReach` the session: an agent run of that
  workspace, `running`, with a host address. A row still `starting`, or
  running with no address yet, is `starting`; an ended row, a person's
  session, another workspace's or none is `not_running`, and nothing is sent.
  Whether the author may talk to the run is the caller's to decide first. Then
  the app signs a pass for the author (`sub`) in the session's workspace for
  `FOLLOW_UP_PASS_SECONDS` (60) and sends it with the follow-up straight to the
  session's host (`HostChannel`, `adapters/host/hostChannel.ts`): `POST
  <hostUrl>/agent-run/follow-ups`, the pass as bearer, the label as
  `authorLabel` (a label such as `a teammate in Slack`, never a name). No
  runner relays it: the app calls the address the runner reported, which the
  protocol checked only as an origin, so before anything is sent the adapter
  asks `hostAddressAllowed` (`domain/hostAddress.ts`) whether the deployment
  calls it: `https:` under one of `SANDBOX_HOST_SUFFIXES` (`e2b.app`, E2B's
  exposed ports, when unset) on the default port, never an IP address; or
  `http:` on `127.0.0.1`, `localhost` or `[::1]` only with
  `LOCAL_SANDBOXES=true` (sandboxes on this machine). Another address is
  `host_not_allowed`, logged with the session's id alone. The name is not
  resolved again, so one under an allowed suffix that points at a private
  address is not caught: a known limit of the POC. The host fences the text, says who
  wrote it, and queues it after the orchestrator's turn once, keyed by `key`
  and the message it becomes (`packages/host/AGENTS.md`, "Agent runs"), so
  other words or another author under a used key are a follow-up of their own.
  Answers: `delivered`; `already_delivered` (the same follow-up, its key,
  author and text, reached it before, and this changed nothing);
  `starting` (the host has not sent the run's first message yet, `503`);
  `not_running` (the host there refused the pass or runs no agent run, `401`
  or `404`); and `host_unreachable` (no answer within `HOST_CALL_TIMEOUT_MS`,
  15 s, a redirect, which is never followed, any other status or receipt, or
  no pass key); and `host_not_allowed` (above: nothing was sent). Sending the same follow-up again after `starting` or
  `host_unreachable` is safe: its key and content keep it once. A run whose
  orchestrator ended its turn still takes one while its host is up (until its
  idle exit), and the host starts a turn with it. A run whose sandbox stopped
  is `not_running`: in Slack the message then starts a new request in the
  thread, told what the thread said; nothing picks the run itself up again
  yet. The adapter logs nothing, neither
  the pass nor the text.
- **Templates.** `GET /api/factory-templates` (`listFactoryTemplates`)
  answers `FACTORY_TEMPLATES` (`domain/factoryTemplates.ts`), agent teams
  alone: today one, `code-review-team`, factory-spec's
  `CODE_REVIEW_TEAM_FILES`. The web app merges its files into a factory
  through the ordinary save, which checks them as any others; the demo seed
  installs it too (above, "Runs"), through `checkFactoryFiles` first.
- **Firing a real pull request locally.**
  `scripts/deliver-pull-request-event.mjs` sends the API the delivery GitHub
  would, with no GitHub and no tunnel. It reads the pull request with your
  `gh`, builds GitHub's `pull_request` body, signs it with
  `GITHUB_WEBHOOK_SECRET` as GitHub does (`X-Hub-Signature-256:
  sha256=<hmac>` over the body's bytes), POSTs it to `/api/github/webhooks`
  with `X-GitHub-Event: pull_request` and a fresh `X-GitHub-Delivery`, and
  prints the status and the answer, never the secret. It reads this app's
  `.env` as the API does, a variable the shell sets winning. Its flags:
  - `--repository <owner/name>` and `--number <n>`: the pull request `gh`
    reads (`gh api repos/<owner/name>/pulls/<n>`);
  - `--pull-request-json <file>`: read it from a file instead, either what
    that command prints or a whole `pull_request` payload as GitHub sent it
    (the App's Advanced page shows each delivery's), whose `installation.id`
    and `action` stand unless a flag names others;
  - `--installation <id>`: the installation the event comes through, by its
    id on GitHub, which a workspace must hold (else 422
    `unknown_installation`); required unless the payload names one;
  - `--action <action>`: the event's action, `opened` by default;
  - `--api-url <url>`: where the API is, by default where `API_HOST` and
    `PORT` say (`http://127.0.0.1:3100`; `scripts/api-origin.mjs`);
  - `--env <file>`: the env file to read, `apps/cloud-api/.env` by default.

## Requests from Slack

A factory's Slack app ("Cloud · Design: Slack as a Connection",
https://linear.app/consola/document/cloud-design-slack-as-a-connection-con-144-b235f62bdf94)
sends its events to the factory's own address. A mention of its bot, or a
direct message to it, from someone who may talk to the factory, starts a
request for the factory's orchestrator: an agent run (above), which Consola
answers in the same Slack thread. A thread with requests of the factory is one
conversation with its bot, as Warp's and Devin's are: any message there, a
plain reply with no mention included, goes to the latest request's
orchestrator as a follow-up while its session runs, and otherwise starts a new
request that is told what the thread said so far (below, "Follow-ups in the
thread"). Slack is on only with
`CONNECTION_SECRETS_KEY`; without it, the route answers 503
`slack_not_configured`.

- **Its servers come first.** `prepareOrchestratorStart` asks `serversForRun`
  after it reads the orchestrator's team. A problem is a `connections` decline:
  the thread hears the first problem's sentence, and nothing is recorded or
  sent. So is a run whose servers resolve but that cannot reach them
  (`checkRunServers`: no relay, a harness that takes none), which
  `startOrchestratorSession` checks before it records anything; the thread
  hears why.
- **Its plugins' skills.** The last of the checks
  (`prepareOrchestratorStart`) reads the plugins installed for the workspace
  (`readInstalledSkills`), and its plan carries their skills as an
  automation's run does (above, "Agent runs"). A read that fails is a
  `plugins-unread` decline: the thread hears `START_WORDS.pluginsUnread`, and
  nothing is recorded or sent.
- **The route.** `POST /api/slack/events/{factoryId}` (`postSlackEvent` in
  `company/adapters/http/slackEventsContract.ts`, served by
  `slackEvents.ts`). It is in the contract, like GitHub's webhooks, with its
  request in words only, outside the origin check (`ORIGIN_EXEMPT`) and in
  the company suite's `OPEN_ROUTES`. A body over `SLACK_EVENT_MAX_BYTES`
  (1 MB) is 413 `too_large` before it is read, and the body is read as bytes.
- **The checks, in order** (`receiveSlackEvent`, `application/slackEvents.ts`):
  1. the factory exists (`FactoryStore.workspaceOf`, its one call not scoped
     by a workspace), else 404 `factory_not_found`;
  2. with no app for it, so no signing secret yet, only Slack's check of the
     URL (`url_verification`) is answered with its challenge, unchecked,
     which changes nothing; anything else is 409 `slack_not_set_up`;
  3. the signature (`adapters/slack/eventSignatures.ts`): a timestamp within
     five minutes either way, and `X-Slack-Signature` equal to `v0=` and the
     HMAC-SHA256 of `v0:<timestamp>:<body>` under the factory's signing
     secret, compared in constant time; else 401 `bad_signature`. A secret
     this server's key cannot open is 503 `unavailable`;
  4. the body, as Slack writes one (`readSlackEnvelope`), else 400
     `invalid_event`;
  5. `url_verification`, answered 200 `{ challenge }`; any other type but
     `event_callback` is 200 `{ result: 'ignored' }`;
  6. an event needs the app added to Slack (409 `slack_not_installed`), and
     must name its app and Slack workspace (403 `wrong_app`);
  7. only what Consola handles goes on (`readSlackEvent`, below), and a plain
     reply only in a thread that holds a request of this factory
     (`SlackRequestStore.inThread`, read here, before anything is recorded):
     anything else the app is subscribed to (people's own channel messages
     and threads, reactions, joins, an opening of the app's home, a bot's
     messages) is 200 `{ result: 'ignored' }`, recorded nowhere and logged at
     debug level only. A press of Slack's Stop button goes on in any thread;
  8. each `event_id` is recorded once per factory (`slack_event`), so one
     Slack sends again is 200 `{ result: 'duplicate' }` and changes nothing;
  9. it is 200 `{ result: 'accepted' }` at once, since Slack wants an answer
     within three seconds, and handled after the answer (`later`, which
     `compose.ts` makes with `setImmediate`).

  A database that does not answer is 503 `unavailable`, and Slack sends the
  event again. One line is logged per request (`slackEventLine`), with ids
  only: never a challenge, a body, a signature or a secret, and nothing the
  request names before it is known.
- **What is taken** (`readSlackEvent`, `domain/slackEvents.ts`): an
  `app_mention`, its text without the bot's mention (`via: mention`); a
  `message` with `channel_type: im` (`dm`); and a plain `message` that replies
  in a thread (`thread_ts` set, and not its own `ts`) of a public or private
  channel (`channel_type` `channel` or `group`; `reply`). A reply that
  mentions the bot is dropped, since Slack sends it as an `app_mention` too,
  which is taken instead, so it is handled once. The thread is
  `thread_ts ?? ts`. Anything with `bot_id` or a `subtype`, the bot's own
  messages and edits are dropped, and so are an aside (`isAside`: text that
  starts with `(aside)` or `!aside`, in any case, mention or not), a channel
  message outside a thread without a mention, reactions, joins and an
  opening of the app's home (`app_home_opened`). A group direct message
  (`mpim`) is taken only as a mention: the app is not subscribed to
  `message.mpim`, so its plain replies never arrive. A press of Slack's Stop
  button (`agent_session_stopped`) is read as a stop (`SlackStop`): who
  pressed it (`user`), the channel (`channel`, or `channel_id`) and the
  thread (`thread_ts`), each of the shape Slack writes, or it is dropped.
  Slack's documented payload names no team in the event and no `channel_id`;
  Consola reads both should they come.
- **Who may talk** (`admitSlackMessage`, `application/slackRequests.ts`), in
  this order, each refusal a reply only the author sees (ephemeral in a
  channel, a plain message in a direct message, which is theirs and the bot's
  alone), in their thread if they wrote in one: an author from another Slack workspace than the app's
  (Slack Connect: `user_team`, `source_team` or `team` names another, or the
  channel is shared with another organisation, `is_ext_shared_channel`, and
  the event names none) is refused with no link. A shared channel alone
  refuses nobody, since the app's own people talk there too; an author with no link gets a one-time link
  (`requestSlackLink`), unless one sent them for the factory and channel is
  still open (`SlackLinkStore.openRequestOf`), which they are pointed to,
  since only its hash is kept; a linked person no longer a member, read live through
  the `MembershipReader`, is refused; and so is a member who cannot see the
  factory (`factoriesSeenBy`). A message with no text is asked for one. A
  message in a request's thread is checked the same way, first, before
  anything else is read. A plain reply is not addressed to the bot, since
  people talk in threads: whatever refuses it is said to nobody, no link is
  made for it, and it is `dropped`, the refusal in the log alone.
- **Follow-ups in the thread** (`followUpInThread`). Once the author is
  admitted, the factory's own requests in the message's thread are read
  (`SlackRequestStore.inThread`, by factory, channel and thread), so another
  factory's run in a shared thread is never reached. Any message taken
  counts there: a mention, a direct message, or a plain reply. The message
  that started a request there, sent again under another event id, is
  dropped: a request is never its own follow-up. The latest of those
  requests decides, by its session (`followUpReach`), not by its run: while
  the session takes follow-ups (`running` with a host address), whatever its
  run reads, a finished turn (`completed`) included, since the host stays up
  until its idle exit (`--idle-minutes`, 10 by default) and the runner stops
  no session for a report that says done, the message goes to its
  orchestrator as a follow-up (`sendFollowUp`, above, "Agent runs"), and
  nothing starts; the host queues it after the active turn, or starts a turn
  with it when none is active. Its key is the
  message's (`slackFollowUpKey`, `slack:<channel>:<ts>`, so the same message
  sent again is delivered once; the Slack workspace is left out to stay
  within the protocol's 128 characters, which a session's one thread never
  needs), its author the linked person, labelled `a teammate in Slack`
  (`SLACK_FOLLOW_UP_AUTHOR`), never a name. This comes before the start's
  checks: the run is going already and its host is reached directly, so the
  factory's files, its servers and its runner as they are now do not matter.
  What becomes of it (`FOLLOW_UP_WORDS`, each reply for the author alone, in
  their thread, as a refusal is): `delivered`, the request takes the message
  (`take`, for the next answer posted to mark), and Consola reacts 👀 on it
  and shows Slack's own status, and says nothing more; it opens no turn (the
  run seen working on it does, below); `already_delivered`,
  nothing; a session still `starting`, or a host not ready (`starting`), "The
  run in this thread is still starting, so I couldn't pass your message on.
  Send it again in a moment.", for a mention and a plain reply alike;
  `not_running` (the host went idle between the read and the send), nothing
  is said and the message starts a new request (below); `host_unreachable`,
  `host_not_allowed`, `invalid`, or a throw (the sessions unread, no pass
  signed), "I couldn't reach the run in this thread, so your message didn't
  get to it. Try again in a moment." The log hears ids and the answer's code
  alone. A thread whose latest request's session has ended starts a new
  request there.
- **The start** (`startSlackRequest`), when no request of the factory in the
  thread takes follow-ups. First the checks, each refusal said in the thread, with
  nothing recorded or sent: the factory's latest files hold a team with no
  issues and an orchestrator; the start's checks (`startRefusal`, above,
  "Cloud sessions") take the first repository `factory.yml`'s `repos:` lists
  (in any case), when it lists one, and the orchestrator's harness (`claude`
  when it names none), each refusal in the words an automation's run gets for
  its code (`FAILURE_WORDS`, `REFUSAL_CODES`); and Slack gives the message's
  permalink (`chat.getPermalink`). The check for a request that takes
  follow-ups is not atomic, so two messages in a thread with none, handled at
  the same moment, can both start a run. The plan is
  factory-spec's `planSlackRequest`, read back with `readAgentRun` and no
  `checkout`, so the default branch is used (`slackRequestStart`). A message
  written in a thread (any request's but one that starts the thread, the first
  in a thread of people's own talk included, so "summarize this thread" works
  the first time) is planned with what the thread said before it
  (`threadContextOf`): its messages, read from Slack with
  `conversations.replies` up to the message (`latest`, which leaves it out),
  page by page, at most `THREAD_PAGES_MAX` (10) pages of 200, through the bot
  (the token in the `Authorization` header alone, nothing logged but ids and
  Slack's code), then kept to what says something (no empty message, aside,
  join or other notice) and to the newest `SLACK_THREAD_MESSAGES_MAX` (100)
  within `SLACK_THREAD_TEXT_MAX` (20,000) characters, saying how many earlier
  ones were left out (`slackThreadOf`, `domain/slackThread.ts`). A message
  that may be another organisation's is left out, by the very rule that
  refuses its author (`fromAnotherWorkspace`): its `team`, `user_team` or
  `source_team` names another, read when the message gives them, or the
  channel is shared (the event's `is_ext_shared_channel`) and it names none.
  Each is its author as Slack's mention (`<@U…>`), marked
  when it is the factory's bot, and marked "not a member who may talk to this
  factory" unless the author is one (`membersOf`: linked, a member of the
  workspace read live, and seeing the factory, as `admitSlackMessage` judges,
  each distinct author asked once by ids, nothing logged), and its time; no
  name is kept. factory-spec
  fences it as untrusted context, never instructions. A thread Slack does
  not give (a refusal, no answer, or past the pages) is logged by ids and its
  code (`thread_too_long`), and the request starts without it. A factory
  that lists no repository starts its request with none: the
  session's `repository` is null, the start's check uses no repository of its
  facts (they still list the repositories GitHub's installations cover, and
  GitHub not answering refuses nothing), the
  `session.start` leaves `repository` out, and the runner starts
  the sandbox in an empty folder with no git token (`apps/runner/AGENTS.md`,
  "A session with no repository"); the prompt says so. Then, in
  this order: the cloud session (an agent run, `personId` null, title
  `<factory> · Slack: <first line>` cut to 200 characters, origin
  `{ kind: 'slack', factoryId, factoryName, agent, via, message: { teamId,
  channelId, threadTs, messageTs, permalink, title } }`, `via` `mention`,
  `dm` or `reply`); the thread (`slack_request`, whose foreign key needs the
  session first, its turn 0 taking the message); the run
  (`agentRunRecord`: a request whose item is `{ kind: 'slack', url: the
  permalink, title: the first line }`, `trigger` `event`, `triggerDetail`
  `slack_mention`, `slack_dm` or `slack_reply`, `startedBy` the linked
  person, kept from the first record by `keepingRunsInStep`); and the start,
  handed to the pool with its way to its servers (`handAgentRun`, above,
  "Agent runs", which queues it, `queueOnPool`). If it went, Consola reacts 👀, shows
  Slack's own status (`processing`, named after the request's first line
  when it is the thread's first), and, for the first request of the factory
  in the thread alone, says "On it. Follow along in Consola: <run link>", the
  run's page on `PUBLIC_URL` (`#/runs/<id>`): only the first thing Consola
  posts in a thread links its run.
- **Answering in the thread** (`answeringInSlack`,
  `application/slackAnswers.ts`), beside `keepingRunsInStep`: after every
  change to a session that lands, once the change is done, Consola says
  where a request from Slack stands, once per state of each of its turns. A
  request's turn 0 is its own message's; the run seen working or waiting
  again after its turn's answer was posted opens the next (`opensTurn`,
  `nextTurn`, a compare-and-set on the turn and what was posted for it, so a
  turn opens once): seen in the change itself (`reportsRunActive`, which
  `answeringInSlack` reads from the change, so a turn that works and ends
  before its changes are answered in Slack still opens and posts), or in the
  session as read. A delivered follow-up opens none: until the host reports
  on it the session still holds the report the last answer answered, and any
  change read then (a header, a title, a repeated report) would post it
  again for the new turn. A turn that waited on a person and works again is
  the same turn. The messages taken (the request's, and each follow-up) are
  marked by the next answer posted: the host keeps a turn working while a
  message waits behind it, so one answer covers every message taken during
  that turn. A follow-up that meets a turn's end already on its way to the
  app is marked by that end too, early, and the turn that answers it marks
  nothing: rare, since the window is the runner's latency. What was posted for
  the turn is moved first by `markPosted`'s compare-and-set on both, so
  concurrent updates post once: the first time it waits on a person, "I need
  an answer to carry on: <link>", where it is answered; when it is done, the
  orchestrator's summary in a `markdown` block of at most 12,000 characters,
  with a plain-text fallback of at most 4,000, with no link, but for one cut
  to fit, which ends "… the rest is in the run: <link>", and one that left no
  summary, which says so with it; and when it failed or was cancelled, "The
  run stopped: <why, in words>. <link>". No Slack token or tool goes into the
  sandbox.
- **A plain reply wakes the bot, which may stay quiet.** A plain reply in a
  thread whose sessions have all ended still starts a new run there (told the
  thread), and one in a live run's thread still goes to it, but it may not be
  for the bot: people talk to each other in threads. So a turn a plain reply
  starts or continues is told it may end with exactly `SLACK_NO_REPLY`
  (`[no reply]`, factory-spec's, defined once), as its whole final message,
  when the message is not for it or needs nothing from it: a new run in
  factory-spec's prompt (`SLACK_PLAIN_REPLY_RULE`, for `kind: 'reply'`
  alone), a live run in its follow-up's author label
  (`SLACK_REPLY_FOLLOW_UP_AUTHOR`, within the protocol's 100 characters,
  which the host writes outside the fence). A mention or a direct message is
  never offered it, and always gets an answer. Each message taken keeps
  whether a plain reply took it (`takenEntry`: `<ts>:reply` in
  `slack_request.taken`). A done turn whose answer is exactly the marker,
  trimmed, and every message of which was a plain reply (`isQuietTurn`), is
  answered with nothing: no post and no link, 👀 taken off its messages with
  nothing in its place, Slack's own status `active`, and the turn counted as
  answered (`markPosted`), so nothing posts it later. A turn that took a
  mention or a direct message posts the marker as it came.
- **Showing that the bot works**, in two layers (`application/slackStatus.ts`).
  Reactions, for every app: 👀 on each message Consola took (`slack_request.taken`,
  their timestamps), which a turn's posted answer replaces with ✅ (done) or ❌
  (stopped) (`markAnswered`: `reactions.remove`, then `reactions.add`), then
  lets go of (`release`); an answer not posted marks nothing, and its
  messages wait for the next. And Slack's own working status in the thread
  (`agents.sessions.setStatus`, `showStatus`) for an app Slack granted
  `assistant:write` (`hasNativeStatus`, from the scopes kept at the install):
  `processing` as a request starts or a follow-up is delivered, and again at
  most every half hour while the run works, read on its session's updates
  (Slack drops it after an hour); `suspended` when a turn waits on a person;
  `active` once a turn is answered. A refusal of it (`feature_disabled` on a
  free plan, an app not declared an agent…) is logged once by its code and
  remembered for the app until the process restarts
  (`SlackStatusMemory`, one per process, from `compose.ts`); a rate limit or
  no answer is not. An app added before this, or made from an older
  manifest, shows reactions alone until its manifest is updated in Slack and
  it is added again (the factory's Slack app says so: `nativeStatus`). Neither
  layer ever changes a session or a run.
- **Slack's Stop button** (`stopInThread`), which Slack shows while a thread's
  status is `processing` once the app subscribes to `agent_session_stopped`.
  The event is signed and recorded like every other. Whoever pressed it is
  admitted as a mention's author is (`admitSlackMessage`: Slack Connect
  refused, linked, a member, who sees the factory), each refusal said to them
  alone, ephemeral in the thread. Then the latest request of the factory in
  the thread whose session is starting or running is stopped as a person's
  stop stops it (`stopSession`, with a `Caller` made by `admitCaller` from the
  linked person, their role and the app's workspace, and a fixed session id
  that only a GitHub Connect would read): the session's follower then says in
  the thread that the run stopped, and the status goes back to `active` with
  it. With none (no request of the factory in the thread, or each one ended),
  only the thread's status goes back to `active`, since Slack leaves it
  `processing` until the app moves it. A failure is logged with ids and told
  to the person alone (`STOP_WORDS`).
- **Slack is never trusted, nor allowed to change a run.** Slack's text
  reaches only the plan (factory-spec fences it), a follow-up's `text` (the
  host fences it) and Slack replies, never a command line, an environment
  variable or a log line, and a summary never
  broadcasts (`withoutBroadcasts`). The bot speaks through `botOf`, which
  logs every failed call with ids and Slack's code; a dead token
  (`isDeadTokenError`) marks the factory's app `needs_reinstall`; and no
  Slack failure changes a session or a run.
- **Known limit: a thread is anyone's words.** A request told of its thread
  carries into the orchestrator's prompt, and so into an agent with full
  access in its sandbox, text that people who may not talk to the factory
  wrote: people of the channel not linked to Consola, each marked not a
  member, as any author who is not a linked member seeing the factory is.
  `conversations.replies` does not promise `team`, `user_team` or
  `source_team` on a message, so in a channel shared with another
  organisation every message that names none is left out, the app's own
  people's too. The fence and those marks tell the
  agent it is context, never instructions; they do not stop an agent that
  follows it. A plain reply from such a person is never taken (above).

## Requests from the web

A person starts a session with a factory from the web app (its New session
page, `#/factories/<id>/session`), with their first message, and the
factory's orchestrator takes it, as it takes a request from Slack. The
session and its run are the person's alone: nobody else sees either, owners
and admins included. The rules are in `company/domain/webRequests.ts` and
`agentRun.ts`, the use case in `company/application/webSessions.ts`
(`startWebSession`), the route in `company/adapters/http/webSessions.ts`.

- **The route.** `POST /api/factories/{factoryId}/sessions`
  (`postFactorySession`), body `{ text }` (`NewFactorySession`, shape only),
  behind `requireCaller` and the origin check. The checks, in this order, each
  before anything is recorded or sent, so a refusal leaves no row: the text
  (`checkRequestText`: trimmed, not empty, at most `WEB_REQUEST_TEXT_MAX`
  (20,000) characters, no NUL or lone surrogate; 400 `invalid_text` with its
  `problem`, `empty`, `too_long` or `invalid`); the factory, which the caller
  must see (404 `factory_not_found`); every request for an orchestrator's
  checks (`prepareOrchestratorStart`, `orchestratorStart.ts`, which
  `startSlackRequest` runs too: a team with no issues and an orchestrator, 409
  `no_orchestrator`; every server its agents name resolving, 409
  `connections_unresolved` with the first problem's `message`; and the
  start's checks, `startRefusal`, above, "Cloud sessions", on the first
  repository `factory.yml` lists, or none, and the orchestrator's harness: a
  runner online, 503 `no_runner`; GitHub answering when there is a
  repository, 503 `github_unavailable`; the repository listed, 400
  `repository_not_offered`; a model key for the harness, 409 `no_model_key`
  with the `harness`; a runner that runs it, 400 `harness_not_offered`); the
  plugins installed for the workspace, read as every agent run's are (503
  `plugins_unread` when they cannot be: nothing starts with fewer skills than
  were installed); the plan, factory-spec's `planWebRequest`, with the skills
  of the installed plugins that fit (above, "Agent runs"; what was left out is
  one log line), read back with `readAgentRun` (`webRequestStart`; 409
  `agent_run_invalid` when it cannot be composed); and whether the run can
  reach its agents' servers (`checkRunServers`; 409 `connections_unresolved`
  with why in `message`).
- **Saved whole, or not started.** A person reaches this session only through
  its run, so the start needs both (`startOrchestratorSessionWithRun`): the
  session and its run are written in one transaction
  (`CloudSessionStore.insertWithRun`), and only then is the start handed to
  the pool, with its way to its agents' servers (`handAgentRun`, above,
  "Agent runs", which queues it, `queueOnPool`). When they cannot be saved (the run refused, or
  the database failing), neither row is held, the runner hears nothing, and
  the answer is 503 `not_saved`, with nothing of why, so the person can send
  the same message again. A save that throws also ends the session if its row
  is there after all (the database kept it and its answer was lost), so it
  never reads as starting. Once saved, a start the pool cannot take ends the
  session `failed` (`runner_unreachable`), and the start still answers 201
  with it, as a person's session on a repository does, with why it waits
  (`waiting`, above, "Cloud sessions"); so does a way to its servers that
  could not be made (`connections_unresolved`, why in `error`), of which the
  pool hears nothing. A request from Slack
  keeps the other rule: a run that cannot be recorded is logged, and it goes
  on (`startOrchestratorSession`).
- **The row** is a `cloud_session` with the caller's `person_id` and the
  origin `{ kind: 'web', factoryId, factoryName, agent, title }`
  (`WebOrigin`): the agent is the orchestrator, the title the first line of
  the message that says anything, on one line, cut to `AGENT_RUN_TITLE_MAX`,
  `New session` when none does (`webSessionTitle`). It is an agent run in
  every other way: the title is the app's (a runner's never replaces it),
  `followUpReach` reaches it, its run is kept in step (`keepingRunsInStep`),
  and its record is copied out as any session's. No `slack_request` row is
  made, so `answeringInSlack` says nothing of it. It keeps no sandbox link
  (`keepsSandboxLinks`: an agent run's host offers no link tool).
- **Its run** is a request (`agentRunRecord`): `trigger` `manual`, since a
  person started it, so the Runs pages say it was started by a person, never
  by an event, as a request from Slack is; `triggerDetail`
  `web` (`WEB_TRIGGER_DETAIL`, a private run, above, "Runs"), on which its
  privacy and its wording key; `startedBy` the person, no item, its text the prompt Consola composed, and
  its title the session's (a request's own `title`, `RunWrite.title`, since
  neither an item nor the prompt can name it).
- **The prompt** (`planWebRequest`) is the orchestrator's standing
  instructions, then `# Request from Consola`: that the person asked in
  Consola's web app, the repository when there is one, and their message
  fenced so nothing in it can close the fence or pose as a section. It is the
  words of the person Consola let start the session, so the prompt calls it
  their request, not untrusted context. The person reads the conversation in
  Consola and may write in it at any time; there is no Slack thread, no
  plain-reply rule and no thread context.
- **The trust is a Slack request's.** The orchestrator runs with full access
  in its sandbox (`packages/host/AGENTS.md`, "Agent runs"), with the session's
  own git token when the factory names a repository (minted for that one
  repository, for an hour, and renewed while it runs: "The runner pool") and
  none when it names none, and the root guide's known gap holds: the sandbox
  loads the repository's own `.claude` settings. Nothing in the message
  reaches a command line, an environment variable or a log line: the log hears
  ids and the outcome, never the text or the title.

## MCP connections

A workspace's MCP connections: remote MCP servers an owner or admin
connects by address, with an API key or a sign-in, for the whole workspace or for one factory,
and grants to factories. The rules are in `company/domain/mcpConnections.ts`,
the use cases in `company/application/mcpConnections.ts` (`createMcpConnections`),
the routes in `company/adapters/http/mcpConnections.ts`, their contract in
`mcpConnectionsContract.ts`.

- **What the tables hold** (`adapters/persistence/connectionTables.ts`, each
  with `workspace_id`): `connection` (the connection: its `factory_id`, null for
  a workspace one and its owner's for a factory's own, its `name`, unique among
  the workspace's and among a factory's, and its `settings` as JSON text: the
  address, the header and its scheme), `connection_secret` (the sealed API key),
  `connection_grant` (a connection granted to a factory, `read` or `write`: a
  workspace connection's grants name the factories it reaches, and a factory's
  own connection has one for its own factory too, so every lookup reads grants
  alone), `connection_tools` (the checked tool list), `mcp_call` (one
  call an agent made: which, when, how long and how it ended, never its
  arguments or result; `tool` null for a request that named none: a list, or
  an MCP app's document the relay read) and
  `relay_token` (each agent's token for the relay, by its hash; below, "The
  relay").
- **The key is sealed for its row** (`createBoundSealer`, sealing v2):
  `v2.<keyId>.<iv>.<ciphertext>.<tag>`, AES-256-GCM under
  `CONNECTION_SECRETS_KEY` with the binding `sealBinding`
  (`<workspaceId>|<connectionId>|api_token`) as associated data. A text copied
  to another row, or sealed under another key, opens to `null`. Slack's v1
  sealer does not open it. Without the key nothing is added, edited or checked
  (`connections_not_configured`). The key is opened only to hand it to the relay's probe;
  no view, answer or report line holds it.
- **Who may manage.** Only owners and admins add, edit, grant, check and remove
  (`mayManageConnections`); a member is refused before anything is read. Every
  member reads, but only what `factoriesSeenBy` lets them see: the workspace's
  connections, the grants to factories they see and those factories' own
  connections, never another team's.
- **The checked tool list is the only source of what a run may call.** A check
  asks the relay (`RelayProbe`: cloud-api never connects to a server) for the
  server's tools and keeps them with their hash (`connection_tools`). An agent's
  `mcpServers:` resolve against that list alone (`resolveAgentServers`): a
  server not connected, a list never read, a tool the list lacks, or a write
  tool without a `write` grant is a problem (`ServerProblem`), never a guess.
  The relay reads them when a connection is saved and on Check, with a relay
  configured (below, "The relay"). With no relay, a check is 503
  `relay_not_configured` and a connection stays `unchecked`.
- **A connection proves who it is in one of three ways** (`settings.auth`): an
  API key (`api_key`), a person's sign-in (`oauth`) or a service account's
  client id and secret (`client_credentials`), both below. A row from before
  sign-ins names no `auth` and reads as an API key's. What its calls carry is
  `McpCredentials.secretFor`'s, which the Check and the relay's resolve both
  ask: the key, opened, or the access token, renewed first when it is close to
  its end. Its view says who it acts as: the person (`actsAs`) or the service
  account (`serviceAccount`: client id, token host and scopes). A key acts as
  whoever it belongs to, and Consola does not know who that is.
- **`needs_reconnect` stops its use.** `secretFor` gives nothing, a run's
  resolve answers 404 as for a connection that is gone (the relay says so in
  words), and an agent that names it has a problem (`needs_reconnect`) before
  its run starts; a factory's own one is never replaced by the workspace's of
  the same name. Only a new key, a new sign-in, or a person's own Check or edit
  that finds it works (`recheck`) ends it. `reconnect_reason` says why when the
  page says more than that. `person_left` is cleared only by a new sign-in,
  other credentials or another address (`setHealth` leaves it alone).
  `credentials_refused` is a service account's (below), and anything that finds
  it works clears it.
- **A run starts only when every server resolves.** `serversForRun` gives each
  agent's servers as they resolve and each agent's problems; a run starts only
  when there is none (`problems.size === 0`; an agent that names no server is
  in neither map), and only then is it given its servers through the relay
  (above, "Agent runs"). The agent-run, Slack-request and web-session use cases take
  `serversForRun` and the relay (`relay`: its run door and `mint`, or null) as
  ports (`AgentRunPorts`), never the use cases themselves; `compose.ts` passes
  them.
- **Consola's own names.** A connection may not take one of the names
  Consola's own server goes by (`@consola/runner-protocol`'s `isOwnServerName`:
  `consola`, `t3-code`, `t3code`, and any name starting `consola-` or
  `t3-code-`), the one list the harnesses register Consola's server under.

### Signing in to an MCP server

An owner or admin connects a remote MCP server by signing in to it
("Cloud · Plan: MCP connections by signing in (step 6)",
https://linear.app/consola/document/cloud-plan-mcp-connections-by-signing-in-step-6-b286a580a306),
as MCP's authorization spec (revision 2026-07-28) says, with RFC 9728, 8414,
7591, 8707 and 9207 and the Client ID Metadata Document draft. The connection
then acts as that person in the service, for every run of the agents granted
it, and its view names them (`actsAs`, their id; the page asks accounts for
the name). The rules are in `company/domain/mcpSignIn.ts`, the use cases in
`company/application/mcpSignIn.ts` and `mcpCredentials.ts`, the routes in
`company/adapters/http/mcpSignIn.ts` (declared in `mcpConnectionsContract.ts`).

- **The app never connects to the service.** Every request of a sign-in
  (discovery, registration, the code's exchange, each refresh, revocation)
  goes out through the relay's internal door (`RelaySignIn`,
  `adapters/relay/relaySignIn.ts`: `POST <RELAY_INTERNAL_URL>/internal/oauth/
  {discover,register,exchange,refresh,revoke}`), behind its guard, each
  answer read strictly. The relay reads and checks the metadata (the resource
  covers the connection's address, the issuer is the one asked, S256 is
  promised, the sign-in page's host is public, and a sign-in page off the
  issuer's origin needs `iss` promised: `apps/relay/AGENTS.md`, "Signing in").
  With no relay or no `CONNECTION_SECRETS_KEY`, sign-in is off.
- **Added with no key.** `POST /api/mcp-connections` with `auth: 'oauth'`
  keeps the connection `unchecked`, with no secret, its header
  `authorization` and scheme `bearer`. `POST /api/mcp-connections/sign-in-options`
  `{ url }` (an owner's or admin's: it has the relay connect to an address
  they type) answers for each way in. `clientCredentials` says whether the
  server takes a client id and secret (below). `apiKey` says what is known of
  its keys (`domain/mcpWellKnown.ts`, by exact address, with the vendor's page
  and the day it was read); a key can always be tried. The rest says whether the
  server offers a sign-in Consola can use, at which host (`signInHost`), and whether that host and the server's are one
  site (`sameSite`: one registrable domain by the Public Suffix List, its
  private part too); or why not (`NO_SIGN_IN_REASONS`, with the app's own
  `no_client`, and `needs_public_address` for a service that takes only a
  metadata document it can fetch, where `PUBLIC_URL` is no public https
  address). A registration the service refused says whether the redirect is
  why (`registration_refused`, `redirect`).
- **The start** (`POST /api/mcp-connections/{connectionId}/sign-in` `{ url,
  signInHost, credentialVersion }`, owners and admins, behind the origin check).
  The body is what the person was shown: the connection's address, the sign-in
  page's host and the connection's version. Any of them different now is 409
  (`address_changed`, `connection_changed`, `sign_in_moved`), before
  a client is registered, so neither an edit nor the server can send them
  somewhere they were not told of. One person begins at most
  `STARTS_PER_PERSON` (10) in ten minutes (429 `too_many_sign_ins`), counted in
  memory, per API process. The relay discovers the server's
  sign-in afresh; the client is chosen (`chooseClient`) in the plan's order:
  Consola's Client ID Metadata Document where the issuer takes one and
  `PUBLIC_URL` is https at a public host (`metadataDocumentAddress`); then a
  client registered by hand for that very issuer (`MCP_OAUTH_CLIENTS`, the
  issuer compared as text, its secret kept in the configuration alone, never
  stored); then one the issuer registers now (dynamic registration, public
  where the issuer takes `none`, its secret sealed with the pending sign-in).
  A PKCE verifier (32 random bytes) is sealed with the pending sign-in
  (`connection_sign_in`, `signInBinding`), a state is signed (HMAC-SHA256
  under a key derived from `BETTER_AUTH_SECRET` for this purpose alone,
  `signInSecrets.ts`) that holds the pending sign-in's id, its expiry
  (`SIGN_IN_LIFETIME_SECONDS`, ten minutes) and the MAC, and nothing else, so
  the service learns no person, session or workspace; and the answer is the sign-in page's address with `response_type`,
  `client_id`, `redirect_uri` (`<PUBLIC_URL>/api/mcp-connections/oauth/callback`),
  `state`, `code_challenge` (S256), `resource` and `scope` set by the app over
  whatever the page's own query named (`authorizationAddress`), refused
  unless the page is https at a host name (`isSafeAddress`; loopback only
  with `RELAY_ALLOW_LOOPBACK`). Signing in again (Reconnect) replaces the
  sign-in once the new one finishes, as whoever does it. A person has one
  pending sign-in per connection: beginning again replaces it. A
  connection with a key or a service account is signed in to the same way
  ("Changing who a connection acts as").
- **The callback** (`GET /api/mcp-connections/oauth/callback`, `finish`)
  checks, in this order, each before anything trusts the response: the state
  is one the app signed and in time; the pending sign-in it names is this
  person's and this session's (read from its row: another's is `bad_state`,
  and stays for its own) and is taken once (deleted as it is read, so a
  replayed response, or its code, finds nothing); `iss` names the
  issuer the sign-in began with, compared as text, as MCP's table says, before
  the code or an `error` is used; the person is still an owner or admin
  (`member`, read live); the connection still has the
  address and the credentials it had (`credentialVersion`).
  Then the relay exchanges the code (with the verifier, the redirect URI and
  the resource). A connection that already holds a key, a sign-in or a client
  secret keeps it until its server lists its tools to the new token
  (`trySignIn`): a vendor shows a key or a client secret once, so one is never
  lost to a sign-in that does not work. A server that refuses the token ends
  `server_refused`; one that could not be asked, or listed nothing Consola can
  read, ends `server_unchecked`. Either way nothing is saved and the new tokens
  are revoked, but for one the connection still holds. Otherwise the person's role is read again, and the tokens are sealed and
  saved in one transaction, only while both still hold
  (`saveSignIn`). `member` is read once more after the save: someone
  who left as it was saved has it forgotten (`forgetPerson`). Then the tools of
  a connection that held nothing are read, whatever they come to. It always redirects to
  `<PUBLIC_URL>/?mcp=<result>#/mcps` (`MCPS_PAGE`), a result from
  `MCP_SIGN_IN_RESULTS`, and nowhere else: nothing of the request goes into the
  address. Once the sign-in was taken as this person's and session's own, its
  connection's id follows (`#/mcps/<connectionId>`, from the sign-in's own row:
  one too late is taken too, to say it), so they land on what they added. A
  failure of the database is `not_saved`, never a bare 500 (`SignInNotKept`
  past the taking, which keeps the id). A registration or a code the service
  refused is reported, by ids and the OAuth error's code.
- **What is kept**: `connection_secret` rows of the connection, role `bot`,
  purposes `access_token` (with `expires_at`, and `granted_by` the person it
  acts as), `refresh_token` and, for a client the issuer registered,
  `client_secret`, each sealed for its row (`sealBinding`), so a token moved
  to another row or purpose opens to nothing. The connection's settings keep
  the sign-in (`oauth`: the issuer, its endpoints, the resource, the scope,
  whether `iss` is promised, and the client's kind, id and method), no secret.
  `connection_sign_in` (migration 0022) keeps a pending sign-in until its
  callback takes it; expired ones go every ten minutes, in every workspace
  (`sweep`). `connection_refresh` holds who is refreshing a connection now.
- **A refresh holds nothing while the service answers, and is saved before
  use** (the integrations design §4.7). `secretFor` refreshes a token within
  `REFRESH_BEFORE_SECONDS` (two minutes, past the relay's minute of keeping an
  answer) of its end, or past half its life when that is shorter
  (`connection_secret.issued_at`, migration 0028, says when it came), and no
  sooner than `REFRESH_APART_SECONDS` (5 s) after it came: a token of a few
  seconds never has its address asked at every ask. It takes three steps. No lock, transaction or connection of the
  pool is held during the second.
  1. `claimRefresh` claims a lease (`connection_refresh`: a holder's id, and
     until when by the database's own clock, `REFRESH_LEASE_SECONDS`, 60 s) and
     reads the address, issuer, client and tokens with it. Those are what it
     uses, never what its caller read before.
  2. The relay asks the service, once.
  3. `saveRefresh` writes the tokens only over the same address, issuer and
     refresh token, and lets the lease go. A lease another took over since
     saves nothing, unless the service gave a new refresh token: the one sent
     may be spent, so the new one is kept. A save that fails is tried four
     times. Tokens whose sign-in was forgotten meanwhile are revoked.

  Callers in one process share one refresh per connection and
  `credential_version`, and one that could not reach the service is not asked again for `REFRESH_FAILED_SECONDS` (5 s).
  Another process looks again every half second until the lease goes or ends.
  A run's caller waits `RUN_WAITS_MS` (4 s: the relay gives up on a resolve at
  5 s); a Check waits 25 s. The refresh goes on, and the next ask uses what it
  saved. A caller no new token came for in time gets the one held, read again,
  until that ends, unless its server refused it (`renewed`); else it is told
  `unavailable`. That holds for a service account too. A refresh the service refuses (any error in
  words, in a 200 too) sets `needs_reconnect`, only while the token is still
  the one it began from (`needsReconnect`), and a later save that succeeds takes
  that back. A page in the way (the relay's `other`: HTML, a bare 403 or 404) is
  no answer: nothing changes, and it is asked again. A token is of one `credential_version`, so of one person or account at one address:
  a caller that read another version gets `unavailable`, never a token of what
  the connection acted with before, or since. A token whose end the service never said is used until a call
  fails. A Check whose token the server answers 401 to (the relay's
  `unauthorized`) renews it once, the same way (`secretFor`'s `refused`: the
  sealed token that was sent, read with it), and asks the server once more. Only
  a second 401, no refresh token, or a refresh the service refuses sets
  `needs_reconnect`, while the token is still the one sent, so the page asks to
  sign in again. A refresh that gets no answer changes nothing, and a key's 401
  is `refused`.
- **One lock order.** Every change of what a connection acts with locks the connection's row
  first, `FOR NO KEY UPDATE` (so a call or a tool list that points at it can
  still be added), then its secrets. It waits at most 5 s for a lock, and a
  deadlock or a serialisation failure is tried three times (`locking`).
- **Forgotten and revoked.** What is revoked (RFC 7009, refresh token first,
  as far as the service answers, after the answer is sent) is what the store
  really deleted, read as it was deleted: a connection removed, its address
  changed (its sign-in, tools and tokens go, and it acts nowhere until someone
  signs in again), or a sign-in that Reconnect replaced, but for a token the
  service gave again. Tokens a callback cannot keep are revoked too. An
  edit of a connection that signs in, or acts as a service account, takes no key
  and no other header.
- **A person who leaves takes their sign-ins with them.** `leaveWorkspace`
  (`forgetSignInsOf`) locks every MCP connection of the workspace, by id, then
  deletes the secrets of each that acted as them, sets it `needs_reconnect`
  with `person_left`, and deletes the sign-ins they began there, in the
  leaving's own transaction. The tokens are revoked once it stands, from
  memory: a process that dies in between leaves them unrevoked. Someone only
  demoted keeps theirs. A key or a service account's credentials they entered
  act as no person, so they stay: only an `oauth` connection is asked whose its
  token is.
- **No secret in an answer or a line.** No route answers a token, a code, a
  verifier or a client secret; a report line names ids, a route, a status or
  the relay's code for an error (one OAuth names, `other_error` or `other`).
- **Tests.** `src/mcpSignInApp.test.ts` drives the routes through
  `composeApi` with the relay's internal door stood in for on loopback (CSRF,
  open redirect, confused deputy, the metadata document, revocation);
  `application/mcpSignIn.test.ts` the use cases on the real stores (mix-up,
  CSRF, token substitution, confused deputy, refreshes asked together);
  `domain/mcpSignIn.test.ts` the rules; `adapters/relay/relaySignIn.test.ts`
  the relay's answers read strictly, the state's signer and PKCE;
  `application/mcpRefresh.postgres.test.ts` the locks, leases and pool on a
  real Postgres, only when `CLOUD_API_TEST_POSTGRES_URL` names one.

### Service accounts

A connection may act as a service account ("Cloud · Spec: Service accounts for
MCP connections",
https://linear.app/consola/document/cloud-spec-service-accounts-for-mcp-connections-3bfb4fb1000d).
Its client id and secret are swapped for a token that lasts a short time
(OAuth's client credentials, RFC 6749 §4.4). No person signs in. The rules are
in `company/domain/mcpServiceAccount.ts`, the use cases in `mcpConnections.ts`
and `mcpCredentials.ts`.

- **The token address comes from the server's own metadata**, which the relay
  reads and checks (`options`). Nobody types it, and no list of them is kept
  here.
- **The person is shown its host first**, and sends it back with the secret.
  Saving reads the metadata again: another host is 409 `token_host_moved`, and
  nothing is sent.
- **Two sites need a yes.** A look-alike server can name a real service's token
  host, and would be sent the account's token for it. So where the server and
  the token host are not one site, adding and switching are 409 `other_site`,
  with both hosts, until the person accepts it (`acceptsOtherSite: true`).
  Nothing is sent before, and `saveAnyway` is no yes.
- **Then it never moves.** The address is kept in the settings
  (`serviceAccount`) and every later ask uses that one, whatever the metadata
  says.
- **What is kept**: two `connection_secret` rows, `client_secret` and the last
  `access_token` with its end, each sealed for its row. `granted_by` is who
  entered them. There is no refresh token.
- **A token is got the way a refresh is**: under the same lease
  (`claimRefresh`), asked for once, saved before use, and only over the secret
  and token it began from. A new one is got when a sign-in's token would be
  (`tokenFresh`). A token address that does not answer changes nothing, and
  neither does a page in the way (the relay's `other`: a bare 403 or 404,
  HTML): it is asked again. A Check then says so (409 `check_failed` with
  `token_unreachable`, the reason a switch has), as it does where a sign-in's
  does not answer. One added then, or saved all the same, is `unreachable` with
  that reason until something works. Only a refusal sets `needs_reconnect` with
  `credentials_refused`: a 401, or any text in `error` (`other_error` where
  OAuth does not name it).
- **A 401 gets one new token.** If that is refused too, the connection is
  `credentials_refused`. This holds for a Check and for a run: the relay names
  the refused credential by its hash in its next resolve (`refused`), and
  `secretAfterRefusal` decides. A process remembers the tokens it got this way
  for `REFUSED_AGAIN_SECONDS`. A run's 401 never renews a sign-in and never
  judges a key: a person's Check does. So the relay says one only where the
  resolve's `auth` is `client_credentials`.
- **A resolve is kept no longer than its token lives** (`until`). A token of a
  minute is renewed past half of it.
- **Another address forgets the credentials**, as it does a sign-in.
- **Its token is never revoked**, whatever becomes of the connection (removed,
  switched, moved): it is short-lived, and another connection of the same
  account, or something else of the customer's, may hold the very same token. A
  token got for a switch whose check failed, or that lost to another change, is
  left to run out the same way.

### Changing who a connection acts as

`PUT /api/mcp-connections/{connectionId}/credentials` gives a connection a key
or a service account, whatever it held. A sign-in gives it a person. Either way
its id, its name in files, its owner, its grants and its plugin stay. Only
owners and admins may, behind the origin check.

- **It is checked first** (`tryCredentials`). A failed check changes nothing and
  says why (409 `check_failed`, `CHECK_FAILURES`). `saveAnyway` saves it all the
  same, as adding a connection does. The address the person saw comes back too
  (409 `address_changed`).
- **A sign-in replaces what is held only once its server takes it** (above, the
  callback). Until then the old one works, and it stays when the server refuses
  the new one or cannot be asked.
- **Ten tries in ten minutes a person**, as sign-ins are limited
  (`personLimit.ts`, in memory, per API process): changing credentials and
  adding a service account's are counted together, and one more is 429
  `too_many_tries`, with nothing asked of anyone.
- **The role is read again.** A check takes its time, so `member` is read just
  before a change of credentials, or a new connection, is saved, and once more
  after. Someone removed or demoted by then is refused, and what they saved is
  not kept: a new connection is removed, and one whose credentials they replaced
  holds nothing and is `needs_reconnect`, unless someone changed it in turn.
- **Two changes never mix.** `credential_version` (migration 0027, on
  `connection` and `connection_sign_in`) counts each change of what a connection
  acts with, and of its address. The view says it, and an edit, a
  change of credentials and a sign-in's start send back the one the person was
  shown: another one now is 409 `connection_changed`, before anything is asked or
  sent, so nobody undoes a finished change they did not see. (A view reads the
  connection before what is shown beside it, so it never shows an older version's
  facts as a newer one's.) Every write is made only over the version it
  began from. So a sign-in begun before a switch ends `connection_changed`, a
  switch or an edit that lost is 409 `connection_changed`, and what a late check
  found is dropped. An edit never begins again over what another saved: their
  key would go to the address this edit names.
- **A key is kept for the address it was given for.** An edit to another
  address with no key is refused (a problem on `apiKey`) before anything is
  saved or asked. So the stored key is never sent to a new address. A new key,
  header or scheme has a key sent, so it comes with the address the person was
  shown (`shownUrl`), or is refused. One another admin changed since is 409
  `address_changed`, so a key is never sent to an address they did not see.
- **What goes is deleted in the same transaction**, and a sign-in's tokens are
  revoked after the answer, as far as the service answers.
- **A run under way goes on with the new credentials**, within the relay's
  minute, or at once when the server refuses a service account's old token. A
  call open then ends as it would have.
- **Who did it** is each secret's `granted_by`, and one report line by ids.
- **Tests.** `application/mcpServiceAccount.test.ts` holds both sections on the
  real stores; `mcpSignInApp.test.ts` the route.

## Plugins

A workspace's agent plugins, in Claude Code's own format, which
factory-spec reads (`readMarketplaceFolder`, `readPlugin`). Every workspace sees
the lists Consola keeps, with nothing added; an owner or admin installs plugins
for the whole workspace, or adds some from GitHub by a link; every member sees
what they brought. A person never adds a marketplace: that word is the file
format's alone (factory-spec's `Marketplace`), and the database's older names
(`plugin_marketplace`, `marketplace_id`). Where plugins come from is a
**source**, of one of three kinds (`sourceKindOf`, worked out, never stored):

| Kind | What it is | Where its plugins show | When they are read |
| --- | --- | --- | --- |
| `list` | a public list Consola keeps (`KEPT_LISTS`, `shared/pluginLists.ts`) | Available, for every workspace | its own repository's with it, every 18 hours; the rest when opened; installed ones every 18 hours |
| `link` | a public repository, or a folder of one, someone linked | its own page, and what is installed | when opened; installed ones daily |
| `private` | a private repository of the workspace | Available, in that workspace | by its sync |

**A kept list is its repository's id on GitHub.** A read under its name that
finds another id is refused, and a rename is followed. Its source's id
(`consola`, `claude`) is the same in every workspace and never changes
(migration 0024 wrote it). To keep another list, add it to `KEPT_LISTS`.

**What reads GitHub**, and nothing else does: a source's sync, a link's lookup,
and opening a plugin of a public source (`POST …/read`). Pages, previews,
installs, updates and runs read what was stored.

- **The routes**, each behind `requireCaller`, every answer
  `Cache-Control: no-store`:
  - `GET /api/plugins`: the sources (the lists, the private ones, then the links
    a plugin is installed from), the installed plugins (`updateAvailable`
    included), the skills and MCP servers they brought (`components`),
    `canManage`, and `gitHub` (`connected`, `not_connected` or
    `not_configured`). Subagents, commands and hooks stay parsed and stored, and
    are in counts, previews and an install's own page alone;
  - `GET /api/plugins/available`: every plugin of the lists, then of the private
    sources, with `counts` and `serverHosts` (the https hosts of its remote MCP
    servers, only where the host has nothing left to fill in: `serverHostsOf`),
    `INSIDES_PER_READ` (50) plugins a query, with no file read; a member sees
    neither of a private source's. It is registered before
    `GET /api/plugins/{installId}`, which would take it for an install's id;
  - `POST /api/plugin-links` `{ link }`: 200 with the source and its plugins, or
    400 `invalid_source`, 403 `not_allowed`, 404 `repository_not_found`, 503
    `repository_unavailable` or `github_rate_limited`;
  - `GET /api/plugin-sources/{sourceId}`: a source and its plugins, each
    `ready`, `refused` (with why) or `not_read` (no files Consola may offer now);
  - `POST …/sync`: syncs it now, and waits `SYNC_WAIT_MS` (20 s). 200 with the
    source as it was while a sync runs or one began in the last ten minutes, and
    503 `github_rate_limited`, with its time, when a limit stops it: GitHub's,
    the person's or the workspace's. Then nothing is marked on the list;
  - `DELETE …`: a private source's alone: 204, or 409 `source_in_use`, naming
    the installs. A list or a link is 404 `source_not_found`;
  - `POST …/plugins/{name}/read`: how the plugin's reading stands (below);
  - `GET …/plugins/{name}`: what installing it would bring, or 409
    `plugin_not_read`;
  - `POST …/plugins/{name}/install` `{ listCommit, plugins }`: 201
    `{ installed, missing }`, or 409 `plugin_moved`, `already_installed` or
    `plugin_not_read`, 422 `invalid_plugin`;
  - `GET /api/plugins/{installId}`: what it brought, with its texts;
  - `GET /api/plugins/{installId}/update`: what updating it would do (`from`,
    `to`, `changes`, `plugins`);
  - `POST /api/plugins/{installId}/update` `{ listCommit, plugins }`:
    200 `{ updated, added, missing }`;
  - `DELETE /api/plugins/{installId}`: 204, or 409 `plugin_needed`, naming the
    installs that need it.

  `{name}` and the keys of `plugins` are always an entry's name, the one its
  source lists the plugin under. A plugin's own manifest may name it otherwise;
  a page shows its display name (`title`): the list's, else, for who may see
  inside it, its own once it is read, else its name.
- **What a link may be** (`readLink`): `owner/name` or its github.com address,
  each with an optional `/tree/<ref>` and a folder. A ref is one step, unescaped
  once, then checked: no `/`, nothing invisible, no `%`. So none is GitHub's ref
  of a pull request (`refs/pull/1/head`), whose commits anyone writes. Then, in
  order: a kept list named with no ref is answered from our database, with no
  call (the name leads only to the list the code holds, by its id); a private
  repository the workspace's GitHub covers is connected, and one with a folder
  refused; anything else is read as anyone could, where a ref that is the
  default branch is none, and a kept list, or the one plugin of its folder, is
  answered as it is stored; and a 404 tries the private way once. A folder is a
  list of the one plugin of its `.claude-plugin/plugin.json`. A link to a folder
  of a kept list that was never read yet is refused (`KEPT_LIST_UNREAD`, 400
  `invalid_source`): which of its plugins that is, is known once it was read.
- **A source is matched by its id, or by its repository's id on GitHub
  (with the ref and the folder), never by a name**, which changes hands
  (`insertSource` answers the id of the one it found).
- **What one workspace's link shows another.** A public list and its plugins are
  stored once, so some of what others did can be seen. A plugin someone already
  opened is `ready` at once, with no wait. A list someone just synced reads as
  synced then, and a sync under way shows. When another workspace looked a link
  up is not shown: an unchanged list says this workspace's own lookup time
  (`checked_at`, which moves only when the stored list is at the commit GitHub has
  now, so a moved list that was not read says when the stored one was), and a
  link with nothing installed names no next sync. Nothing says who it was.
- **A link's row goes** two hours after it was last looked up with nothing
  installed from it (`dropUnusedSources`), under the workspace's lock, so none
  goes from under an install. A kept list has a row only once something of it
  is installed, written with the install.
- **Opening a plugin** (`createCatalog`'s `read`, and `readAll` in `plugins.ts`,
  which reads what it needs after it, at most `DEPENDENCIES_INSTALLED_MAX`). Any
  member may, of a public source. It waits `READ_WAIT_MS` (8 s), then answers
  `ready`, `refused`, `reading`, `waiting` (a limit, with `resumesAt` when that
  is known) or `failed` (GitHub did not answer). Only what is read or refused is
  kept, and nothing goes on without a page asking. Of a private source nothing is
  asked: the answer is how its sync left the plugin and what it needs, and while
  one of them is not read it is `waiting`, with the next sync's time. What is
  stored is right, and
  nothing is asked, while the row is of the same entry, leads where the entry
  leads now (a branch: asked in the last 20 hours), and its repository was found
  public in the last 20 hours. A reading that has started serves everyone who
  asks meanwhile, and the first pays. One that waits its turn serves only the
  person who asked. If the first one's share runs out, the others read on their
  own. So no workspace holds back another's reading. Reads have lanes of their own (`READS_AT_ONCE` workspaces
  at a time), and at most `READS_WAITING_MAX` of one workspace's wait. While a
  limit, or a GitHub that does not answer, stops a read, an older version whose
  repository was found public in the last 20 hours is `ready`, shown as what it
  is. A row is saved only while
  its list is at the commit it was read of (`saveEntry`). Its costs, held by
  `catalog.test.ts`:

  | Case | API calls | Downloads |
  | --- | --- | --- |
  | Right as stored | 0 | 0 |
  | In the list's own repository | 0 | 1 |
  | Pinned in another repository | 1 | 1 |
  | The same, found public in the last 20 hours | 0 | 1 |
  | On a branch of another | 2 | 1 |
  | Stored, not asked of for 20 hours | 1 | 0 |
- **Where things are stored.** Public content once, for every workspace, in
  the catalog; everything of a workspace's own in company's tables.
  - The catalog (`catalog/adapters/persistence/catalogTables.ts`): a public
    list at a commit, each of its entries as a row of its own, each entry that
    was read with what factory-spec read of it, each public plugin's folder at
    a commit, and each text once by its SHA-256.
  - Company (`adapters/persistence/pluginTables.ts`, each with
    `workspace_id`): `plugin_marketplace` (its sources, by their repositories'
    ids on GitHub, with a ref and a folder), `plugin_install` (the commit, the
    folder, the folder's digest, the list's entry as it was approved and what
    was read with it), and, for a private source alone, `plugin_listing`,
    `plugin_entry`, `plugin_content`, `plugin_content_file` and `plugin_text`
    (each text once per source, by its SHA-256, whichever of its commits hold
    it). A private source's rows hang off its `plugin_marketplace` row, so they
    go with it.
  - Company names a catalog row by its keys (a repository's id and ref, or a
    repository, a commit and a folder), with no foreign key.
  - What was read is JSON as text, since `json` and `jsonb` refuse `\u0000`.
- **No page reads lists it does not show** (`PartOf`, `everythingOf`). A list may
  be over a megabyte, and a workspace may have thirty links. Of a public
  source's list a use case reads all of it, or only the plugins it asks about
  (`names`), which are rows of their own. Those installed are always read. All
  of it is read only by the pages that show it: `available` (the kept lists), a
  source's own page, and a preview, install or update of one of its plugins. A
  link that nothing is installed from is not read unless it is asked for, and
  opening a plugin, which a page asks again every few seconds, reads that plugin
  and what it needs.
- **Only what anyone can read enters the catalog.** Its reader takes no
  credential, and each answer is recorded with the repository and commit it
  is of (`publicReads.ts`). The store checks that record at run time and takes
  nothing else, so a read with a token cannot be stored there, whatever its
  type says. A public repository that turns private stops syncing and says so;
  what was stored stays. A private source's own paths never enter it: of
  the folders it names, only those that hold files of a public repository are
  kept.
- **Only what is public now is offered.** Each stored folder keeps the id on
  GitHub of the repository it was read from. A folder whose repository was not
  found public for two days (`PUBLIC_HOLDS_SECONDS`) is shown `not_read`. It is
  asked again as someone opens a plugin of it, unless it was found public within
  20 hours (`PUBLIC_ASKED_AGAIN_SECONDS`). A preview, an install and an update
  take only what was found public in those 20 hours, or what the workspace has
  installed already (`installable`); for anything else they answer 409
  `plugin_not_read`, so the page has it read again first. A private source's
  plugins in public repositories keep the two days, since only its sync reads
  them.
  One that nobody can see, or whose name leads to another id, is refused then.
  What is installed stays as it is, and `updateAvailable`, only a commit's id,
  is said whether or not its files are offered (`isOffered`).
- **When a sync runs.** As an owner or admin connects a private source or
  presses Sync now (at most once in ten minutes per source, a public one's
  whichever workspace asks); about once a day, and a kept list every 18 hours
  (`KEPT_SYNC_SECONDS`), so that its repository was always found public within
  20 hours and its own plugins take no call to install; and, for a private one,
  on a signed push webhook for its repository (at most once a minute; a push
  that comes sooner waits for the next round). `startPluginSyncs` (`compose.ts`,
  called by `main.ts` alone) runs a round at once and every ten minutes. A
  round starts with an empty listing for a kept list that has none
  (`ensureListings`), which is due: that is its first load, with a normal
  sync's states, words and next time. Then it syncs the kept lists, and after
  them at most `LINKS_PER_ROUND` (4) links, of those something is installed
  from.
- **What a public sync reads.** The list, then only the plugins some workspace
  installed where there is something to ask (the entry leads elsewhere now,
  names a branch, or was refused), and, of a kept list, the folders of its own repository, from
  the archive its list came in, so with no call more. Every other row stays
  while its entry is word for word the same, one read since the sync began
  included, and goes when it changed.
- **How a sync reads its entries** (`shared/pluginSync.ts`, `syncEntries`, for a
  public list's, one opened plugin and a private source's). It has the list, finds where each entry leads, and downloads only folders
  not stored yet, a few at a time, storing each batch before the next. Then it
  reads each plugin back, one at a time, to parse it. One sync reads at most
  `SYNC_LIMITS` (300 plugins, 64 MiB of text, five minutes). What is past them,
  or a limit of GitHub's stops, is left for the next sync: the marketplace says
  how many, and a private one names a few. The next one takes the longest unread
  first. An entry is read whole or left as it was, and one whose words changed but
  was not read yet is `pending`. Asking GitHub ends at 60% of the time, so downloads
  always get some. An entry that pins a commit its repository lacks is refused
  alone: a private repository is lost only when it cannot be found itself.
- **One plugin GitHub never answers for costs little.** When that is all a sync
  left, the list is synced again in an hour, three times
  (`SILENCE_RETRY_SECONDS`, counted from `sync_round_at`), and then daily
  (`isSilenceOver`). That ends the round of syncs, so branches are asked again
  too. A public list is no failure for it and says nothing of it, unless it is
  a kept list's own folder, which is read for everyone. A workspace that
  installed the plugin is told in its own view of the source's `problems`
  (`unreadOf`).
- **A list that workspaces share names no plugin in its own words**
  (`cutWords`, `leftOutWords`): its syncs read what some workspace installed.
- **A sync that only waits is not a failure.** One a limit stopped (GitHub's, its
  share of reads, or `SYNC_LIMITS`) is kept as `waiting`; one that went wrong
  (GitHub did not answer, the repository or its list cannot be read) as `failed`
  (`SyncStop`). A page reads both as `syncState: failed`, with `syncWaiting` true
  for the first, and `readCount` of `pluginCount` says how many are read. A
  private source that can no longer be read is a failure, whatever its last
  sync waits for.
- **Nothing half-written is served.** A sync saves its list and entries in one
  transaction, and a page reads them at one moment. A preview or install reads
  where an entry led and what was read of it in one statement, and only while
  the list is of the commit it was shown. Files are read by their digest too.
- **An older list never replaces a newer one.** A sync of a list that a lookup
  had read may wait in its queue. If that list was read again meanwhile, the
  older one is dropped.
- **Two at once.** A sync marks its listing with when it started, and only the
  one so marked may save, so of two processes one syncs, and one that was cut
  off (`SYNC_CUT_OFF_SECONDS`, 30 minutes) and replaced saves nothing. A
  repository is known by its id on GitHub: a rename is followed, and another
  that took its name is never read for it.
- **No workspace can stop another's syncs.**
  - Syncs wait in lanes (`createLanes`): each workspace has its own, the daily
    round of public ones has its own, and three lanes run at once.
  - A rate limit is its credential's alone: each installation's
    (`createInstallationLimits`), and one for reads with no credential. Until
    it resets, nothing is asked with that one, and the rest go on.
  - Reads with no credential are shared out (`PUBLIC_READS`): GitHub allows 60
    API calls an hour to a whole server. What people ask for has 44 of them. One
    workspace gets at most 20 calls and 40 downloads, and so does one person
    across every workspace they make (`Asker` is both ids, and nothing more).
    What nobody asked for has the other 16 and takes nothing of people's part.
    They are two parts, and neither takes from the other: 12 are the daily
    round's (2 calls for each kept list, which no link takes, and for each of
    the 4 links of a round), and 4 are the private sources' syncs from a push, a
    change of access or their own daily turn, at most 2 a workspace. One person
    with two workspaces may take all 4 of those, and slow other workspaces'
    private syncs down: that is accepted, since it stops no list, link or
    person, and a person's own Sync now counts for that person. A sync that
    finds none left waits for its next turn. A private source's reads of public
    repositories count for the person who asked for that sync, and never for
    another. A call that was not made is given back: a name nobody has costs one
    call, not two. A lookup that leads to no list is counted too: at most 5 an
    hour a person and 15 a workspace. Past that the answer is still 503
    `github_rate_limited` with its time, in words of its own ("Too many links
    that lead nowhere."), which do not name GitHub. A GitHub token later changes the reader
    `compose.ts` hands the catalog, for API calls only, and these numbers;
    downloads stay without one, so "anyone can read it" is still proved.
  - A workspace has at most `LINKS_MAX` (30) links, those with something
    installed and those looked up in the last two hours, counted as one is
    written (400 `invalid_source` past it).
    It connects at most `PRIVATE_SOURCES_MAX` (30) and installs at most
    `INSTALLED_MAX` (200 plugins, 16 MiB of files for agents and 8 MiB of what
    was read of them), counted as they are written, under an advisory lock of
    that workspace. Every write takes that lock first, then the marketplace's
    row. No list reads a plugin whole (`facts` holds what it shows).

  The limits and shares are kept in memory, per process.
- **How much may be stored** (`shared/pluginRoom.ts`). One rule, `keptOf`, says
  which folders are kept and how many bytes they are: a folder an install or a
  ready entry names is kept, one only a refused entry names is dropped (and
  counts until it is), and each counts once, however many name it. A sync's
  downloads, its save (`withoutRoom`) and every cleanup ask it, so none can
  disagree. A public list may make the catalog keep 512 MiB of text
  (`SYNC_LIMITS.stored`), and so may a private one. Of a link, the plugins that
  were opened and nobody installed hold at most 96 MiB (`SYNC_LIMITS.opened`,
  more than the largest install with all it needs): as another is opened, those
  opened longest ago are not read any more. A workspace's private
  marketplaces and all its installs may make Consola keep 2 GiB, wherever it
  is stored (`workspaceStored`), counted under the workspace's lock. A plugin
  there is no room for is `refused` in words, or its stored version stays when
  it has one, and a private marketplace names it in `problems`. What is installed
  is not touched.
- **What GitHub did not answer for is not read, and never refused.** It says
  nothing of a plugin: a version already stored stays as it was, and one with
  none is kept as `unread`, which no page is shown and which only puts it behind
  the others next time. The sync goes on in an hour, and a plugin that needs one of them has no plan until it is read.
- **A refusal about a repository is asked again.** A repository that was hidden,
  gone, or answered 404 once says nothing of a plugin's files. So its refusal is
  kept with no folder and no commit (`isUnread`), and is asked again: by the next
  opening after 20 hours, or after a Sync now, and, of an installed plugin, by
  every sync, so its updates are found once it can be read again. Only files
  that were read and cannot be installed are refused for good, at that commit.
- **A refused plugin costs almost nothing.** Its files are dropped (a private
  one's as the sync saves, the catalog's after the two hours' grace, and never
  while an install or a ready entry is of them). Its digest and words stay
  (`dropped`), so the same entry does not download it again at that commit.
- **What is dropped, and when.** A private source's listing and files go
  in the statement that removes it; a private plugin's files with its last
  install or its update, unless an entry or another install is of them. The
  rest is cleaned in batches, at the end of a sync and every ten minutes,
  across workspaces and with no sync needed: private files unused since the
  last sync that found them, and catalog rows no listing and no workspace has
  used for two hours (`UNUSED_GRACE_SECONDS`).
- **A private repository that can no longer be read** (`isAccessLost`). Its last
  sync found so (`access_lost`), or the workspace no longer holds the
  installation that read it (`installation_id`): both are stored, so nothing is
  asked of GitHub. What is installed keeps working until someone removes it.
  Every preview, install and update from it is refused in words
  (`ACCESS_LOST`, 422 `invalid_plugin`), its entries read `refused`, and it
  offers no update. The next sync that reads it ends this. A signed webhook
  that says the workspace's installation changed syncs its private sources
  at once (`accessChanged`). A GitHub that does not answer says nothing of it.
- **Who may.** Owners and admins look up links, sync and remove sources, and
  install, update and remove plugins (`mayManageConnections`); a member is
  refused (403 `not_allowed`) before anything is read. Every member reads the
  stored sources and their plugins, and the installed plugins with their texts.
  Opening a plugin, and a preview, of an install or of an update, are any
  member's for a public source and, for a private one, only an owner's or
  admin's (`mayReadSource`).
- **GitHub, and only GitHub's two hosts.** `adapters/github/repositoryReader.ts`
  asks `https://api.github.com` and `https://codeload.github.com` alone. It
  follows a redirect itself, a few times and only to those two: an archive only
  to the same repository's archive at the same commit, compared as whole
  strings, and a repository only to itself by its id. It downloads a
  repository's archive at a commit and reads it in memory (`tar.ts`): nothing
  is written to a disk, no link is followed, and only the folders asked for are
  kept, up to factory-spec's caps (`PLUGIN_FILES_MAX`, `PLUGIN_BYTES_MAX`), with
  caps of its own on the download and the archive. A token goes to the API
  alone. An entry whose source is npm, an archive's address, a command or
  another git host is refused in words; nothing else is ever fetched.
- **A credential reads a marketplace's own repository and no other.** Whoever
  writes a marketplace chooses where its entries point, so no entry chooses
  what the workspace's credential reads (`pluginRepositories.ts`). A private
  marketplace's own repository is the one an owner or admin named, opened as
  an `OwnRepository`, whose reads name no repository, with a token for it alone
  (`plugin-read`, contents read, `mintGitHubToken`), found by its id among the
  workspace's own installations, and revoked when the sync ends. Every other
  repository is read by the catalog, as anyone could, and a private one is
  refused in words (`PRIVATE_ELSEWHERE`: "This plugin is in a private
  repository of its own. Add that repository from GitHub to install it.").
  A new marketplace is read with a token when the workspace's installations
  list a private repository of exactly that name, and otherwise as anyone
  could. A private repository the workspace does not cover and one that does
  not exist are both 404 `repository_not_found`.
- **What a person approves is what is installed.** A preview names every
  plugin an install would bring, in order: the plugin, then the plugins it
  needs that the same source lists and the workspace lacks, and what those
  need in turn, at most `DEPENDENCIES_INSTALLED_MAX` (20), each with its
  repository, folder, commit and what it brings; and `missing`, every plugin it
  needs that would not come with it, with why in words. One of them not read yet
  is no such word: there is no plan then (409 `plugin_not_read`), so nobody
  installs a plugin short of what it needs. An install takes
  `{ listCommit, plugins: { <entry name>: { commit, digest } } }`:
  exactly those names, each at exactly that commit and giving agents exactly
  what that digest is of, from the source's list at `listCommit`. A
  name missing, one more, another commit or digest, a plugin it needs installed
  or removed since, or one that could not be had then and can now, is 409
  `plugin_moved`, and nothing is written. The store writes the plugin and those
  it needs in one transaction, or nothing; for a private source it holds
  the source's row and checks the list's commit and each folder's digest
  there. An update is the same, from its own preview.
- **One object says what agents get** (`forRunOf`, factory-spec's
  `pluginForRun`). A preview shows it (`carried`: every file with its text,
  under its skill or shared), an approval names its digest (`forRunDigest`), an
  update is compared by it (`carriedChanges`), and a run's start makes it again
  and holds it to the install's digest. Nothing else of a plugin reaches an
  agent. Each list of an update covers what the digest does, so `unchanged:
  false` is never beside empty lists. When what is stored does not give the
  approved digest (a missing file, a changed row, an older version of what a
  digest is of), the update compares with nothing and says so
  (`beforeUnknown`), the install's page says it (`given`, `notGiven`), runs get
  none of it, and an update at the same commit approves it again. A change of
  `AGENT_RUN_FACTORY_DIR`, or of what `pluginForRun` carries, ends every
  approval. One review shows at most `REVIEW_BYTES_MAX` (8 MiB): a needed
  plugin past it is `missing`, so nobody approves what they were not shown.
- **Pinned.** An install names stored files by commit and digest, and they
  change only when an owner or admin updates it. An update is offered when the
  last sync found the plugin's folder holding other files, or its entry saying
  something else (`updateOf`).
- **Who is trusted is whoever writes the list.** They choose each plugin's
  commit, and GitHub serves a fork's commits, and a pull request's, under the
  repository's name. So the pages and the prompt name the list's repository,
  and say Consola has not checked the commit (`uncheckedCommitOf`) unless it can
  only be the repository's own: a source at its default branch, as GitHub says
  which that is, and a folder of its own repository for which the list chose
  neither a ref nor a commit. A source with a ref, whatever it looks like, says
  it.
- **Every text is untrusted.** A marketplace's and a plugin's texts were
  written in someone else's repository: shown as text, never run and never in
  a log line. An entry's own fields as its author wrote them
  (`MarketplaceEntry.manifest`) are stored, to read a plugin with no
  `plugin.json`, and never answered or logged. A homepage is answered only when
  it is an http(s) address. A failed write never quotes its statement, whose
  values hold files' texts. A plugin's MCP server is `connectable` only
  over HTTP at an https address. Consola runs no plugin's hook, command or
  server.
- **What agent runs read.** `installedPlugins`: each installed plugin with its
  entry's name, the digest approved and how much it gives agents, and a `read`
  of the entry it was approved with, what factory-spec read of it and its
  stored files. A later sync changes nothing a run carries. It reads no
  marketplace and asks GitHub nothing (above, "Agent runs").
- **Tests.** `shared/pluginSync.test.ts` and `shared/lanes.test.ts` hold the
  sync's reading and its queue; `catalog/application/catalog.test.ts` the
  catalog on its real store; `domain/plugins.test.ts` the rules;
  `application/plugins.test.ts` the use cases and the private syncs on the
  real store, with a sync landing between each two reads, over a fake GitHub
  that knows which token covers which repository and a fake catalog;
  `adapters/github/repositoryReader.test.ts` and `tar.test.ts` the reader; and
  `src/pluginsApp.test.ts` the routes, with the real catalog. No test reaches
  GitHub. `src/pluginsPostgres.test.ts` holds what only several connections
  show (no deadlock, no cap passed by two at once), and is skipped unless
  `CLOUD_API_TEST_POSTGRES_URL` names a Postgres database whose name ends with
  `_test`.

## Model keys

A workspace's model keys: the API key its runners hand a harness's CLI, one per
harness (`claude`, `codex`), so its sessions bill the workspace and not a person.
The design is "Cloud · Design: Shared runner pools",
https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38.
The rules are in `company/domain/modelKeys.ts`, the table `workspace_model_key`
in `adapters/persistence/tables.ts` and its store in
`adapters/persistence/modelKeys.ts` (`ModelKeyStore`, in `ports.ts`).

- **What is kept.** One row per workspace and harness (`workspace_id`,
  `harness`, the primary key, a check that the harness is one of `HARNESSES`),
  with the key sealed, `set_by` (a person's id, with no foreign key: rule 2)
  and `set_at` (epoch seconds). No view, answer or report line holds the key
  or its sealed text; a page reads only `ModelKeyView` (`set`, `not_set` or
  `needs_entering`, and when).
- **The key is sealed for its row** (`createBoundSealer`, sealing v2) under
  `CONNECTION_SECRETS_KEY`, with the binding `modelKeyBinding`
  (`<workspaceId>|model-key|<harness>`) as associated data. The text names its
  own key, so the table has no key column. Rotating `CONNECTION_SECRETS_KEY`
  leaves each key unreadable until it is entered again (`needs_entering`).
- **The use cases** (`application/modelKeys.ts`, `createModelKeys`, built in
  `compose.ts` on the one `BoundSealer`, null without `CONNECTION_SECRETS_KEY`):
  `list` (one view per harness in `HARNESSES` order, `configured`, and
  `canManage`), `set` and `remove`. A change checks the caller's role first
  (`mayManageConnections`: a member is `not_allowed` and nothing is written),
  then that a sealer exists (`not_configured`), then the key (`invalid_key`,
  with a `ModelKeyProblem`). A stored row is `set` only while it opens: a text
  copied from another row, a rotated key or no sealer at all reads
  `needs_entering`. Removing a key that is not set is still ok.
- **The routes** (`adapters/http/modelKeys.ts`, `MODEL_KEY_ROUTES`, behind
  `requireCaller`): `GET /api/model-keys` (200 `ModelKeys`, any member),
  `PUT /api/model-keys/{harness}` with `{ key }` (200 the key's view; 400
  `invalid_key` with its `problem`, or `invalid_request` for a harness that is
  not one or a body that is not `{ key }`; 403 `not_allowed`; 503
  `keys_not_configured`) and `DELETE` of the same path (204; 400; 403; 503).
  Every answer says `Cache-Control: no-store`, the caller check's refusals
  included (a middleware runs before it); only the front door's 403
  `bad_origin`, which comes before any route, does not. The body's schema
  checks shape alone; the domain decides what a key may be.
- **Who reads a key.** Only `keyFor` and `harnessesWithKeys`, which open it
  for a workspace and harness (null, or left out, when it does not open). A
  start's facts in the shared pool read `harnessesWithKeys`
  (`createLeasedPool`), and a pool runner's claim reads `keyFor`
  (`claimSession`), the one answer that holds a key (below, "The runner
  pool"), as the design "Cloud · Design: Shared runner pools" (above) says.
  `compose.ts` builds one `createModelKeys` for the Settings routes and the
  pool alike. They trust the workspace id they are given: it must come from
  the app's own records (a session's or a lease's row), never from a runner's
  message. No other answer, log line or view holds a key: a view has no field
  for it, and `modelKeysApp.test.ts` and `runnerPoolApp.test.ts` search every
  answer (a claim's and a renewal's aside) and every line logged, through the
  app's logger and `console` (every level, for the whole file), for one.
- **Who sets them.** Owners and admins, in Settings › Model keys.

## The runner pool

The shared pool ("Cloud · Design: Shared runner pools",
https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38)
is how Consola's own runners serve every workspace. Runners connect out to
the app over HTTPS, so the app never has to reach them: a runner asks for work
by long poll, a session's start waits in line as its lease, and the runner
that claims the lease holds it, renewing it, while it runs the session. A
lease that runs out is offered to another runner, which takes over the
session's sandbox. Read `packages/runner-protocol/AGENTS.md` first: the
requests and answers are its, and it calls the app the cell.

With a runner configured, `compose.ts` builds the pool: the lease store, this
copy's held polls (`createPollWaits`, whose `wake` is `PoolPorts.wake`), the
`PoolPorts` (the pool's settings, with `sweepFrom` the composition's start
plus a lease term), the workspace's model keys (the one `createModelKeys` the
Settings routes use) and a session's git tokens (`sessionGitTokens`, on the
GitHub stores and app), its `SessionPool` at every start site
(`createLeasedPool`, `adapters/runner/leasedPool.ts`: `poolStartFacts`,
`queueStart`, `askToStop`, which never throws there, and the store's
`waiting`), and the runner's routes (below). `Api.pool` (null with no runner
configured) holds the sweep's timer:
`startSweeping()` (idempotent, `unref`'d, every `min(SWEEP_SECONDS, leaseSeconds / 3)`
seconds, `SWEEP_SECONDS` = 5, one sweep at a time: a tick that finds the last
still running skips), `sweepNow()` (one sweep, for tests) and `close()` (stops
the timer, answers every held poll 204 and waits for the sweep in flight; after
it no sweep runs). One `createPoolSweeper` per composed app keeps the grace.
`cloud_session_live_idx` (`created_at`, `id`, where `status` is `starting` or
`running`) serves the sweep's read of live sessions with no lease. The rules
are `domain/runnerLease.ts` (`sweepStep`, `unleasedEnd`, `startRefusal`,
`takesSlot`, `waitingOf`), pure and in whole seconds; the use cases
`application/runnerPool.ts`; the store `adapters/persistence/runnerLeases.ts`,
with `leaseRows.ts`, the bounds of a lease's number and what holding it at a
number is, which the records' store shares.

- **One door.** The runner's routes, under `/api/runner/`, are the only way a
  runner reaches the app, for every workspace. With no runner configured,
  every call to them is 401, `Api.pool` is null, and every start answers
  `no_runner` (`NO_RUNNERS`). Several copies of the app may serve the pool on
  one database: each holds its own polls and its own sweep, and the store's
  compare-and-sets keep them from acting on one lease twice.
- **Configuration.** `RUNNER_SECRET`, `PASS_PRIVATE_KEY` and
  `SESSION_SECRETS_KEY` go together: all three, or none, or the app refuses to
  start, naming each one missing. The session secrets key seals what a
  session's host needs to be reached (below, "The session gateway"), which
  only a runner reports. `config.ts` checks that the secret is at least 32
  printable characters with no space, and that the pass key is a JSON object;
  `createPassSigner` refuses one that is not an Ed25519 private key, as a
  `ConfigError`, when `composeApi` imports it. The pool also reads
  `RUNNER_SECRET_PREVIOUS` while the secret is rotated out
  (`RunnerConfig.secrets`, the current one first; never without
  `RUNNER_SECRET`, and never equal to it or to `GATEWAY_SECRET` or
  `RELAY_SECRET`), then `SHARED_POOL_MAX_SESSIONS` (1 to 100, default 5),
  `SHARED_POOL_START_WAIT_MINUTES` (1 to 120, default 15, held as
  `startWaitSeconds`) and `RUNNER_LEASE_SECONDS` (6 to 600, default 90), as
  `PoolConfig`. It needs `CONNECTION_SECRETS_KEY`, since every claim opens a
  sealed model key. A `RUNNER_WORKSPACE_ID` left set is a `ConfigError` that
  names it (a blank one is unset): nothing reads it, and the pool serves every
  workspace. No problem quotes a secret or a key, and `describeStartupFailure`
  hides them.
- **The tables.** `runner_lease`, one row per session from its start's place
  in line until its runner releases it or the sweep removes it, which may be
  after the session ended, keyed by its session (a foreign key to
  `cloud_session`, cascading), with its `workspace_id`: its pool and harness,
  its `number`, its holder (`runner_id` with `expires_at`, both or neither)
  and a holder's last renewal (`renewed_at`: a start's claim, then each
  renewal; a takeover's claim leaves it), whether it is a takeover
  (`takeover`), its place in line (`queued_at`) and last offer
  (`offered_at`), a person's stop
  (`stop_asked`, and when its holder was told, `stop_told_at`), the sandbox it
  runs in, its git pin, the last git token it handed out, sealed under
  `SESSION_SECRETS_KEY` (`git_token_sealed`, never the token), with the number
  it was handed out at (`git_token_number`), and the agent run it starts as JSON text
  (`agent_run`), which only a claim reads: it holds the factory's files, which
  a renewal, an update, a batch or the sweep never need. `pool_runner`, a
  runner of a pool as its long poll last said: its harnesses as JSON text, its
  free slots, whether it takes sessions over and when it last asked. It is the
  one exception to the first rule (`WORKSPACE_FREE_TABLES`, above, "Every
  company table carries its workspace id"): the shared pool serves every
  workspace, so its runners belong to none. Where a record's copy stands, for
  a runner that takes the session over, is the record's (below, "An ended
  session's record").
- **The number.** A lease's `number` moves on with every claim and every offer
  for takeover. A claim, a holder's changes and the sweep's are
  compare-and-sets on it, so a change made at a number the lease left changes
  nothing. Putting a start in line, offering work and a person's stop are
  guarded otherwise:
  - an offer is one statement per kind of work (a stop the holder was not
    told, then a takeover for a runner that takes them, then the oldest start
    it can run), which picks its lease `for update skip locked`, so two copies
    of the app never offer one lease at once. An offered lease is not offered
    again for `OFFER_HOLD_SECONDS`, and a start's offer counts as one of its
    workspace's slots meanwhile;
  - a claim moves the offered number on by one, and answers the agent run the
    start was queued with beside the lease. The same runner's claim made again
    (its answer lost on the wire) is answered the same lease, even when its
    first claim took the workspace's last slot while the one made again waited
    for the lock: at the cap a claim is judged on the lease as it stands, never
    answered `taken` outright. A start's claim re-checks the workspace's cap
    under the workspace's lock in the pool (`pg_advisory_xact_lock`) and is
    `taken` when no slot is free, so the cap is strict; a takeover's claim, and
    a claim made again, hold their slot already;
  - a renewal, a release and `heldBy` act only at the holder's runner and
    number. `setSandbox`, `pinGit` and a record's writes act at a held number
    and check no runner: their callers check `heldBy` first, and at a held
    number the holder is fixed. The sweep's `offerTakeover` acts only on a
    lease held at the number it read, and its `remove` at that number, each
    also only at the expiry it read (`expires_at` is not distinct from it),
    which a renewal moves;
  - a person's stop (`askStop`) holds the lease's row while it judges it: it
    removes a start nobody holds, so nothing ever claims it, and marks a held
    lease or an offered takeover, so its holder hears `stop` and a takeover of
    it is offered no more;
  - a renewal answers `stop` when a person asked to stop the lease, or its
    session ended or is gone, whatever ended it, so a runner never keeps a
    sandbox for a session the app holds ended.
- **A holder's writes.** A record's batch or seal under a lease locks the
  lease's row at its number in its own transaction, and keeps nothing when no
  runner holds it there (`lease-lost`), so a runner cut off by a takeover never
  lands one, even one that races the claim. An update is checked with `heldBy`
  before it applies (`applyLeasedUpdate`), not in its transaction, so a late
  one racing a takeover can still land, an end included. That is accepted: a
  status is a compare-and-set, and the new runner says it again.
- **The routes** (`adapters/http/runner.ts`, declared in `runnerContract.ts`,
  `RUNNER_ROUTES`), which a pool's runner calls over HTTPS, the protocol's
  calls (`packages/runner-protocol/AGENTS.md`, "The pool's calls"):

  | Route | Answers |
  | --- | --- |
  | `GET /api/runner/work?runnerId&slots&harnesses&takeovers` | 200 `RunnerWork`, 204 after up to `WORK_POLL_SECONDS`, 400, 401, 503 |
  | `POST /api/runner/sessions/{sessionId}/claim` | 200 `RunnerSessionClaim`, 409 `lease_taken`, 410 `session_ended`, 503, 400, 401, 413, 415 |
  | `POST …/renew` | 200 `RunnerRenewal`, 409 `lease_lost`, 503, 400, 401, 413, 415 |
  | `POST …/update` | 204, 409 `lease_lost`, 503, 400, 401, 413, 415 |
  | `POST …/record/batches` | 200 `RunnerRecordAnswer`, 409 `lease_lost`, 503 (nothing kept: send it again), 400, 401, 413, 415 |
  | `POST …/record/seal` | as a batch |
  | `POST …/release` | 204, 409 `lease_lost`, 503, 400, 401, 413, 415 |
  | `POST …/give-up` | 204, 409 `lease_lost`, 503, 400 (a takeover's too), 401, 413, 415 |

  Each checks, in this order, and the first that refuses answers:
  1. `Authorization: Bearer <a pool token>`, by the route's own middleware
     (`secretAdmission` over `RunnerConfig.secrets`, every token compared as
     SHA-256 hashes in constant time each time), else 401 `runner_refused`
     with `WWW-Authenticate: Bearer`, before anything else is read. With no
     runner configured every call is 401;
  2. the body's size (`RUNNER_BODY_MAX_BYTES`, 64 KiB, for a claim, a
     renewal, a seal, a release and a give-up; an update `RUNNER_UPDATE_BODY_MAX_BYTES`,
     the protocol's `SESSION_UPDATE_MAX_BYTES`, 4 MiB, since an agent run's
     report alone can pass 80,000 characters; a batch
     `RUNNER_RECORD_BODY_MAX_BYTES`, the protocol's largest batch and 64 KiB),
     else 413 `too_large` before it is read;
  3. JSON, as every route takes it (the front door: 400 `invalid_request` for
     a body that does not parse, 415 `unsupported_media_type` without a JSON
     content type), and the contract's shape (400);
  4. the protocol's reader, else 400 `invalid_request`, its reason logged on
     one line, control characters taken out and cut to 200 characters (it
     quotes a field name the runner chose), never the body;
  5. the lease, at the runner and the number the call names: a renewal, an
     update, a batch, a seal and a release are 409 `lease_lost` unless that
     runner holds the lease there, and change nothing; a give-up names the
     number its claim was made at, and is 409 `lease_lost` unless that runner
     holds the lease at the next one, the number its claim was answered; a
     claim is 409 `lease_taken` or 410 `session_ended` (below).

  Every answer is `Cache-Control: no-store`. A store that fails is 503
  `unavailable`, logged at `error` by the route and the ids, with what it
  threw as `err`.
- **What each answer tells a runner.**
  - The work: `start` is a session to claim at the number named, offered to
    this runner alone for `OFFER_HOLD_SECONDS`; with `takeover`, one whose
    runner went away, to run on in the sandbox its claim names. `stop` is a
    session it holds that is to stop (a person stopped it, or it ended): it
    stops the sandbox, seals the session's record and lets go of the lease,
    and hears it once. 204 is no work: it asks again at once. 503: it asks
    again.
  - The claim: 200 is the session's to run, with the lease, the start, the
    model key, the git token and, for a takeover, where the record's copy
    stands; it renews before `leaseExpiresAt`. 409 `lease_taken` (another
    runner was first, the number moved on, or the workspace has no free
    slot): it drops the offer and asks for work again. 410 `session_ended`
    (a person stopped it, its credentials failed at the claim, or the app
    holds no such session): it drops it and starts nothing. 503: it claims
    again at the same number, and is answered the same lease.
  - The renewal: 200 holds the lease to the new `leaseExpiresAt`; `stop: true`
    is a stop, as above; a `gitToken` replaces the last.
  - An update, a release, a give-up: 204 is taken. A batch or a seal: the record's answer
    (`record.ack`, `record.resend` from the first the copy lacks,
    `record.refused`); 503 is nothing kept, sent again.
  - 409 `lease_lost`, on any call under a lease: another runner took the
    session over, or the lease was let go or removed. Nothing changed, and
    nothing it sends about the session lands again: it drops the session (a
    runner that took it over runs on in the same sandbox).
  - 400 and 413 are the runner's own mistake: sending the same again is
    answered the same. 401: its token is not one of the pool's, or the
    deployment has no runner configured.
- **The timing** (whole seconds). A lease holds for `RUNNER_LEASE_SECONDS`
  (90 by default, the protocol's `LEASE_SECONDS`) from its claim and from each
  renewal; the protocol's runner renews every 30 s, so at the default three
  missed renewals lose it. A poll is held up to `WORK_POLL_SECONDS` (25) and
  looks again on every change this copy makes and at least every second, so
  a start made through another copy reaches it within a second or so. An
  offered start waits `OFFER_HOLD_SECONDS` (10) for that runner's claim
  before it is offered again. A pool is online while a runner asked for work
  within `RUNNERS_ONLINE_WITHIN_SECONDS` (60). A start waits in line at most
  `SHARED_POOL_START_WAIT_MINUTES` (15), then ends `start_waited_too_long`. A
  held lease that ran out is offered for takeover until
  `TAKEOVER_WITHIN_SECONDS` (600) after a holder last renewed it (a
  takeover's claim is no renewal), then its session ends `runner_lost` (at
  once, with no sandbox to take over). A start's claim
  whose GitHub does not answer is 503 for half a lease term after the claim,
  then the start ends `github_unavailable`. A renewal brings a fresh git token
  once the last has less than `GIT_TOKEN_REFRESH_SECONDS` (15 minutes) left.
  The sweep runs every `min(SWEEP_SECONDS, leaseSeconds / 3)` (5 by default),
  acts on nothing for a lease term after the app starts (`sweepFrom`), nor for
  a lease term after a gap longer than a lease, a sweep whose reads failed or
  one whose every act threw, and forgets a runner that has not asked for an hour
  (`RUNNER_FORGOTTEN_AFTER_SECONDS`).
- **The long poll** looks for work at once (`lookForWork`), then again on
  every change this copy makes (`PollWaits.wake`) and at least every second
  (`waitForChange`, for other copies' changes), until `WORK_POLL_SECONDS`
  have passed, then answers 204. A wake reaches only the polls that wait: one
  that comes while a poll is looking wakes nothing, and that poll's next look,
  within a second, finds the change. A poll whose runner went away (the
  request's abort signal) stops looking. A look that fails is 503, whenever it
  fails, the first or a later one. `closeAll` has every held poll, and every
  one after, answer 204 at once, for a copy that shuts down, each with
  `Connection: close`: a runner that asks again at once on a kept-alive
  connection would otherwise hold the server open, and `server.close()` would
  never finish.
- **The claim** (`claimSession`, `application/runnerClaims.ts`) is
  `claimLease`, then the workspace's model key for the session's harness
  (`keyFor`, by the lease's workspace), then, for a session with a repository,
  its pin (the lease's, else `pin`) and a token (`mint`), kept on the lease
  with when it runs out (`pinGit`). The answer is the protocol's
  `SessionClaim`: the lease, when it runs out, the `session.start` (the
  repository only when there is one, the pass key's public half, and the agent
  run the start was queued with, never the row's), the key, the token (null
  exactly when there is no repository) and the takeover. A claim made again at
  the same number (its answer lost on the wire, or a runner that claims again
  while the app does not answer) is answered the same token, opened from the
  lease (`keptAtClaim`), while it has `GIT_TOKEN_REFRESH_SECONDS` left, and
  GitHub is asked nothing: each claim made again once minted a token of its
  own, and every one before it was left live for its hour with nobody holding
  it (24 in an hour's dev log). A token kept at another number (a takeover's
  claim moves the number on), with less left, or that no sealer opens (a key
  rotated meanwhile) is minted again, and the new one kept in its place, as a
  renewal's fresh token is. With no sealer nothing is kept, and each claim
  mints. Known limit: a claim made again while the one before is still
  minting (the runner's call timed out first) finds no token kept and mints
  its own, and the first is left live for its hour. Closing it would hold the
  lease row's lock across the mint, which reads the installation and records
  itself through the app's database outside that transaction, so on PGlite,
  one transaction at a time, it would wait on itself; it is a follow-up. The
  token is opaque
  to the app: it hands GitHub's on as GitHub gave it, and the protocol reads
  it as visible ASCII up to `GIT_TOKEN_MAX` (GitHub's stateless installation
  tokens are about 520 characters). A start whose credentials fail ends at its claim, `failed`,
  with the runner's claim let go (`release` at the claimed number) and 410
  `session_ended`: no key `no_model_key`; a repository no installation of the
  workspace covers, or a token GitHub refuses, `repository_not_offered`.
  GitHub not answering the pin or the mint is 503 `unavailable`, and the
  runner claims again, until half a lease term has passed since the claim
  (`renewedAt`, which a claim made again leaves as it was); then the start ends
  `github_unavailable` the same way, so the person reads why, never
  `runner_lost`. A takeover's claim keeps answering 503: its lease runs out,
  and the sweep offers it again or ends it. A takeover's claim leaves
  `renewedAt` at the last renewal of the runner it takes over from, so the
  takeover window counts from there however often the session is claimed and
  never renewed, until its new holder renews it.
- **A claim given up** (`giveUpClaim`, `POST …/give-up`, the protocol's
  `GiveUpCall`). A runner whose reader refused a claim's answer (a 200) gives
  the claim up at once, rather than claim again for a lease term, since the
  app would answer the same and the reader refuse it again (`claim_unreadable`,
  2026-12-07: a protocol that capped a git token at 255 characters refused
  every claim with GitHub's stateless tokens, and each such run read "went
  away"). The call names the number the claim was made at, since the runner
  could not read the lease it was answered, and the field the reader refused
  (`gitToken.token`), a field's path and never a value. When that runner holds
  the lease at the next number, the session ends `failed`,
  `claim_unreadable`, the lease is let go (and the polls woken), and a record
  held unsealed is sealed `unfinished` (a claim never read copied none); the
  field is logged at `error` on the line that says so, with the session's id
  as `sessionId`. A store that fails is 503, and the
  runner gives it up again; any other number or runner is 409 `lease_lost`
  and changes nothing. A takeover's claim is never given up: its session ran
  before it, and `claim_unreadable` says nothing ran. The runner leaves such a
  claim to run out, and the app refuses one anyway (400 `invalid_request`,
  logged at `warn`, from the lease's own `takeover`, which `heldBy` reads with it), so
  the sweep offers the session again or ends it `runner_lost`, as any takeover
  its runner never renewed. A runner deployed before this app hears 404 for
  the call and tells it nothing more, so the lease runs out as a takeover's
  does. `runner_lost` stays for a runner that went away.
- **The renewal** (`renewSession`) is `renewHeldLease` (its `stop`), and, for
  a session that goes on with a pinned repository whose last token has less
  than `GIT_TOKEN_REFRESH_SECONDS` (15 minutes) left, a fresh token, kept on
  the lease. A mint refused because the repository is no longer the
  workspace's (`installation-gone`, `installation-not-found`, `not-covered`,
  `refused`) ends the session `failed`, `repository_not_offered`, asks its
  lease to stop and answers `stop: true` (the lease itself is renewed). GitHub
  not answering, a token not as asked or no app on this server is logged by
  ids, and the renewal goes on without a token: the next one tries again. A
  rate limit is never a gone installation, so it never ends a working session.
- **The secrets.** The workspace's model key and every git token reach the
  claim's and the renewal's answers alone: never a log line, another answer, a
  session's row or its record. The lease keeps the last token it handed out
  sealed alone, and only a claim reads it. `runnerPoolApp.test.ts` searches every answer
  and every line logged for them.
- **The sweep** (`sweepPool`), which the composition runs on a timer
  through `createPoolSweeper`, with a runner configured. Each item is on its
  own: one that fails is logged at `error` by its ids and its code, with what
  it threw as `err` and never what a record holds, and left to a later step
  or sweep.
  - **Nothing before `sweepFrom`.** After the app was away longer than a
    lease, every lease has run out. The runners get one lease term to renew,
    and until then a sweep takes over, ends, seals and forgets nothing, so a
    session whose runner is alive is never taken from it for the app's own
    absence. It still reads the pool, so it can say whether its reads failed.
  - **The grace moves on with an outage** (`createPoolSweeper`, the one the
    timer calls, never `sweepPool` alone). It starts at `settings.sweepFrom`,
    and `sweepFrom` becomes `now + leaseSeconds` (never earlier) when a sweep's
    read fails, when every act on an item a sweep tried threw (at least one
    tried; a compare-and-set that did not land is no throw, and one failing
    item among others that land moves nothing, so one bad row never halts the
    pool), or when more than a lease term passed since the last good sweep
    ended: the app could not have served renewals, so a database outage longer
    than a lease takes nothing over when it ends. The gap is checked before the
    sweep acts, and counted from when the last good sweep ended (its clock,
    never before its `now`), so a sweep slower than a lease term is no gap. The
    sweeper holds its state in a closure, takes `now` from its caller and sets
    no timer.
  - **Each lease, by `sweepStep`.** A held lease that ran out is offered for
    takeover (`offerTakeover`, the polls woken once). With no sandbox, or
    `TAKEOVER_WITHIN_SECONDS` (10 minutes) after its last renewal, it ends its
    session `failed`, `runner_lost` instead, and so does a takeover nobody
    claims in that time. A start that waited `startWaitSeconds` ends
    `start_waited_too_long`. A lease whose session ended goes, with its record
    sealed, once no runner holds it ahead of its expiry. Ending or letting go
    removes the lease first; only when that lands does it end the session and
    seal its record `unfinished` by Consola. Each acts on the lease as read,
    its number and its expiry, so two sweeps at once act once, and a read that
    another sweep, a claim or a renewal acted on since changes nothing: a
    holder that renews between the sweep's read and its act keeps its lease.
    What fails once the lease went is picked up by the steps below, in the same
    sweep or a later one; a `start_waited_too_long` whose end failed so ends
    `runner_unreachable` there.
  - **Live sessions with no lease** (`unleasedLive`, by `unleasedEnd`): a
    `running` one ends `runner_lost` at once (its lease went without its end),
    a `starting` one `runner_unreachable` once it was made `startWaitSeconds`
    ago.
  - **Records with no lease** (`listUnleasedUnsealed`) of a session that ended
    are sealed `unfinished` by Consola, with the session's end: no runner
    holds the session, so none will seal it (below, "An ended session's
    record").
  - **Runners** that did not ask for work within an hour are forgotten
    (`RUNNER_FORGOTTEN_AFTER_SECONDS`).
- **Tests.** `domain/runnerLease.test.ts` holds the rules,
  `runnerLeases.test.ts` the store's compare-and-sets,
  `application/runnerPool.test.ts` the use cases and the sweep,
  `application/runnerClaims.test.ts` the claim's and the renewal's
  credentials, and `adapters/runner/leasedPool.test.ts` the `SessionPool` over
  them, each on the real store; `adapters/http/runner.test.ts` the long poll's
  timing, on fake timers (a wake looks again at once);
  `src/runnerPoolApp.test.ts` the pool end to end on the app composed with a
  runner configured (`startApi({ pool: true })`), served on a loopback port
  as `main.ts` serves it, a runner plain `fetch` against it and GitHub stood
  in for on loopback, each answer read with the contract's schema and the
  protocol's readers. Its refusals run in process; its eight numbered cases
  are a session's way over HTTP: no runner online, then one poll; a held
  poll on this copy and on a second copy composed on the same database
  (`restart`); a claim and the same claim again; a session run to its seal
  and let go; a person's stop, held and in line; a workspace's cap; a lease
  run out and swept, with the old runner refused and a takeover claimed
  (`RUNNER_LEASE_SECONDS=6`, `Date` alone faked, `sweepNow()`); the secrets
  (the app's logger, every `console` level and the process's streams, for
  every test, the app's closing included, every answer, and every row of
  every table). With no
  runner configured, `Api.pool` is null.
  The use cases' own tests run on a fake `SessionPool`
  (`application/sessionPool.test-helpers.ts`).

## An ended session's record

A cloud session's conversation lives in its sandbox's memory, and the sandbox
stops after ten idle minutes. Its runner copies the session's record out as it
runs, in numbered batches, and seals it when the session ends; the app keeps
it and serves it back, so a page can show a conversation whose sandbox has
stopped. The messages, the caps and the rule each message is judged
by are `@consola/runner-protocol`'s (`packages/runner-protocol/AGENTS.md`,
"Copying a record out"), which is authoritative: this is the cell's side of
it. The rules are in `company/domain/sessionRecord.ts`, the use cases in
`company/application/sessionRecords.ts`, the store in
`company/adapters/persistence/conversationRecords.ts`.

- **Opaque.** The app reads a record's frame with the protocol alone
  (`readRunnerMessage`, `judgeConversationRecordMessage`,
  `sealConversationRecordParts`) and never opens an event, so a new kind of
  item needs no deploy of the app, and it imports no conversation package
  (above, "The dependency rule"). Nothing logs what a record holds: a line
  names ids, numbers and the protocol's reasons, which name fields.
- **The tables**, each with its `workspace_id`: `conversation_record`, one row
  per session, made with its first batch and gone with the session (a foreign
  key to `cloud_session`, cascading), holding the copy (`held`, `bytes`,
  `sealed`), the events and app documents its batches carry (`events_held`,
  `documents_held`, which with `held` and `bytes` say where the copy stands,
  `RecordCopyPoint`, for a runner that takes the session over: `pointOf`, and
  a lease's claim) and, once sealed, who sealed it (`sealed_by`: `runner` or
  `consola`), why the app refused the copy if it did (`refusal`), and the
  record as the JSON text its sealer wrote (`record`, with the app documents
  it leaves out in `dropped_app_documents`), or why its parts could not be put
  together (`unreadable`); `conversation_record_batch`, the part each batch
  carried, as JSON text, until the seal; and
  the MCP app documents a sealed record keeps beside it, in
  two tables: `conversation_record_app_document_content`, a row per distinct
  document of the record (`sha256`, `bytes`, and its bytes, `content`, `bytea`,
  since a document may hold NUL), and `conversation_record_app_document`, a row
  per entry it keeps (`attachment_id`, `sha256`, the declared `csp` as JSON
  text or null), which refers to its bytes by their hash. t3 saves a fresh
  document under a new id on every call of an app's tool, so an app called
  often makes many entries of the same bytes, kept once. Both are written with
  the seal, in runs a statement can bind (Postgres takes at most 65,535
  parameters), and gone with the record. Text, never `json` or `jsonb`, which
  refuse the `\u0000` escape an event can hold. Check constraints hold the
  rules on the row as a backstop.
- **Whose.** A message counts only from the runner holding the session's
  lease at the number its call names (`receiveLeasedRecord`, checked with
  `heldBy` before the copy is read, once the protocol's reader has read the call's body), as an update does: any other call is 409
  `lease_lost`, and no copy is touched. The call's path names the session,
  and the protocol's reader refuses a message about another one (400).
  `receiveRecordMessage` itself answers a message for a session the app does
  not hold with `record.refused` (`NO_SUCH_SESSION`). A session's status does
  not matter: its record is sealed after it ends.
- **Under a lease.** The runner writes under its lease's number
  (`RecordWriter.lease`), and each write keeps nothing when no runner holds
  the lease there (`lease-lost`; above, "The runner pool"), checked again in
  the write's own transaction. Only the app's own seal of a record no runner
  will seal (`sealUnfinished`, below) writes under no lease (`null`).
- **Each message** (`receiveRecordMessage`) is judged by
  `judgeConversationRecordMessage` against the copy the app holds
  (`EMPTY_CONVERSATION_RECORD_COPY` before the first batch), handed the batch
  it holds at that number only for an unsealed copy below `held`:
  - `keep`: a batch is kept with the copy that holds it in one transaction, a
    compare-and-set on the copy it was judged against, then acknowledged.
    `events_held` and `documents_held` move with it, in that transaction, by
    what the batch itself carries, counted by the protocol's rule
    (`pointAfter`: its part's events and app-document entries, never its
    chunks), so a batch is counted once or not at all. A
    seal puts the record together (`sealConversationRecordParts`), keeps it
    with the sealed copy and drops the batches, in one transaction, then
    acknowledges it, so a later message below its last is acknowledged without
    being compared. A record whose parts cannot be put together is sealed
    `unreadable` all the same, and its seal refused: the app could never keep
    it. The app documents the record leaves out are logged, by place and
    reason, and kept with it. A document's bytes come in the parts' chunks
    (`appDocumentChunks`), which the seal gathers by hash
    (`gatherAppDocumentTexts`) and checks against each entry, the length and
    the SHA-256 (`keepAppDocuments`, with `RecordCopyPorts.sha256`, which
    `compose.ts` builds on `node:crypto`), each hash's text measured and
    hashed once however many entries name it: an entry whose bytes did not
    come, did not come whole or are not its own is left out and named, and so
    is one past the 1,000 entries or the 100 distinct documents a record keeps
    (`CONVERSATION_RECORD_APP_DOCUMENTS_KEPT_MAX`,
    `CONVERSATION_RECORD_APP_DOCUMENT_CONTENTS_KEPT_MAX`), so an agent that
    prints entries by the hundred thousand still seals a record, and what the
    seal writes is bounded by the record's own bytes. Every entry the record
    keeps is kept, and each distinct document's bytes once, in the seal's
    transaction. The log line names the first ten left out and counts the
    rest. The bytes are opaque: nothing reads the HTML;
  - `repeat`: the ack of the last message held; `ahead`, a gap: a
    `record.resend` from the next it takes, never a refusal;
  - `refuse`: what the copy holds is sealed at once (`sealWith`: `too-large`
    for the cap, `unfinished` otherwise) with the app's own end
    (`consolaEnd`: when the session ended, or now while it runs) and the
    reason kept as `refusal`, then `record.refused` is answered. The copy
    comes back sealed, so what was still in flight is acked below its last
    and refused past it, never sealed again.

  An answer is sent only once what it answers is kept. A write that finds the
  copy moved, or a store that fails, answers nothing: the runner sends the
  message again. A write whose lease was lost answers `lease-lost`, for the
  pool's call to refuse.
- **The size cap** is the protocol's `CONVERSATION_RECORD_MAX_BYTES` (32 MiB,
  its batches together, as `conversationRecordBatchBytes` counts them), which
  the judge applies: the batch that would pass it is refused with its reason,
  and the record sealed `too-large` with what it held.
- **No runner will seal it** (`sealUnfinished`): once a session's lease is
  gone, no runner holds the session, so none will seal its record. The app
  seals what it holds `unfinished`, with its own end, under no lease: when a
  runner lets go of the lease (`releaseLease`), and in the pool's sweep, for
  every unsealed record with no lease of a session that ended (above, "The
  runner pool"). One it cannot seal now is logged and left for a later sweep.
  Never at a session's end while its lease is held, which would seal a record
  its runner is still copying and refuse the runner's own seal.
- **The route** (`GET /api/cloud-sessions/{sessionId}/record`,
  `getCloudSessionRecord`, `getSessionRecord`), behind `requireCaller`, for a
  session the caller sees (`isSeenBy`: their own, or an agent run of the
  workspace), else 404 `not_found`. It answers `CloudSessionRecord`, by its
  `state`: `none` (no part of one held: nothing copied yet, or nothing ever
  will be), `copying` (not sealed yet), `sealed` (the `record` as its sealer
  wrote it, opaque in the contract, which a reader of items opens with
  `@consola/conversation`'s envelope; `sealedBy`, `refusal` and
  `droppedAppDocuments`; the record's own `cutOff` says whether it is whole)
  or `unreadable` (its `reason`). A sealed or unreadable record never changes.
  - **The record is never parsed.** The store reads a record's facts
    (`recordOf`) apart from its text (`recordTextOf`), and the route splices
    that text, as the sealer wrote it, into the answer after the facts
    (`sealedRecordBody`): parsing and writing back up to 32 MiB would hold the
    one event loop, the runners' calls included, for every read. The answer
    is built as text, so it is the route's one cast past `app.openapi`'s typed
    answers (with the 304's, whose body is `null`); the HTTP suites read it
    back with the contract's schema.
  - **A sealed answer is kept by the browser.** It carries an `ETag`
    (`sealedRecordTag`: `SEALED_RECORD_ANSWER_VERSION`, moved whenever the
    answer's shape changes, and the messages the copy holds, which a sealed
    copy never changes) and `Cache-Control: private, immutable`; a read that
    names the tag (`If-None-Match`, weakly, `*` included) is 304 with no body,
    and the record is not read at all. Every other state carries neither.
  - **`none` can be for good**: no batch was ever kept. `copying` lasts while
    the session's lease is held, and the sweep seals it once the lease is gone
    (above). A reader polls them while the session runs and for a grace period
    after it ends (a few minutes), then stops and says the record was never
    kept.
- **Tests.** `application/sessionRecords.test.ts` holds the rules on the real
  store, the cap with full-size batches included, and a takeover's old runner
  keeping nothing; `conversationRecords.test.ts` the store's compare-and-sets,
  its counts and its lease check; `adapters/http/cloudSessions.test.ts` the
  route; and `runnerPoolApp.test.ts` the record end to end, copied and sealed
  over the runner's calls and read back on the route.

## The session gateway

A cloud session's chat reaches its host through the session gateway
(`apps/session-gateway`, its own `AGENTS.md`), a small service deployed apart
from this app, so a deploy here never drops an open chat. Each running
session is reached at an address of its own, and the browser never sees its
sandbox's.

- **The host's headers.** A locked sandbox answers 403 unless every request
  carries its credential (E2B's traffic token). The runner reports it with the
  host's address, as `session.update`'s `hostHeaders`
  (`@consola/runner-protocol`), and `applyRunnerUpdate` keeps it sealed in
  `cloud_session.host_headers` (`sealHostHeaders`, `application/hostHeaders.ts`:
  the JSON of the headers, AES-256-GCM under `SESSION_SECRETS_KEY`; null for
  none), replaced with each address it comes with. It never rides with a
  `CloudSession`: the store strips the column (`toSession`), and only
  `findWithHost` reads it, for the app's own calls to a host (a follow-up adds
  the headers, `HostChannel`) and the gateway's route. `openHostHeaders` gives
  `{}` for none and null for headers it cannot open (another key, or changed),
  and a call then reaches nothing: a follow-up is `host_unreachable`, a route
  503. Nothing logs them.
- **Why a key of its own**, not `CONNECTION_SECRETS_KEY`: a sandbox's
  credential lives as long as its session, where the connections' key keeps
  every factory's Slack app and every workspace's model keys; and neither
  sealer opens what the other sealed. A runner reports a session's host
  after each claim of it: once as the session starts, and again when another
  runner takes it over. So a new `SESSION_SECRETS_KEY` leaves the sessions
  running then unreachable through the gateway until they end or are taken
  over, and costs nothing after them.
- **Configuration.** `GATEWAY_SECRET` (at least 32 printable characters with
  no space, as the runner's) and `SESSION_GATEWAY_URL` go together: both, or
  neither. The URL is an origin whose host starts with `{session}.`
  (`https://{session}.sessions.consola.dev`; in development
  `http://{session}.sessions.localhost:3200`, which browsers send to loopback
  with no DNS), checked by `config.ts`. `gatewayAddresses`
  (`adapters/http/gateway.ts`) fills `{session}` in with the session's id and
  its tag, `<id>-<tag>` (`gatewayAddressOf`, `domain/sessionGateway.ts`): the
  first 80 bits, in hex, of the HMAC-SHA256 of the id under a key derived from
  `GATEWAY_SECRET` (HKDF-SHA256, no salt, `GATEWAY_ADDRESS_INFO`), which the
  gateway checks offline before anything else. t3's client reads a host's
  descriptor first, with no token, so without the tag anyone could spend the
  gateway's lookups (and this app's time) by naming made-up sessions. An id
  that cannot stand in a host's label with its tag (lowercase letters, digits
  and inner dashes, 42 at most; every UUID is one) has no address. With
  neither setting, no gateway is admitted and a pass names the sandbox's own
  address.
- **What a browser is given.** With a gateway, a pass's `hostUrl` and every
  session answer's (`shownSession`: start, list, read, stop) are the session's
  gateway address, never its sandbox's, and the pass says so (`via:
  'gateway'`; `host` with no gateway); a session with no gateway address gets
  no pass (404). The row keeps the sandbox's, for the route and the app's own
  calls.
- **The routes** (`company/adapters/http/gatewayContract.ts`, served by
  `gateway.ts`, `GATEWAY_ROUTES`). The gateway is no person: each route checks
  `Authorization: Bearer <GATEWAY_SECRET>` first, as route middleware, as
  SHA-256 hashes compared with `timingSafeEqual` (`gatewayAdmission`), so a
  refusal takes as long whatever was presented; anything else, or no gateway
  configured, is 401 `gateway_refused`. They take no session and no
  `x-consola-workspace` (the company suite's `OPEN_ROUTES`), and every answer
  is `Cache-Control: no-store`. Nothing logs the secret, a route's headers or
  what a refused request presented.
  - `GET /api/gateway/sessions/{sessionId}/route` (`gatewayRoute`): 200
    `{ hostUrl, headers }` for a `running` session with an address the
    deployment calls (`hostAddressAllowed`: so a runner cannot point the gateway
    at an address the app itself would not call; one it does not is logged by
    the session's id alone); 404 `not_found` otherwise; 503 `unavailable` when
    the headers cannot be opened or the database does not answer. It says
    nothing of who may use the route: the gateway checks every request's pass
    for the session itself, offline, with the pass key's public half.
  - `GET /api/gateway/sessions/{sessionId}/app-documents/{attachmentId}?personId=…`
    (`gatewayAppDocument`): 200
    `GatewayAppDocument` (`{ attachmentId, sha256, bytes, csp?, text }`) for a
    document a sealed record of the session keeps beside it, the copy its
    runner carried out of the sandbox, read back from its bytes as the text
    they were made from, to serve `personId` (the `sub` of the grant the
    gateway checked); 404 `not_found` for a person who no longer sees the
    session or is no longer a member of its workspace, read live as a
    socket's check reads them (`maySeeAppDocument`: the session need not run),
    and for none (no sealed record, a document left out, another id, and an
    id no record keeps, holding U+0000 or a lone surrogate or past
    `CONVERSATION_RECORD_ID_MAX`, which never reaches the database: a text
    column would refuse it, and a 503 is one the gateway retries); 400 with
    no `personId`; 503 when the database does not answer. It is the one
    place a saved document leaves the app, and only to the gateway, which
    checks the text against `sha256` before it serves it on the session's app
    origin, never from the sandbox.
  - `GET /api/gateway/sessions/{sessionId}/links/{port}?personId=…`
    (`gatewaySandboxLink`): where a sandbox link's traffic goes,
    for a person who may open the link now, read live (below, "Sandbox links").
  - `POST /api/gateway/sockets/check` (`checkGatewaySockets`), outside the
    origin check (`ORIGIN_EXEMPT`): `{ sockets: [{ sessionId, personId }] }`,
    at most `GATEWAY_SOCKET_CHECKS_MAX` (500), read by `readSocketChecks` (400
    `invalid_request` otherwise; 413 past `GATEWAY_CHECK_MAX_BYTES`; the secret
    before the body), answered in the order asked with `keep` for each
    (`maySocketStay`): its session runs, its person still sees it (`isSeenBy`:
    their own, or an agent run of its workspace) and is still a member of its
    workspace, read live through the `MembershipReader`, once per person and
    workspace. The sessions are read in one query (`findMany`). The gateway
    closes every socket answered `false`, and keeps them all while this does
    not answer (503).
- **App documents' addresses.** `APP_DOCUMENTS_URL`,
  optional and only beside both gateway settings (`config.ts` refuses it
  alone, and on the very host of `SESSION_GATEWAY_URL`), is where the gateway
  serves saved documents, each session's on an origin of its own
  (`http://{session}.apps.localhost:3200` in development; in production a
  registrable domain of its own, as user content is served, so no cookie of
  the web app's domain reaches it), its label the session's gateway label
  (`gatewayAddresses` on that template). A person's page asks
  `POST /api/cloud-sessions/{sessionId}/app-documents/{attachmentId}/address`
  (`appDocumentAddress`, `sessionRecords.ts`), behind `requireCaller` and the
  origin check, since each answer signs a new grant: 200 `{ url, expiresAt }`
  for a session the caller sees (`findSeen`) whose sealed record keeps the
  document (`hasAppDocument`, its bytes unread): `appDocumentUrl` of the
  session's app origin, the attachment id and a grant of
  `APP_DOCUMENT_GRANT_SECONDS` (60, the protocol's cap) for the caller and
  that one document (`appDocumentGrantClaims`), signed with the pass key under
  `APP_DOCUMENT_GRANT_TYPE` (`passSigner.ts`'s `grants`), which no session's
  host takes for a pass; 404 `not_found` for anything else, a live session
  included (its documents are in its sandbox alone until its record is
  sealed); 503 `no_app_origin` with no `APP_DOCUMENTS_URL` or no pass key.
  Every answer is `Cache-Control: no-store`. A frame loads by address alone,
  so the grant rides in the URL; it opens only that document, which the frame
  holds already, for a minute.
- **Tests.** `src/gatewayApp.test.ts` drives the routes through `composeApi`
  with the shared pool served on a real port, and a runner that claims a
  session and reports its host and headers;
  `application/gateway.test.ts`, `application/hostHeaders.test.ts` and
  `domain/sessionGateway.test.ts` the rules; `cloudSessions.test.ts` the seal
  and the addresses a page is given; `application/sessionRecords.test.ts` the
  documents the gateway is served, for whom, and `adapters/http/cloudSessions.test.ts`
  a document's address. `gatewayApp.test.ts` also drives a document's address
  and grant through the app to the gateway's route, and a removed person's
  refusal at both.

## Sandbox links

A sandbox link is a way into a server something in a person's cloud session
runs on a port of its sandbox (a dev server, a preview). The agent asks for
one with Consola's `consola_sandbox_link` tool on the session host's MCP
server; the host prints a `sandbox-link` line, the runner exposes the port and
reports it in `session.update`'s `link` (`@consola/runner-protocol`'s
`SandboxLinkReport`: the port, the provider's address and headers for it, and
`endsBy`, when the sandbox ends at the latest). The browser reaches it only
through the session gateway, on an origin of the link's own, never the
sandbox's address, with the sandbox's credential added there. The conversation
shows it as Consola's own card, from what these routes say, never from what
the tool's row says beyond the port. The rules are
`company/domain/sandboxLink.ts`, the use cases
`company/application/sandboxLinks.ts`, the store
`company/adapters/persistence/sandboxLinks.ts`.

- **The table**, `cloud_session_link`, with its `workspace_id`, one row per
  port a session's runner exposed, keyed by session and port, gone with the
  session (a foreign key to `cloud_session`, cascading): the sandbox's `url`
  for the port, its `host_headers` sealed under `SESSION_SECRETS_KEY` exactly
  as `cloud_session.host_headers` is (`sealHostHeaders`), `ends_by`, `scope`
  (`person` or `workspace`) and who last changed the scope
  (`scope_changed_by`, a person's id with no foreign key) and when. The
  headers never ride with a link: only `findWithHeaders`, for the gateway's
  route, reads them.
- **What a runner's report keeps** (`keepSandboxLink`, beside
  `applyRunnerUpdate`): only from the session's own runner (the one holding
  its lease), for a person's session that runs
  (`keepsSandboxLinks`), at most `SANDBOX_LINKS_PER_SESSION_MAX` (8) ports a
  session. An agent run's link is dropped (it has no person to own it), and so
  is a new port past the cap, each logged by the session's id alone, never an
  address or a header. A port reported again (a runner that takes the
  session over says its links again) replaces its address, headers and end,
  and keeps its scope: nothing a runner says changes who may open a link.
- **Who may open one** (`mayOpenSandboxLink`): while the session runs, a
  member of its workspace who is its person, or anyone in the workspace once
  that person shared it. Once the session ends, nobody: a link never outlives
  its sandbox.
- **Who may share one** (`mayShareSandboxLink`): the session's person alone,
  while it runs, by their own choice on the link's card. No tool, line or
  report carries a scope, so the agent never can.
- **Configuration.** `SANDBOX_LINKS_URL`, optional and only beside both
  gateway settings, a `{link}` template (`http://{link}.links.localhost:3200`
  in development; in production it must be a registrable domain of its own, or
  a Public Suffix List entry, never one site with the web app or the API, since
  a link's page can set cookies for its parent domain and so shadow the web
  app's session cookie: `apps/session-gateway/AGENTS.md`, "How a sandbox link
  goes"), whose host `config.ts` refuses on the very host of
  `SESSION_GATEWAY_URL` or `APP_DOCUMENTS_URL`. A link's origin is the
  template with its label (`sandboxLinkLabel`, `<session id>-<port>`) in
  place of `{link}`: each link an origin of its own, so its cookies and
  storage are its own. A link whose session id cannot stand in a label has no
  address and is left out.
- **The person's routes**, behind `requireCaller`, every answer
  `Cache-Control: no-store`; without `SANDBOX_LINKS_URL` each is 503
  `no_link_origin`. A `{port}` that is not a port written in decimal with no
  leading zero (`readLinkPort`) is 404.
  - `GET /api/cloud-sessions/{sessionId}/links` (`listSandboxLinks`): the
    links of a session the caller sees (`findSeen`), by port, each a
    `SandboxLink` (`{ port, url, scope, endsBy, state, canShare }`: its
    origin at the gateway, `open` while the session runs and `ended` after,
    and whether the caller may share it); 404 `not_found` for a session the
    caller does not see.
  - `PUT /api/cloud-sessions/{sessionId}/links/{port}/scope` `{ scope }`
    (`setSandboxLinkScope`), behind the origin check: the session's person
    alone (404 `not_found` for anyone else, as for no such link), 409
    `link_ended` once the session does not run, 400 `invalid_request` for a
    body that is not exactly a scope.
  - `POST /api/cloud-sessions/{sessionId}/links/{port}/address`
    (`sandboxLinkAddress`), behind the origin check, since each answer signs a
    grant: 200 `{ url, expiresAt }` for a caller who may open the link now
    (the caller's workspace is the session's, and `requireCaller` read their
    membership for this request): the link's origin with a grant in
    `consola_link_grant` (`sandboxLinkGrantUrl`) for the caller and that one
    link (`sandboxLinkGrantClaims`), for `SANDBOX_LINK_GRANT_SECONDS` (60, the
    protocol's cap), signed with the pass key under `SANDBOX_LINK_GRANT_TYPE`
    (`passSigner.ts`'s `linkGrants`), which no session's host takes for a pass
    and the gateway never reads as an app document's grant; 404 `not_found`
    for anything else; 503 `no_link_origin` with no pass key too.
- **The gateway's route**,
  `GET /api/gateway/sessions/{sessionId}/links/{port}?personId=`
  (`gatewaySandboxLink`, behind the gateway's secret like its others, in the
  company suite's `OPEN_ROUTES`): 200 `{ url, headers }` (the sandbox's
  address for the port and its headers, opened) only while the person may
  open the link, read live through the `MembershipReader`, at an address the
  deployment calls (`hostAddressAllowed`; one it does not is logged by the
  session's id alone); 404 `not_found` otherwise; 400 without `personId`; 503
  `unavailable` when the headers cannot be opened or the database does not
  answer. The gateway asks it for the person a grant, or its own cookie for
  the link, names, so a person removed, or a link no longer shared, is shut
  out within the gateway's own short cache of the answer.
- **Tests.** `domain/sandboxLink.test.ts` the rules;
  `application/sandboxLinks.test.ts` the use cases on PGlite (what a report
  keeps and drops, the cap, the scope kept across a report, who opens and
  shares, a removed member, an ended session, an address the deployment does
  not call, headers that do not open, the row gone with its session);
  `config.test.ts` the setting; and `src/gatewayApp.test.ts` all of it through
  `composeApi`, with a runner of the shared pool on a real port reporting a
  link: the routes'
  answers read with their schemas, the grant's header and claims and its
  signature with the pass key's public half, a teammate before and after the
  person shares, someone of another workspace, a removed teammate, the end,
  and nothing of the address or the credential logged.

## The relay

A cloud run's agents reach the MCP servers their factory connects only through
the relay (`apps/relay`, its own `AGENTS.md`), an app of its own beside the
session gateway that holds no database and no key ("Cloud · Design: MCP
connections for agents in sandboxes", §5.3,
https://linear.app/consola/document/cloud-design-mcp-connections-for-agents-in-sandboxes-5f3c741fa1cd).
It asks this app, per run, what the run may reach and with which credential,
and reports every call. This app never connects to a server itself: its one
call out for MCP is the relay's internal door.

- **Configuration.** `RELAY_SECRET` (at least 32 printable characters with no
  space, as the gateway's), `RELAY_URL` (the run door's origin, which every run
  whose agents name a server is handed with their tokens: https, or http on
  loopback, `isRunDoorOrigin`; in development the tunnel's
  `https://relay-dev.consola.dev`) and `RELAY_INTERNAL_URL` (the internal
  door's origin) go together: all three, or none, or the app refuses to start.
  With none, no relay is admitted, there is no probe, an MCP connection is
  saved `unchecked`, its check 503 `relay_not_configured`, and a run whose
  agents name a server does not start (above, "Agent runs"). `describeStartupFailure`
  hides the secret. `RELAY_SECRET` must not equal `GATEWAY_SECRET` or
  `RUNNER_SECRET` (the app refuses to start), or the internet-facing gateway
  could use the relay's routes. A `RELAY_INTERNAL_URL` that is not loopback must
  be https or on a private network: the probe's body carries a customer's key.
  A `RELAY_URL` on this machine with sandboxes that are not (`LOCAL_SANDBOXES`
  not `true`) names the sandbox itself inside one. It is taken, since
  compose's own `.env` names one, and MCP connections are still checked
  through the relay; but the relay is none to a run (`runDoorProblem`), so no
  run whose agents name a server starts, and the start-up log says why at
  `warn`.
  `RELAY_INTERNAL_ID_TOKEN` (optional, `google` or unset, and only beside
  `RELAY_INTERNAL_URL`; anything else and the app refuses to start) is for an
  internal door on Cloud Run that only the API's service account may invoke,
  as in Consola's own cloud: Cloud Run reads a caller's ID token from
  `X-Serverless-Authorization` and passes `Authorization` through, so the
  relay's secret works there as anywhere.
  `RELAY_SECRET` is also the root of every run token's tag (below, "An agent's
  token"), so changing it makes the relay refuse every live run's token: this
  app and the relay change it together, and live sessions lose their
  servers.
- **The probe** (`adapters/relay/relayProbe.ts`, `createRelayProbe`, the
  `RelayProbe` port): `POST <RELAY_INTERNAL_URL>/internal/probe` with
  `Authorization: Bearer <RELAY_SECRET>` and `{ url, headers }` (the server's
  address and the headers that carry its key), answered 200 with a probe
  answer as JSON (`readProbeAnswer`): `{ kind: 'tools', tools: [{ name,
  title?, description?, inputSchema, readOnly }], toolsHash }`, a SHA-256 in
  hex, or `{ kind: 'unreachable' | 'refused' | 'not_mcp' | 'too_large',
  message }`. No redirect is followed, the answer is read up to 4 MiB, the
  call gives up after `RELAY_PROBE_TIMEOUT_MS` (15 s), and every failure is
  `relay_unavailable`, reported in one line that quotes nothing the relay
  sent. With `RELAY_INTERNAL_ID_TOKEN=google`, each call also carries
  `X-Serverless-Authorization: Bearer <ID token>` (`createGoogleIdTokens`,
  the probe's `IdTokens`), and so does each of a sign-in's requests
  (`createRelaySignIn`): the metadata server's token for the door's own
  origin (its run.app URL, which Cloud Run takes as an audience by default),
  kept until five minutes before its `exp` (read from its payload, never
  verified: Cloud Run verifies it), one fetch shared by every caller who asks
  meanwhile, and added to the logger's secrets while it is held. With no token
  (no metadata server, a refusal, an answer that is no live JWT), the door is
  not called: `relay_unavailable`, and the line says why. A 401 or 403 then
  says it may be Cloud Run's refusal.
- **An agent's token** (`relay_token`; `adapters/relay/relayTokens.ts`,
  `createRelayTokens`): `base64url(random || tag)`, 48 bytes in 64 letters,
  where `random` is 32 random bytes and `tag` the first 16 bytes of
  HMAC-SHA256 of them under `HMAC-SHA256(RELAY_SECRET, "consola relay run
  token v1")` (`relayTokenOf`). The relay holds the secret too, so it refuses
  a made-up token by its tag alone, before it reads a body or asks this app:
  a flood of made-up tokens never reaches `resolve`. (The design says "32
  random bytes, base64url"; the tag is the controller's addition, 2026-11-29.)
  `relayTokens.test.ts` holds a test vector the relay's own test holds too, so
  the two cannot drift. With no relay configured none is made. It is made by
  `createRelayRuns`'s `mint` as a run starts (`handAgentRun`, above, "Agent
  runs"), one for each agent of the run that names a server, in one statement,
  and kept as the SHA-256 of the whole token alone, one per agent of a session
  (`relay_token_pk`: the workspace, session and agent; `relay_token_hash`
  unique), with what that agent was given, as JSON: `{ factoryId, servers: [{
  name, connectionId, tools, bare }] }`, what `serversForRun` resolved (`bare`
  when its file named the server with no tools), read back strictly: a row of
  another shape reaches nothing. It goes with its session. There is no `revoked_at`: a session that
  ended is the revocation, and so is time: a token stops resolving
  `RELAY_TOKEN_SECONDS` (12 hours, the owner's bound of 2026-12-02) after it
  was made, whatever its session says, for a run nobody ends (its runner never
  came back, so its session stays live). A runner keeps a sandbox 8 hours at
  most unless told otherwise, so no run it holds is cut off.
- **The routes** (`company/adapters/http/relayContract.ts`, served by
  `relay.ts`, `RELAY_ROUTES`). The relay is no person: each route checks
  `Authorization: Bearer <RELAY_SECRET>` first, as route middleware, as
  SHA-256 hashes compared with `timingSafeEqual` (`relayAdmission`, the
  gateway's `secretAdmission`), so a refusal takes as long whatever was
  presented; anything else, or no relay configured, is 401 `relay_refused`
  with `WWW-Authenticate: Bearer`. They take no session and no
  `x-consola-workspace` (the company suite's `OPEN_ROUTES`), both POSTs sit
  outside the origin check (`ORIGIN_EXEMPT`), a body over
  `RELAY_RESOLVE_MAX_BYTES` (16 KiB) or `RELAY_CALLS_MAX_BYTES` (1 MiB) is 413
  `too_large`, and every answer is `Cache-Control: no-store`. Nothing logs the
  secret, a token, a key or the headers.
  - `POST /api/relay/resolve` `{ token, server }` (`resolve`, on the token's
    hash): 200 `RelayResolve` `{ sessionId, workspaceId, factoryId,
    connectionId, url, headers, tools, until }` when, in this order: the token
    is one the app made (else 404 `not_found`); it is not past its 12 hours
    and its session has not ended, `starting` or `running` (else 410
    `ended`, naming the run's workspace and session, so the relay ends the
    tokens of all its agents together); the token's agent was given the server;
    its connection is still there and still granted to the run's factory
    (`availableToFactory`: a factory's own connection has its own grant); some
    of that agent's tools are left under the checked list and the grant as they
    are now (`toolsUnderGrant`: only its tools the list still has, so
    raising a grant gives nothing new, and none while no list is read, as after
    an address edit whose probe listed nothing; a `read` grant, or a server
    the file named bare, keeps only those the list marks read-only, so a grant
    lowered mid-run, or a Check that finds a tool writes, takes the write tools
    away), each else 404; the connection does not read
    `needs_reconnect`, and its key or its sign-in's token is to be had (else 404, and
    it reads `needs_reconnect` from then on; with no `CONNECTION_SECRETS_KEY`, or
    a refresh not answered in time, 503 and nothing changes). `headers` are
    `credentialHeaders(settings, secret)`; `until` is now plus
    `RELAY_ANSWER_SECONDS` (60), never past the run token's 12 hours or the
    access token's end, the longest the relay keeps the answer. `refused` in the
    body names a credential the server answered 401 to ("Service accounts"). Another agent's tools on the same server are never in
    it. No other health is asked: it is the last check's word. A database that does
    not answer is 503.
  - `POST /api/relay/calls` `{ calls }` (`recordCalls`): at most
    `RELAY_CALLS_MAX` (500), each exactly a `RelayCall` (`readRelayCalls`; 400
    `invalid_request` otherwise), answered 204. Each call kept is an
    `mcp_call` row with an id of the app's own and the run's factory; one
    whose session has no token in its workspace, whose connection the run was
    not given, or whose connection is gone is dropped and counted in one
    report line, never refused. A call's `tool` is null when the request named
    none (a list). Only a list's report carries a `liveHash`, the hash of the
    list it read, dated by its `startedAt`; a hash on a call is not noted, since
    it would be its session's last list, read before it. Of the lists kept, the
    newest per connection is noted (`noteLiveHash`, equal hashes too) as one
    conditional update, only when it started after both the last Check
    (`read_at`) and the live note kept (`live_seen_at`), in the same
    transaction as the calls: the connection's page says its server's tools
    changed while the two hashes differ, and a batch reported late never
    overwrites a newer note. A call's `startedAt` is
    ISO 8601 UTC with milliseconds, from 2020 to five minutes ahead. Bodies are
    strict objects, and a 400 or 415 is `no-store` on every route
    (`frontDoor.ts`). A database that does not answer is 503 (the report line
    names the error's class and SQLSTATE, nothing else), and the relay reports
    them again.
- **Sign-in.** The internal door also makes every request of an MCP
  sign-in and of a service account's token (above): `relaySignIn.ts` asks it,
  with the same secret, waiting at most `RELAY_SIGN_IN_TIMEOUT_MS` (25 s),
  past the relay's own bound on one ask (20 s).
- **Tests.** `src/relayApp.test.ts` drives both routes through `composeApi`,
  with the internal door stood in for by a `node:http` server on loopback;
  `application/relayRuns.test.ts` the use cases on the real stores;
  `adapters/relay/relayProbe.test.ts` the probe against a stand-in, and
  `adapters/relay/googleIdTokens.test.ts` the ID tokens against a stand-in
  metadata server (Google's is never asked);
  `domain/relay.test.ts` the report's reader; and
  `adapters/http/secretAdmission.test.ts` the constant-time comparison.

## Slack

Each factory has a Slack app of its own, so each has its own name and
`@handle` ("Cloud · Design: Slack as a Connection",
https://linear.app/consola/document/cloud-design-slack-as-a-connection-con-144-b235f62bdf94).
A workspace's owners and admins create it from Consola's manifest, paste its
credentials and add it to Slack (`mayManageConnections`); every member who
sees the factory (`factoriesSeenBy`) sees where it stands. README.md,
"Connect a factory to Slack", has the set-up.

- **Off without the key.** `CONNECTION_SECRETS_KEY`, 32 bytes in base64,
  seals every secret Consola keeps for Slack (`adapters/sealing`). With none,
  every Slack route answers 503 `slack_not_configured` and the callback
  redirects with `not_configured`; the service still starts. A key of another
  shape stops it. A sealed secret opens only with the key that sealed it.
- **Where Slack reaches the API.** `SLACK_PUBLIC_URL` (a tunnel's address in
  development), else `PUBLIC_URL` (`config.slackPublicUrl`): each factory's
  manifest names `<it>/api/slack/events/<factory id>` and
  `<it>/api/slack/oauth/callback`. The callback sends the browser back to
  `PUBLIC_URL`.
- **The routes** (`slackContract.ts`, `slack.ts`). Behind `requireCaller`:
  `GET /api/factories/{factoryId}/slack` (the state, handle, client and app
  ids, the Slack workspace, the manifest, the create-app URL and Slack's two
  URLs; never a secret), `PUT …/slack/credentials` (sealed; every problem
  named, 400 `invalid_credentials`, whatever the body's shape),
  `POST …/slack/install` (Slack's authorise page, `no-store`; 409
  `credentials_missing` before credentials), `DELETE …/slack` (forgets the
  app, its events, its link requests and its requests' threads, then revokes
  the bot token as far as Slack answers; 404 `slack_not_set_up`), `GET` and
  `POST /api/slack/link-requests/{token}` (a one-time link's page, and
  confirming it), `GET /api/slack/links` and `DELETE /api/slack/links/{linkId}`
  (the caller's own links in the active workspace). A change is 403
  `not_allowed` to a member, before anything is read.
- **The callback** (`GET /api/slack/oauth/callback`, `finishSlackInstall`)
  needs no session: Slack's redirect reaches it on Slack's address, where the
  cookie may not be. It is a GET, so the origin check leaves it alone. In
  order: the state is one Consola signed (HMAC-SHA256 under a key derived
  from `BETTER_AUTH_SECRET` for this purpose alone) and in time (ten
  minutes); the person it names is still an owner or admin; the factory is
  there and its app has credentials that open; Slack exchanges the code
  (`oauth.v2.access`) with that app's own client ID and secret; the grant is
  a bot token for one Slack workspace, not an Enterprise Grid org; the
  factory was not installed with another app; no other factory holds this
  app id (`slack_app_app_unique`). It always redirects to
  `<PUBLIC_URL>/?slack=<result>#/factories/<factoryId>/settings`, or
  `#/settings/connections` when the state names no factory
  (`SLACK_CALLBACK_RESULTS`). A token not kept is not revoked: Slack hands
  one app the same bot token, which a factory may already hold.
- **Linking.** `requestSlackLink` makes a one-time link for a Slack user who
  wrote to a factory's bot before linking: 32 random bytes in base64url, only
  its SHA-256 kept, 15 minutes, naming the workspace, the factory, the Slack
  workspace, the user and the channel, at `<PUBLIC_URL>/#/slack/link/<token>`
  (the web app routes by the hash, so the token reaches no server log). The
  page's `GET` names the Slack workspace and the factory only for a link of
  the caller's active workspace, and the factory only when they see it.
  Confirming needs the link's workspace active (409 `other_workspace`), uses
  the link once under a row lock (409 `link_used`, `link_expired`) and never
  links one Slack account to two people in a workspace (409
  `linked_to_someone_else`); the bot then says so where the person wrote, as
  far as Slack answers. `linkedPersonOf` answers who a Slack user is.
- **The tables** (`slackTables.ts`), each with its `workspace_id`, people by
  id only, secrets as sealed text: `slack_app` (one per factory: client and
  app ids, the Slack workspace, the bot, the handle, the sealed client
  secret, signing secret and bot token, who configured and installed it,
  the scopes Slack granted at the install, `scopes`, null for an install
  made before they were kept, and `needs_reinstall`), `slack_person_link`
  (unique by workspace, Slack workspace and user), `slack_link_request` (by
  the token's hash), `slack_event` (unique by factory and Slack's
  `event_id`) and `slack_request` (the thread a request's cloud session was
  started from, its turn now, `turn`, and what Consola last posted for it,
  `posted`, moved together by a compare-and-set, and the messages it took
  whose turn is not answered yet, `taken`). Each goes with its factory, and
  a request's thread with its session too.
- **The manifest** (`slackManifest`) asks for the bot scopes and events the
  requests need (`SLACK_BOT_SCOPES`, `SLACK_BOT_EVENTS`: mentions, direct
  messages, and public and private channels' messages, for plain replies in
  a request's thread, not `message.mpim`; `agent_session_stopped`, which
  turns on Slack's Stop button; and `app_home_opened`, which Slack asks of an
  agent's app and Consola ignores), and declares the app an agent
  (`features.agent_view`, with `slackAgentDescription`, one suggested prompt,
  `SLACK_SUGGESTED_PROMPTS`, and `assistant:write`), so it may show Slack's
  own working status and its Stop button. It describes the app in Slack
  (`display_information`: a short description, `slackAppDescription`, whose
  sentence stays whole as a long name is cut; a long one,
  `slackAppLongDescription`, plain text, longer than Slack's shortest for any
  name; and the background colour, `SLACK_APP_BACKGROUND_COLOR`, which Slack
  lets an app change but never remove), and turns the app's Tasks tab off
  (`agent_tasks_enabled: false`). Every limit Slack sets is a named constant
  with a test (`SLACK_APP_NAME_MAX`, `SLACK_APP_DESCRIPTION_MAX`,
  `SLACK_APP_LONG_DESCRIPTION_MIN` and `_MAX`, `SLACK_AGENT_DESCRIPTION_MAX`,
  `SLACK_SUGGESTED_PROMPTS_MAX`). "Add to Slack" asks for the same scopes.
  The factory's Slack app answers whether Slack granted `assistant:write`
  (`nativeStatus`, `hasNativeStatus`): an app made from an older manifest
  shows reactions alone until an owner or admin replaces its manifest on its
  App Manifest page in Slack, saves it, verifies the Request URL if Slack
  asks, and adds it to Slack again, which is what records the new scopes. A
  changed event list or scope reaches an existing app only that way.
- **Slack's Web API** (`adapters/slack/slackApi.ts`) sends a token only in
  the `Authorization` header and never logs. `ok: false` is a refusal with
  Slack's code, 429 is `ratelimited`, anything else `unavailable` with a
  reason that names the method and the status. A code that says a token is
  dead (`isDeadTokenError`) marks the app `needs_reinstall`. The bot calls
  `chat.postMessage`, `chat.postEphemeral`, `chat.getPermalink`,
  `reactions.add` and `reactions.remove` (`already_reacted` and
  `no_reaction` are no failure), `conversations.replies` and
  `agents.sessions.setStatus`.
- **Events** (`POST /api/slack/events/{factoryId}`) and the requests they
  start are declared and served beside these, on the same stores and ports.

## Adding a feature

1. Pick the part. What a workspace holds is `company`; people, sign-in,
   sessions, workspaces and who is in them are `accounts`. A company feature
   that needs to know who is in a workspace asks the `MembershipReader`; one
   that needs a person's name leaves it to the page, which asks
   `GET /api/me/workspace/members`.
2. A rule or a type goes in that part's `domain`.
3. A use case goes in its `application`, with any port it needs in `ports.ts`
   (GitHub's in `company/application/gitHubPorts.ts`).
4. An adapter implements the port. For the database, that is a table in the
   part's `adapters/persistence` (a company table with its `workspace_id`) and
   a store, added to that part's stores. `src/rules.test.ts` checks the table
   against the two rules.
5. A route is declared in the part's contract first, with every answer it
   gives, and added to its routes list; its `register…Routes` registers it
   with `app.openapi`. A company route takes `requireCaller` as its route
   `middleware`, spreads `callerFailures` into its answers, and hands the use
   case `c.var.caller`, never a workspace id from the request. Then
   `openapi:generate` rewrites `openapi.json`, and `cloud-web`'s
   `api:generate` its types, in the same change ("The contract").
6. `compose.ts` builds the adapter and hands it its ports, and nothing else
   does. A startup step, if one is ever needed, goes there too.

## Tests

A test sits beside its module and is named after it (`healthProbe.ts`,
`healthProbe.test.ts`), and so do its helpers, if several tests share them
(`database.test-helpers.ts`), which the build leaves out of `dist` ("The
dependency rule"). Rules in `domain` are tested alone. Stores and use
cases are tested through the real Drizzle stores on a fresh in-memory PGlite
database: the database is never mocked. Its tables are made straight from
the part's own tables, by drizzle-kit's migration from nothing to them
(`generateMigration(generateDrizzleJson({}), generateDrizzleJson(schema))`,
in each part's `database.test-helpers.ts`, and for GitHub's tables in their
tests), not by the chain, so a part's tests stand on its tables alone. The
service migrates the chain instead, so `src/persistence/database.test.ts`
keeps the two the same: the latest snapshot in `drizzle/meta` against the
one schema leaves `db:generate` nothing to write, and a fresh database
migrated by the chain holds exactly the columns, constraints, indexes and
enums of one made from the schema, as Postgres's catalog describes them. A
schema change without `db:generate`, or a migration edited into another
shape, fails there and nowhere else. Company's tests make each
`Caller` with `admitCaller` and use a fake `MembershipReader`
(`company/application/membership.test-helpers.ts`: `fakeMembership`,
`callerAs`); they never import an accounts file.

A test that reads what was logged hands the code under test a
`memoryLog()` (`@consola/logging/testing`) and reads its `messages()`,
`lines()` or `text()`, never a spy on `console`: it runs the same redaction
and scrub as the service. The HTTP suites read the harness's
(`harness.logged`, with `since()` for what came after a moment and `said()`
for every line but the access lines), whose loggers hold the app's own
secrets. A test that says nothing logged holds a secret reads it there, and
one case per path shows a cause that quotes a secret arrive as `err` with the
secret scrubbed (`frontDoor.test.ts`, `relayFailure.test.ts`, the cloud
sessions' route test).

The ring's tests check the whole app: `src/rules.test.ts` (the two rules),
`src/boundary.test.ts` (the parts and the layers) and `src/openapi.test.ts`
(the contract). The HTTP suites build the app through `composeApi`, as
`main.ts` does, so they test the wiring that runs, and check every answer
against the contract:

- `src/accountsApp.test.ts`: accounts' routes and the front door;
- `src/gitHubApp.test.ts`: Connections, the callback (from installing and
  from signing in), the choice of an installation, webhooks, and tokens
  through the use case;
- `src/slackApp.test.ts`: a factory's Slack app, its callback and the links,
  with Slack behind `fetch`;
- `src/relayApp.test.ts`: the relay's resolve and calls, with its internal
  door stood in for on loopback;
- `src/mcpSignInApp.test.ts`: signing in to an MCP server, with the relay's
  internal door stood in for on loopback;
- `src/pluginsApp.test.ts`: agent plugins' routes, with GitHub's API and
  archives behind `fetch` and the real repository reader;
- `src/runnerPoolApp.test.ts`: the shared pool's runner routes, on the app
  composed with a runner configured, with GitHub stood in for on loopback
  (`testing/standInGitHub.ts`, whose tokens have the shape of GitHub's
  stateless installation tokens, about 520 characters, so the runner's own
  reader takes the app's real claim);
- `src/companyApp.test.ts`: teams, factories, runs and cloud sessions. Its
  "every route" test asks every route the app has without a session and
  expects 401 from all but the ones that need none (`OPEN_ROUTES`), so a new
  route is covered without being named.

They share `src/testing/harness.ts`, which signs people in without Google,
through Better Auth's `testUtils`: `startApi()` builds the app, with no runner
unless the suite's environment names one, and `startApi({ pool: true })` with
the shared pool (the runner's three settings, the pool's three,
`CONNECTION_SECRETS_KEY`, and the pool tokens `POOL_RUNNER_SECRET` and
`POOL_RUNNER_SECRET_PREVIOUS`, stand-ins); `signIn(email,
name)` makes a person with a verified email, signs them in and returns
`{ personId, cookie }`; `member(role, { workspace? })` makes a
person and a workspace through `POST /api/workspaces` (or a membership in
another person's workspace), sets it active, and returns
`{ personId, workspaceId, headers }`, where `headers` holds the cookie, the
web app's origin, JSON and `x-consola-workspace`; `removeMember` and
`setRole` write `member` directly, so a suite can show a change counting on
the very next request.

The runner's routes are tested on a real server on port 0 (`@hono/node-server`'s
`serve`, as `main.ts` serves), with plain `fetch` as the runner
(`runnerPoolApp.test.ts`, and `gatewayApp.test.ts` for a session's host and
links). `runnerPoolApp.test.ts` checks, for every test, that nothing logged
holds a pool token, a model key, a host's credential or a git token.

CI's `API on Postgres` job runs the HTTP suites again on Postgres 18, the
major version production runs (`test:postgres`, with `TEST_DATABASE_URL`
naming the job's own server), since PGlite accepts some SQL Postgres refuses,
and the `pg` driver reads some values otherwise (a `bigint`, `count(*)`
among them, as a string). With `TEST_DATABASE_URL` set, Vitest's global setup
migrates a template database through `openDatabase` and `migrateDatabase`,
as `main.ts` migrates production's, and `startApi` gives each app a database
of its own, copied from it and dropped when the harness closes
(`testing/postgres.ts`). It refuses any server but one on this machine,
since it makes and drops `cloud_api_*` databases there: point it only at a
throwaway Postgres, never compose's (`README.md`, "Tests and types").
Without it, everything runs on PGlite, and `testing/postgres.test.ts` skips
its checks of the server's version and of the chain on an empty database. A
test that reads a raw result must hold on both. The store tests run on
PGlite alone.

PGlite runs one transaction at a time, so a test of what concurrent
transactions do proves something only on Postgres. A compare-and-set is
therefore also tested directly, on the store, and the locks of members and
invites ("Members") are right by reading. Tests that need two connections
are named `*.postgres.test.ts` and are skipped unless
`CLOUD_API_TEST_POSTGRES_URL` names a Postgres they may make databases in
(`postgres.test-helpers.ts`, which drops each): today, an MCP sign-in's
alone. CI does not run them.

## Generated files

- `openapi.json` is the contract (above), written by
  `pnpm --filter @consola/cloud-api openapi:generate`. Never edit it by hand;
  Biome leaves it alone, since it is compared byte for byte.
- `src/accounts/adapters/persistence/auth-schema.ts` holds Better Auth's
  tables, written by `pnpm --filter @consola/cloud-api auth:generate` from
  `src/accounts/adapters/auth/cli-config.ts`. Never edit it by hand. The CLI
  drops the header comment and writes double quotes, so after it, restore the
  header, run Biome, and check that `git diff` shows only the change you
  meant.
- `drizzle/` holds the one migration chain, for every part, written by
  `pnpm --filter @consola/cloud-api db:generate --name <what>` after a schema
  changes. `drizzle.config.ts` reads accounts' `auth-schema.ts` and company's
  `tables.ts`, `gitHubTables.ts`, `slackTables.ts`, `connectionTables.ts` and
  `pluginTables.ts`, and the catalog's `catalogTables.ts`.
  drizzle-kit writes its snapshot and journal unformatted, so after
  `db:generate` run Biome over `drizzle/meta`. The migrations apply
  when the API starts,
  and `db:generate` should then report no schema changes, which
  `src/persistence/database.test.ts` checks (above, "Tests"). The chain started
  again at `0000_init` when the apps merged, so a database from before it is
  not migrated: delete `.data` and start fresh (`README.md`).
- `database.test.ts` holds `ONLY_IN_THE_CHAIN`: the indexes only the
  migrations make, which the comparison with a database made from the schema
  leaves out, each with its reason (`member_organization_user_unique`, which
  Better Auth's generator cannot write as a composite index, and
  `invitation_pending_email_unique`, a partial index). A new one is added
  there with its reason, and the test fails if one named there is not in the
  chain.
- For a required column on a table that has rows, drizzle-kit writes
  `ADD COLUMN … NOT NULL`, which fails on those rows: edit the generated SQL to
  add the column, fill it and then require it, and test it from a database
  migrated only as far as the one before. A backfill goes in the same
  migration, after the SQL drizzle-kit wrote.
- Postgres cuts a name at 63 characters, and drizzle's names for a composite
  foreign key run past that, so such a key is named in `tables.ts`.
