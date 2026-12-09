# AGENTS.md

This file guides coding agents working in `apps/cloud-web`, Consola Cloud's web
app. `CLAUDE.md` imports it with `@AGENTS.md`, so Claude Code reads it too. The
repository's guide is the root `AGENTS.md`, and setup is in
`apps/cloud-api/README.md`. Paths below are relative to `apps/cloud-web`.

The page talks to one API, `cloud-api` (`@consola/cloud-api`, on port 3100),
through one generated, typed client. Every call about what a workspace holds
names the workspace the page shows (see "What a workspace holds").

## The layers

The app is built in layers, and imports point inward only.

- `src/domain/` holds the rules and the types they speak of: `Me`, `MeState`
  and `initialsOf` (`me.ts`); workspaces (`workspace.ts`: `MyWorkspace`,
  `REGIONS` with `regionName` and `regionPlace`, `roleName`,
  `checkNewWorkspace`, `suggestSlug`, the create form's `WorkspaceDraft` with
  `withName` and `withSlug`, and the API's answers `WorkspacesState`,
  `CreateWorkspaceAnswer` and `SwitchWorkspaceAnswer`); the icons a workspace
  can wear (`workspaceIcons.ts`: `WORKSPACE_SYMBOLS` and `WORKSPACE_EMOJIS`,
  the desktop's, with `emojiOf`, `iconLabel`, `iconsMatching`,
  `workspaceInitial` and `SetIconAnswer`); the ways to sign in (`signIn.ts`:
  `SignInMethod`, `offeredMethods`, `providersOf`, `lastUsedOf`, the two
  modes' words `MODE_WORDS`, and an emailed code's rules and answers:
  `codeDigits`, `isWholeCode`, `emailProblem`, `nameProblem`, `waitWords`,
  `SendCodeAnswer`, `CodeAnswer`); the sentences (`messages.ts`) for a
  failed sign-in or sign-out, a code not sent or refused, for each problem with a new workspace, a taken
  slug, a failed switch, an icon not set and the create form's hints;
  model keys (`modelKeys.ts`: `ModelKeys`, `ModelKeyView`, `MODEL_KEY_WORDS`,
  `MODEL_KEY_STATE_WORDS`, `MODEL_KEY_PROBLEM_WORDS`);
  connections (`connections.ts`: the answers of `/api/connections`, a
  Connect's results and what the callback sent the page back with,
  `readGitHubReturn`, the choice of an installation and its answers), the
  catalogue of them (`connectionsCatalogue.ts`: `CONNECTION_CATALOGUE`, a
  service's page in the address, `connectionPageOfHash` and
  `hashOfConnectionPage`, where a Connect that came back belongs,
  `connectionPageOfReturn`, and each service's status, `gitHubStatus` and
  `slackStatus`) and their sentences (`connectionMessages.ts`); why what a workspace holds could not be read,
  and its sentence (`refusal.ts`: `Refusal`, `messageForRefusal`); members and their invites (`members.ts`: `MembersState`,
  `MemberChange`, `InviteOutcome`, `splitAddresses`, `teamNamesOf`, with
  `memberMessages.ts`); an invite's link
  (`invites.ts`: `inviteTokenOfHash`, `hashOfInvite`, `invitePageView`) and its answers, with
  `inviteMessages.ts`; teams (`teams.ts`:
  `Team`, `WorkspaceMember`, `checkTeamName`, `memberOf`, `addableTo`,
  `TeamsState`, `TeamChange`) and their sentences (`teamMessages.ts`);
  factories (`factories.ts`: `Factory`, `checkFactoryName`, `checkNewFactory`,
  `newFactoryDraft`, `owningTeam`, `isMove`, `SOURCE_OPTIONS`,
  `FactoriesState`, `FactoryChange`, `FactoryRead`, `FactorySave`,
  `fileGroups`, `listedFiles` and `firstFile`), what is wrong with a
  factory's files (`factoryProblems.ts`: `FactoryProblem`, `problemOf`,
  `problemPath`, `problemCounts`, `ownProblems`, `sortedProblems`,
  `messageParts`) and the check that finds it as the person edits
  (`factoryCheck.ts`, factory-spec's `checkAgentTeamFiles`: see "Factories"), a person's
  changes over a version (`factoryDraft.ts`: `FactoryDraft`, `draftOf`,
  `withEdit`, `withFileAdded`, `withFiles` (a template's files),
  `withRenamed`, `withSkillRenamed`, `withRemoved`, `withSkillRemoved`, `withRestored`, `discarded`, `filesOf`,
  `fileMarks`, `changeSummary`, `pathMoves`, `broughtIn`, `afterSave`), the
  kinds of file a factory holds, their names and skeletons
  (`factoryKinds.ts`: `NAME_RULE`, `pathFor`, `holdsAgent`, `skeletonFor`,
  `checkNaming`, `NamingTarget`), the files open as tabs (`factoryTabs.ts`) and how a
  Markdown file is shown and edited drawn (`markdownView.ts`: `MarkdownView`,
  `MARKDOWN_VIEWS`, `isMarkdownPath`, a list item's line, `listLineOf`, with
  what Enter and Backspace do there, `listContinuation` and `listMarkerAt`,
  `toggledTaskBox` and `linkTarget`), how
  the panel and the address name them (`factoryNav.ts`:
  `FACTORY_PAGES`, `DEFAULT_FACTORY_PAGE`, `factoryRouteOfHash`,
  `hashOfFactoryPage` and a tile's colour, `factoryHue`), which factory the
  panel shows and the picker's rules (`factoryPicker.ts`: `currentFactoryOf`,
  where a pick leads, `destinationOfPick`, a factory's runs,
  `hashOfFactoryRuns`, finding one by what is typed, `factoriesNamed`,
  `factoriesMatching` and `matchIn`, a new one by that name,
  `newFactoryNameOf`, and the one last picked as this browser keeps it,
  `readPickedText`) and their sentences (`factoryMessages.ts`); the factories
  the person starred (`factoryStars.ts`: `StarAnswer`, a press shown before
  the list agrees, `StarPress`, `pressed`, `settled` and `shownWithPresses`,
  and `starredOf` and `isStarred`; see "Factories"); where the
  dashboard is (`dashboardPlace.ts`: `DashboardPlace`, `placeOf`, the factory
  the address names, `factoryNamedBy`, and the panel's row for the page on
  screen, `openRowsOf`) and the breadcrumb bar it shows (`crumbs.ts`: `Crumb`,
  `crumbsOf`, `RunCrumbFacts`); a session a person starts with a factory from its
  New session page (`factorySession.ts`: `FactorySessionRefusal`,
  `FactorySessionAnswer`, `isBlankMessage`, `opensStartedSession`) and its
  sentences (`factorySessionMessages.ts`); runs
  (`runs.ts`: the contract's run types, `PHASES`, `mergeRefresh`, the poll
  delays, `starterOf`, `safeItemUrl`, `RunsAnswer`, `RunAnswer`), the list's
  filters (`runFilters.ts`), where the section is (`runsRoute.ts`, with where
  the Sessions section's old addresses lead, `runsHashOfOldSession`), how a run
  is said (`runWords.ts`, a request from the web app's `isWebRequest`
  included), how a run ran as its info panel says it (`runFacts.ts`:
  `harnessFacts`, `usageFacts`, `placesOf`, `momentsOf`, the chat's `ChatFacts` and
  `ThreadFacts`, `mergeChatFacts`, a model's name, `modelName` and
  `sameModel`, and `tokensInWords`; see "How a run ran") and the pages'
  sentences (`runMessages.ts`; see "Runs"); the cloud sessions runs'
  conversations are held in (`cloudSession.ts`: the contract's session types,
  `repositoryWords`, `repositoryTitle`, `pollIntervalMs`,
  `ChatHeld`, `hadConversation`, `chatOnRead`, `shouldRenewPass`,
  `keepsShownOn`, `sessionScreen`, an agent run's reading, `isAgentRun`,
  `agentRunPhase`, `pullRequestLabel`, how its first message reads,
  `requestFramingOf`, and the answers) and their sentences
  (`cloudSessionMessages.ts`; see "A run's session"); Slack as a connection (`slack.ts`: a factory's app, its states
  and setup steps, `checkSlackCredentials`, `isSlackAddress`, the callback's
  results, the link page's hash and `linkPageView`, and the answers) and its
  sentences (`slackMessages.ts`; see "Slack"); MCP connections
  (`mcpConnections.ts`: the contract's types, `checkMcpDraft`, `changesOf`
  and the dialog's form, `newMcpDraft`, `draftOf`, `suggestMcpName`,
  `headerChoiceOf`, `withOwner`, `withAccess`, `grantsChanged`, and how the
  dialog mounts, opens and closes: `mcpDialogKey`, `openMcpDialog`,
  `mcpDialogClosed`, and the MCPs page's id, `MCPS_SECTION_ID`; what a server
  takes: `asksForSignIn`, `offerFor`, `SignInOffer`, `waysOf`, `tokenTo`; who
  a connection acts as: `withAuth`, `authOf`, `actsAsNoOne`, `startOn`,
  `readMcpSignInResult`, `isSignInAddress`), who agents act as and what a
  service account is given by (`mcpActAs.ts`: `actAsNow`, `methodNow`,
  `secretProblems`), the well-known
  services the dialog can start from (`mcpCatalogue.ts`: `MCP_CATALOGUE`,
  `catalogueAddress`, `draftFromCatalogue`; not the API's public plugin
  catalog), the MCPs page's two lists (`mcpList.ts`) and addresses
  (`mcpsRoute.ts`) and their sentences (`mcpConnectionMessages.ts`, the
  page's name in them `MCPS_PLACE`, and who agents act as: `accountUseWords`,
  `otherSiteWarning`, `actsAsIdentity`, `credentialsWords`, `signInResultWords`; see "MCP
  connections"); agent plugins (`plugins.ts`: the
  contract's types, `PLUGIN_PARTS`, `oneLine`, `linkProblem`,
  `sourceUrl`, the lists' order and search, `entryState`,
  `textOf`, and an install's approval, `approvalOf` and `movesBetween`), where
  their pages are (`pluginsRoute.ts`, with where old addresses lead,
  `pluginsHashOfOldPart`), when a page asks again about a plugin it opened
  (`pluginReading.ts`: `askAgainIn`), a plugin's MCP servers against the
  workspace's connections (`pluginServers.ts`: `pluginServerState`,
  `connectionOf`, `sharedWith`, `serverKey`, `serverStart`), an address a
  plugin leaves parts of to fill in (`placeholders.ts`, `pluginAddress.ts`:
  `addressTemplateOf`, `addressFit`), the characters a person cannot see
  (`unseen.ts`: `UNSEEN_SPECIAL_CHARS`, `writeOutUnseen`, `holdsDeceiving`),
  the files agents would get of a plugin and where two texts differ
  (`pluginGiven.ts`: `givenGroups`, `fileChanges`, `shownAtFirst`,
  `changedLines`), how an update stands against what was approved
  (`pluginUpdate.ts`: `updateStanding`), looking through plugins
  (`pluginsBrowse.ts`), the letters a search matched (`highlight.ts`), whose
  logo a thing wears (`brands.ts`), a page's reads of one thing (`reading.ts`) and their sentences
  (`pluginMessages.ts`; see "Plugins"); a
  session's chat (`sessionChat.ts`: `CONVERSATION_IMAGE_ORIGINS`,
  `throughGateway`, `ChatConnection`, and an
  ended session's record as the page words it, `RecordStanding`,
  `RecordCutOff`, `RecordNotice` and `recordNoticeOf`, and the app
  documents its sealed record keeps, `KeptDocumentsStanding`,
  `keptAppDocumentsOf` and `keptAppDocumentIds`); a session's sandbox
  links (`sandboxLinks.ts`: the contract's link types, the answers, the
  page that opens one, `linkRouteOfHash` and `hashOfLink`, an address read
  strictly, `linkAddressOf`, when the links are read, `nextLinksRead`, and
  the sentences, `scopeRefusalWords` and `linkPageView`; see "Sandbox
  links"), the models the person starred in its model picker as this
  browser stores them (`modelFavourites.ts`: `ModelFavourite`,
  `readFavouritesText`, `favouritesText`, `FAVOURITES_KEPT`) and the
  page's image policy (`contentSecurity.ts`: `APP_IMAGE_SOURCES`,
  `imageSourcePolicy`, which `vite.config.ts` writes into `index.html`) and its
  refusal to be framed (`FRAME_REFUSAL_HEADERS`: `frame-ancestors 'none'` and
  `X-Frame-Options: DENY`, which work only as headers, so Vite's dev server and
  preview send them, `build/viteConfig.test.ts`, and so does the app's
  container, Caddy serving the built page (`Caddyfile`, held to them by
  `build/frontDoor.test.ts`), and so must whatever else serves it: a sandbox
  link's page, which an agent writes, must never draw the signed-in app under
  it and time a person's press on its "Share with your workspace"); where the
  running source is (`source.ts`); how the address names a dashboard
  section (`sections.ts`: `sectionIdOfHash`, `hashOfSection`, `chooseSection`)
  and a settings page
  (`settings.ts`: `settingsPageIdOfHash`, `hashOfSettingsPage`); how the page
  looks to the person (`theme.ts`: the contract's `Theme`, `THEMES`, the
  scheme a theme comes to, `schemeOf`, its words, `THEME_WORDS` and
  `systemHint`, this browser's copy, `THEME_KEY` and `readThemeText`, the
  API's answers, and what the page wears while a choice is on its way,
  `ThemeChoice` with `initialChoice`, `loaded`, `pressed`, `settled`,
  `followed` and `themeFailureWords`; see "Appearance"); and the
  dashboard's shell (`shell.ts`: the rail's sections, `RAIL_SECTION_IDS`,
  `railSectionOf` and `pagesOf`, and the panel beside the rail, shown or
  hidden as storage keeps it, `readPanelText` and `panelText`, its shortcut,
  `isPanelShortcut`, and its toggle's words, `panelToggleWords`). It is plain
  TypeScript, with no browser I/O and no package but `@consola/factory-spec`
  (`factoryCheck.ts` alone). `apiContract.ts` holds the API's types,
  generated from `apps/cloud-api/openapi.json` (see "The API's contract").
- `src/services/` is everything that talks to something outside the page: the
  API (`api.ts`: `loadSignInMethods`, `loadMe`, `loadWorkspaces`, `createWorkspace`,
  `switchWorkspace`, `setWorkspaceIcon`, `loadConnections`,
  `startGitHubConnect`, `loadGitHubChoice`, `connectChosenGitHub`,
  `disconnectGitHub`, through `createApi`, an
  `openapi-fetch` client typed by the contract), what a workspace holds
  (`workspaceCalls.ts`: `workspaceCalls`, the way every service of a
  workspace's calls the API, naming the workspace and reading the caller's
  refusals; `teams.ts`: `teamsService`;
  `factories.ts`: `factoriesService`, a factory's files saved and its star
  (`setStar`) included; `runs.ts`: `runsService`;
  `cloudSessions.ts`: `cloudSessionsService`; `sessionChat.ts`:
  `openSessionChat`, a running session's chat over
  `@consola/conversation-client`, kept across its end, and
  `openStoredSessionChat`, an ended one's, read from its record alone (see
  "A run's session"), with what its thread says of how it ran
  (`threadFacts.ts`: `threadFactsOf`, see "How a run ran"); `oldChatLeftovers.ts`: `sweepOldChatLeftovers`, what the
  chat before it kept in the browser; `slack.ts`: `slackService`; `members.ts`: `membersService`; `invites.ts`: `previewInvitation`,
  `acceptInvitation`, `declineInvitation`, `loadMyInvitations`;
  `mcpConnections.ts`: `mcpConnectionsService`; `modelKeys.ts`:
  `modelKeysService`; `plugins.ts`: `pluginsService`; `sandboxLinks.ts`:
  `sandboxLinksService`), the person's own settings (`preferences.ts`:
  `loadPreferences`, `saveTheme`), the computer's colour scheme and the
  page's (`colorScheme.ts`: `systemPrefersDark`, `onSystemSchemeChange`,
  `prefersReducedMotion`, `showScheme`), Better
  Auth's client (`authClient.ts`: `signInWith` a provider, `sendSignInCode`,
  `signInWithCode`, `enterAfterSignIn`, `lastSignInMethod`, `signOut`,
  `signInWithAnotherAccount`), the
  clipboard (`clipboard.ts`: `copyText`) and the address bar
  (`signInRedirect.ts`: `takeSignInErrorCode`; `address.ts`: `currentHash`,
  `openHash`, `replaceHash`, `onHashChange`, `pageOrigin`, the page's own
  origin, which an MCP app's frame may never be, and `openInNewTab`, for a
  page that is not this app's, such as the running source;
  `settingsAddress.ts`:
  `currentSettingsPageId`, `openSettingsPage`, `onSettingsPageChange`;
  `gitHubRedirect.ts`: `takeGitHubReturn`, `goToGitHub`;
  `connectionsAddress.ts`: `connectionPageReturnedTo`; `runsAddress.ts`:
  `currentRunsHash`, `onRunsAddressChange`, `showRunsFilters`;
  `inviteAddress.ts`: `currentInviteToken`, `onInviteChange`, `leaveInvite`; `slackAddress.ts`: `currentSlackLinkToken`,
  `onSlackLinkChange`, `leaveSlackLink`, `takeSlackResult`, `goToSlack`;
  `linkAddress.ts`: `currentLinkRoute`, `onLinkRouteChange`, `goToLink`;
  `mcpSignInAddress.ts`: `takeMcpSignInResult`, `goToSignIn`, `onStillHere`), whether the
  page is in view (`pageVisibility.ts`), whether the window is narrow
  (`viewport.ts`: `isNarrowWindow`, `onNarrowWindowChange`), the keyboard
  (`keyboard.ts`: how this browser's platform writes a shortcut's modifier,
  `shortcutModifier`, `⌘` or `Ctrl+`, the panel's shortcut as it is said,
  `panelShortcutWords` and `panelShortcutAria`, the page's own keys,
  `onPanelShortcut` and `onEscape`, and `holdEscape`), and the browser's storage, for a
  convenience only (`pickedFactoryStore.ts`: `readPickedFactory`,
  `writePickedFactory`, the factory last picked in each workspace;
  `panelStore.ts`: `readPanelShown`, `writePanelShown`, whether the panel
  beside the rail is shown;
  `runPagePrefs.ts`, what this browser keeps of a run's page;
  `definitionBanner.ts`, whether the definition's banner was hidden;
  `markdownView.ts`, the view Markdown files open in;
  `modelFavourites.ts`: `readModelFavourites`, `writeModelFavourites`, the
  models starred in a session's model picker;
  `themeStore.ts`: `readThemeCopy`, `writeThemeCopy`, `onThemeCopyChange`,
  this browser's copy of the person's theme, so the page paints in it before
  their account answers). A service
  answers in domain types and sentences, never in a library's own, but one:
  `sessionChat.ts` hands the page the client's own `ConversationState`, which
  `@consola/conversation-ui` draws as it is.
- `src/ui/` holds the React screens (`App.tsx` and the cards beside it:
  `SignInScreen` with `SignInMethods`, `CodeField` and `useSignInMethods`
  (see "Signing in"), `ProfileCard`, `CreateWorkspaceCard`, the one-time link from
  Slack's `SlackLinkPage`, a sandbox link's `SandboxLinkPage`, an invite's `InvitePage` and `InvitesCard`, and the narrow page's topbar with
  `SignOutButton`, and its workspace menu, `WorkspaceSwitcher`), the
  dashboard (`Dashboard.tsx` in its shell: the rail, `Rail.tsx`, with its
  sections, `railSections.tsx`, and the workspace and account menu at its
  foot, `WorkspaceAccountMenu.tsx`; the panel's toggle,
  `PanelToggle.tsx`; the breadcrumb bar, `Crumbs.tsx`; and the open rail section's
  panel, `SectionPanel.tsx`; with
  the switch and the invites' answers both workspace menus share,
  `useWorkspaceSwitch.ts` and `useInviteAnswers.ts`), its list
  of sections `sections.tsx` with each section's page, such as
  `OverviewPage.tsx` with `OverviewRuns` and `CopySlug`, and `RunsSection.tsx`
  with the list and a run's page (see "Runs"), which holds a run's session
  through `useCloudSession`, stops it with `RunStop` and shows it with
  `SessionConversation`, whose chat, `SessionChat` (with the per-session drafts
  of `composerDrafts.ts` and the starred models of `useModelFavourites.ts`),
  loads only once there is a conversation to show (live, or from an ended
  session's record), and which shows `SessionStarting` while its sandbox starts
  (see "A run's session"), Customize's `McpsPage.tsx` with
  `McpConnections.tsx`, `McpRows.tsx`, `McpDrawer.tsx`, `McpActsAs.tsx`, `ActAs.tsx`
  (with `useActAs.ts`), `McpTools.tsx` and `McpConnectionDialog.tsx` (see "MCP connections"), Customize's plugin pages
  (`PluginsPage.tsx` with
  `LinkedPluginsPage`, `PluginDrawer`, `PluginDialog`, `AddFromGitHubDialog`,
  `PluginRows`, `PrivateSources`, `SourceSync`, what agents get of one, `PluginGiven.tsx`,
  the pieces they share, `PluginParts.tsx`, a file's text to read,
  `CodeReader.tsx`, and the hooks `usePlugins.ts`, `useOpenedPlugin.ts` and `useReading.ts`; and
  `SkillsPage.tsx`; see
  "Plugins"), and
  the breadcrumb bar on every page, `Crumbs.tsx`, with what it knows of each
  run, `runCrumbs.ts`; the Agents panel's Starred group `StarredGroup.tsx`,
  with a factory's star wherever it shows, `StarButton.tsx`, and the
  person's presses of stars, `useFactoryStars.ts`; its Factory group `FactoryGroup.tsx`,
  with the picker,
  `FactoryPicker.tsx`, `FactoryTile`, `Highlighted` (the part of a name that
  matched), `useFactories`, the list handed to the pages that show it,
  `factoriesContext.ts`, `NewFactoryDialog`, the Factories page,
  `FactoriesPage.tsx`, and a factory's pages, `FactoryView.tsx` with
  `FactorySessionPage` (the
  text it holds per factory while the person is away,
  `factorySessionDrafts.ts`, and the start on its way,
  `factorySessionStarts.ts`), `FactoryDefinitionPage` (its
  `FactoryFileTree`, `EditorTabs`, `CodeEditor` with its languages,
  `editorLanguages.ts`, and its rendered view of Markdown,
  `markdownRendered.ts`, `MarkdownViewToggle`, `ProblemsPanel` and the
  edits it keeps while the person is away, `factoryDrafts.ts`),
  `FactorySettingsPage` with `FactorySlackSection` and `FactoryMcpSection`, and
  `SourceChoice`), the page's theme around everything it draws
  (`AppTheme.tsx`: `AppTheme` and `useThemeControl`, with the reveal of a
  new scheme, `themeReveal.ts`), Settings
  (`SettingsDialog.tsx`, its pages in `settingsPages.tsx`: `AppearancePage.tsx`,
  `GeneralPage.tsx`
  with `WorkspaceIconPicker`, `ConnectionsPage.tsx` with
  `ConnectionsOverview.tsx`, `GitHubConnectionPage.tsx` and
  `SlackConnectionPage.tsx`, drawn with `ConnectionParts.tsx`,
  `ModelKeysPage.tsx`, `MembersPage.tsx`, and `TeamsPage.tsx` with
  `TeamCard.tsx` and `TeamNameForm.tsx`), the pieces they share (`Avatar`,
  `WorkspaceIcon`, `BrandMark` on the sign-in screen) and `styles.css`. A hook
  goes beside them (`usePoll.ts`: `usePoll`, `useNow`; `useSandboxLinks.ts`,
  a session's links for its chat). A screen asks a
  service and shows what comes back. It does not fetch, touch the address or
  know Better Auth.
- `build/` holds the build's own code (`thirdPartyNotices.ts`,
  `themeBeforePaint.ts` and `commit.ts`, which `vite.config.ts` loads): it
  runs in Node as the page is built, is in no layer and never in the page,
  but for the one script `themeBeforePaint.ts` writes into `index.html` (see
  "Appearance").
- The entry wires the page. `src/main.tsx` mounts `ui/App` inside
  `ui/AppTheme` (Radix's `Theme`, in the scheme the person's theme comes
  to), and `src/env.d.ts` declares the build constant (`__CONSOLA_COMMIT__`)
  that `vite.config.ts` defines: `CONSOLA_COMMIT` when the build is handed
  one, a whole commit id or the build stops, as the app's `Dockerfile` hands
  it (a Docker build has no `.git`), else git's HEAD (`build/commit.ts`).
  Turborepo hands a task only the variables it declares, so `turbo.json`
  declares it for `build`: without it, a build through Turborepo stamps git's
  HEAD whatever it is handed, and a cached page can name another commit.
  There is no version constant: the cloud runs a commit, not a release.
- `Dockerfile` and `Caddyfile` are the app's container: the page built from
  the repository's root, served by Caddy with `/api` handed to the API on the
  same origin (`apps/cloud-api/README.md`, "Run the whole cloud with
  Docker"), for `docker compose` and a cloud on one machine. Consola's own
  cloud serves the page from a Cloudflare Worker instead (`apps/edge`), which
  must keep every rule `build/frontDoor.test.ts` holds the Caddyfile to: the
  frame-refusal headers on every answer, `/api` alone to the API, the
  client's one address in `X-Forwarded-For`, no token in a log, and an asset
  kept for good only once it is there. Its own `src/frontDoor.test.ts` reads
  the Caddyfile and `FRAME_REFUSAL_HEADERS`, so a rule changed here fails
  there until the Worker follows.

## The dependency rule

- `domain` imports only `domain` and `@consola/factory-spec`, the factory
  files' schema and parser (MIT, no I/O, no Node builtin), so the page checks
  files with the rules the API saves them by. It imports no other package and
  refers to no browser global: `window`, `document`, `fetch`, `history`, `location`,
  `localStorage`, `sessionStorage`, `navigator`, `XMLHttpRequest`,
  `WebSocket`, `globalThis` or `self`.
- `services` imports `domain` and `services`, and packages, but never `ui`,
  `react`, `react-dom`, `@radix-ui/*` or a `node:` builtin.
  `better-auth/react` is allowed there: it is Better Auth's client for the
  browser, and `authClient.ts` is the one file that uses it. So are
  `@consola/conversation-client` and the wire it speaks,
  `@consola/conversation` (both MIT, no I/O of their own): `sessionChat.ts`
  holds a running session's chat with them, and `effect` is its runtime. It
  refers to no `fetch` or `XMLHttpRequest`: the API is reached only through
  `createApi`'s client, typed by the contract, so a call with types written by
  hand fails the boundary test. The session's host is no API: the client
  reaches it with Effect's `FetchHttpClient` and `Socket`, the page's own
  `fetch` and `WebSocket`, which this app's code never names. Effect's
  network entries (`effect/http*`, `effect/socket`, `effect/rpc`,
  `effect/workers`) are `sessionChat.ts`'s alone (`ONLY_IN`), so no other
  service can call the API around `createApi`.
- `ui` imports `domain`, `services`, `ui`, `react`, `@radix-ui/themes`,
  CodeMirror (`@codemirror/*` and `@lezer/*`, the definition's editor, in
  `CodeEditor.tsx`, `editorLanguages.ts` and `markdownRendered.ts`) and
  `@consola/conversation-ui` with its stylesheet (the chat's view, in
  `SessionChat.tsx`, its draft's types in `composerDrafts.ts`, and the words
  and model readings `chatFacts.ts` takes from it for the info panel, in the
  chat's own chunk), never `better-auth`, `effect` or the chat's client,
  so it opens no socket. It refers to no `fetch`, `history`, `location`,
  `localStorage`, `sessionStorage`, `XMLHttpRequest` or `WebSocket`, directly
  or through `window`. The build constants are compile-time values, not I/O,
  so `Footer.tsx` may read them.
- Services are called from `ui`. A screen calls the service behind what it
  shows or does: `App.tsx` loads the page's state, and a card calls the
  service behind its own button (`SignInMethods.tsx`, `SignOutButton.tsx`,
  `WorkspaceAccountMenu.tsx`, `CopySlug.tsx`, `CreateWorkspaceCard.tsx`,
  `WorkspaceSwitcher.tsx`).
  `domain` and `main.tsx` call none.
- No file imports another app or a workspace package (`@consola/*`), but
  `ui`, which imports `@consola/conversation-ui` (the chat's view, which opens
  no connection), `services`, which import `@consola/conversation-client` and
  `@consola/conversation` (the chat's connection), and `domain`, which imports
  `@consola/factory-spec`. No other layer imports any of them, and no test
  does. None of them imports anything of an app's.
- Test files (`*.test.ts`) are exempt from the layer rules (the never-import
  list still applies), because they wire real pieces together the way the
  entry does.

`src/boundary.test.ts` enforces the rule. It reads every file's imports from
the TypeScript syntax tree (`import`, `import type`, `export … from`, dynamic
`import()`), and the browser globals the layers refuse. Only a reference
counts, directly or through `window`, never a property or a prop that shares
the name (`props.location`, `{ location: '/' }`). A file that sits in no layer
fails it too. The rules are data at its top (`LAYERS`), so a new layer or
folder is added there first, and a workspace package a layer may import all
the same is in that layer's `allows`.

## The API's contract

`src/domain/apiContract.ts` is `cloud-api`'s API as types, generated from
its `openapi.json`, which the app reads as a file and never imports
(`pnpm --filter @consola/cloud-web api:generate`; `apiContract.test.ts` fails
while it is stale). It is types only, with no import and no I/O, so it sits in
`domain`; Biome leaves it alone, since it is compared byte for byte. It is the
one contract: accounts, workspaces, connections and everything a workspace
holds are routes of the one API. `cloud-api` generates its `openapi.json`
from the app it composes (its `openapi.test.ts`), so the types follow the
routes that run.

- **A type the API answers in comes from the contract**, never written by
  hand: `Me`, `MyWorkspace`. Services call the API through `createApi`, so a
  path, a body or a status the API does not have fails the typecheck.
- **The page's own copies are checked against it.** `REGIONS`, the problems
  and `ROLE_NAMES` must hold exactly what the contract does
  (`workspace.test.ts`'s type checks, `satisfies`): a region, a role or a
  problem the API gains fails the typecheck until the page names it.
- **The types do not check what arrives.** An answer from something that is
  not the API (a proxy's error page) or from a newer API is still read
  defensively, so a service keeps its checks of the status and the body's
  shape.

CI checks this app with every change to `cloud-api`
(`.github/scripts/ci-scope.mjs`), since the package graph cannot see a file
read across apps.

## What a workspace holds

A workspace's teams, factories, runs, cloud sessions and connections are the
API's company routes. The API takes the person and the workspace from the
session's cookie, never from the request; the page shows one workspace, and
another tab can switch the session's to another one.

- **Every call names the workspace the page shows**, in the header
  `x-consola-workspace` (`WORKSPACE_HEADER`). `createApi({ workspaceId })`
  sets it on every request of its client, and `workspaceCalls`
  (`services/workspaceCalls.ts`) builds such a client for each call of the
  teams, factories, runs and cloud sessions services; the connections calls
  in `api.ts` build their own. A service is given the workspace and never
  reads it from anywhere else. The header is a guard: a call whose workspace
  is not the session's active one is refused (409 `workspace_switched`), and
  nothing is read or written for it. The page holds no token and no second
  address.
- **The caller's refusals mean the same on every route**, so
  `workspaceCalls` reads them once, before a service reads the rest
  (`callerRefusalOf`): a 401 (`signed_out`) is `signed-out`; a 409
  `workspace_switched` or `no_active_workspace`, or a 403 `not_a_member`, is
  `switched` (another tab switched the session's workspace, or the person
  left it, so the page can no longer vouch for what it shows). Anything
  else a service does not expect, a 400 `invalid_request` (the header
  missing) or a proxy's error page included, and a call that never arrives,
  is `unavailable`. These are `domain/refusal.ts`'s `Refusal`, said by
  `messageForRefusal`, which every page of a workspace's uses. A 403
  `not_a_member` is also reported (`services/removal.ts`: `reportRemoved`, from
  `workspaceCalls` and `loadConnections`), and `App` answers it with
  `domain/removal.ts`'s `removalOf`: "You’re no longer in <workspace>.", then a
  switch to another workspace the person is in, or the create page.
- **A workspace is whole from the moment it is made.** The API makes its
  first team with it, so no page waits for a workspace being set up, and no
  answer means "not yet".
- **The page reaches the API through its own origin.** The dev server
  proxies `/api` to `cloud-api` on 3100 (`vite.config.ts`), so the cookie is
  first-party and the API needs no CORS.

## Teams

Settings → Teams (`#/settings/teams`, an entry of `SETTINGS_PAGES` after
Connections: `ui/TeamsPage.tsx`, a card per team in `ui/TeamCard.tsx`) shows
the workspace's teams, which live in the API (`apps/cloud-api/AGENTS.md`,
"Teams"). The API is the authority on every
rule; `domain/teams.ts` keeps a copy of the name rule (`checkTeamName`) to
check a name before sending it, and `domain/teamMessages.ts` says every
answer. The page is built from Settings' shared classes (the title,
descriptions, `.settings-button`, `.settings-chip`) and its own, all `teams-*`
in `ui/TeamsPage.css`.

- **A team's menus open inside Settings' dialog** (`useSettingsMenuHost`;
  see "Settings"), or they would take no click.

- **Every call names the workspace the page shows** (`teamsService`, through
  `workspaceCalls`; see "What a workspace holds"), so a page another tab has
  switched away from is `switched`, and changes nothing.
- **A team names its members by id.** Their names come from the API's
  accounts (`GET /api/me/workspace/members`), loaded beside the teams; an id
  it no longer lists shows as someone who left (`memberOf`).
- **Controls follow the API's answer**: `canManage` shows New team, the ⋯
  menu (Rename, and Delete for any team but the first), Add member and each
  member's ×. A member sees the teams they are in and no control.
- **Every change loads the teams again** (`onChanged`), so the page shows what
  the API holds, whoever else changed it. A change refused because the team
  is gone, the person may no longer manage teams, or someone left the
  workspace reloads too, and says why.
- **States the API answers** (`messageForRefusal`): `unavailable` (the API
  does not answer), `switched` and `signed-out`, each with its sentence and,
  where it can help, Try again.

The section needs the API running (`pnpm dev:cloud`).

## Factories

The workspace's factories live in the API with their files
(`apps/cloud-api/AGENTS.md`, "Factories"), and the dashboard reaches them
as Teams does (above, and "What a workspace holds": the workspace named on
every call, the states the API answers). The Agents panel shows one factory
at a time, after Entire's projects: a picker for the current factory, with only
that factory's pages under it, drawn as the desktop app draws its sidebar; the
Factories page lists them all.

- **Read once, for every place that shows them.** `useFactories`
  (`Dashboard`) reads `GET /api/factories` and `GET /api/teams` together, so
  the panel, the picker, the breadcrumb bar, the Factories page
  (`factoriesContext.ts`) and the factory page open always agree, and reads
  them again after any create, rename or move.
- **The API decides who sees which factory**: owners and admins every
  factory, a member the factories of the teams they are in. The page shows
  the list exactly as it comes and never filters it; nothing on the page
  reads the person's role.
- **The teams beside it are the API's list for the person.** They name
  each factory's team, and they are the only teams offered to own one, when
  it is made and when it moves: exactly the teams the API lets the person
  make a factory for, or move one to. A team the list does not hold (read
  between a change and the next load) is "Another team", never an id.
- **The panel's group** (`FactoryGroup`), under Overview, Runs and
  Factories, which stay whatever factory is picked: the heading Factory, with
  + for New factory; under it the picker's trigger, the current factory's
  tile (its initial on a square its id colours, `factoryHue`, so it keeps it
  when renamed), its name and the up-and-down chevrons, nothing else (no
  team: "Team / Factory" read as one name); under that only the current
  factory's rows: New session, Runs (the Runs list narrowed to it,
  `#/runs?factory=<id>`, `hashOfFactoryRuns`), Factory definition and
  Settings. When another factory is picked, its tile and name come into the
  trigger quickly where the last one's were. What could not be listed is one
  quiet line under the heading (loading, Consola Cloud not answering, another
  workspace open, signed out), with Try again where it helps; no factory is
  "No factories yet", with New factory beside it and + still there.
- **Stars are the person's own, kept on their account** (the API's
  `factory_star`: `apps/cloud-api/AGENTS.md`, "Factories"), so they follow
  them to every browser. The list says on every factory when the person
  starred it (`starredAt`), so the one read is every place's. A factory's star
  (`StarButton`, a toggle named "Star <name>" whose `aria-pressed` says
  whether it is starred, its tip what a press does) sits beside the picker's
  trigger, before its chevrons, where Entire puts its heart (the trigger
  keeps its room, so a name never runs under it), and at the end of each row
  of the Factories page, never inside the trigger or a row's link. It shows
  filled while the factory is starred, and otherwise while its place is
  pointed at or holds the keyboard (always, with no pointer to hover);
  starring it pops it once. A press shows at once everywhere
  (`useFactoryStars`, laid over the list with `shownWithPresses`) and is
  sent (`factoriesService.setStar`: `PUT` or `DELETE
  /api/factories/{factoryId}/star`); a factory's presses go one after
  another, so the API ends as the last says, the list is read again once the
  API took it, and only then is the press let go (`settled`), so nothing
  blinks. A press the API refused goes back at once and is said in one line
  (`starFailureLine`) with Try again, in the Starred group and above the
  Factories page's rows, until the next press. Presses never cross to
  another workspace.
- **The Starred group** (`StarredGroup`), between Factories and the Factory
  group, after Entire's Favorites, shows only while something is starred (or
  a press failed): the heading Starred over a row per starred factory, in the
  order starred (`starredOf`), its 16px tile and name. A row is a link to
  where the picker would lead (`destinationOfPick`), so choosing it picks
  that factory in the Factory group under it and keeps the kind of page; the
  current factory's row keeps a quiet fill (`aria-current`), lighter than an
  open page's. A row's star, at its end while the row is pointed at or holds
  the keyboard, takes it out; with the keyboard on it, the keyboard goes to
  the next row's star (or the one before), or to the picker's trigger once
  none is left.
- **The current factory** (`currentFactoryOf`) is the one the address names
  (`factoryNamedBy`): a factory's page, the Runs list narrowed to one
  factory, or a run once its record (or the list that showed it) says its
  factory; else the one the person last picked in this workspace, as this
  browser keeps it (`pickedFactoryStore.ts`, read defensively, only a
  convenience); else the first listed. A factory the address names becomes the
  one last picked, so Overview, the Factories page and MCPs keep showing the
  factory the person was just in. One the list does not hold (gone, or now
  another team's) is passed over.
- **The picker** (`FactoryPicker`, a Radix Popover in the app's look, wider
  than the panel's trigger so a name is read whole, a long one on two lines
  with all of it in the row's title) opens from the panel's trigger and from
  the chevron beside the factory in the breadcrumb bar, lined up with the
  factory's name there. Its search field ("Switch to…") takes the keyboard and
  narrows the factories as it is typed (`factoriesNamed`: by name alone, the
  names that start with it first, then those with a word that does, the part
  that matched set in full weight, `Highlighted`), each a row of its tile and
  its whole name, ✓ on the current one. It is a combobox over one listbox: the
  arrows, Home and End move through the rows while the keyboard stays in the
  field, Enter takes one, Escape and Tab close it and hand the keyboard back
  to what opened it, and a click outside closes it. At its foot, in view
  however long the list: All factories (the Factories page) and New factory.
  Typing a name no factory has offers "New factory named “…”"
  (`newFactoryNameOf`), which opens New factory with that name filled in.
- **Picking keeps the kind of page** (`destinationOfPick`): on a factory's
  page, the same page of the picked factory; on Runs (narrowed or not, its
  other filters kept, as the list's own factory chip keeps them) or a run, the
  picked factory's runs; anywhere else (Overview, Factories, MCPs) its
  definition.
- **The Factories page** (`FactoriesPage`, `#/factories`, the third of the
  Agents panel's pages), after Entire's Projects page: "Search factories…" at
  the top left (`/` puts the keyboard there, as on Runs) and New factory at
  the right, then a row for each factory the API lists, in its order: its
  tile, its name over its team, and quiet facts at the right that the list
  itself says (where its files come from, its latest version and when that was
  saved), which give way first when the column is narrow. No count of its
  runs: that would take a read of Runs per factory. A row opens the factory's
  definition. The search narrows the rows by a factory's name or its team's
  (`factoriesMatching`), the part that matched marked. Its states: loading
  (still rows), unavailable with Try again, no factory yet (what a factory is,
  and New factory), and no match (New factory named “…”, and Clear search).
- **A factory has three pages, and only those**, at
  `#/factories/<id>/<page>` (`factoryRouteOfHash`, `hashOfFactoryPage`), in
  the panel's order (`FACTORY_PAGES`): New session (`session`), Factory
  definition and Settings; the panel lists the factory's Runs between the
  first two, the Runs list narrowed to it, no page of its own. A page comes
  with its own epic; never list one that does nothing. A factory with no
  page named, or one this build does not have, opens its definition
  (`DEFAULT_FACTORY_PAGE`), though New session is listed first: it is where a
  person starts something with the factory, the other two what it is made of.
  `#/factories` alone is the Factories page, and so is an id that cannot be
  read; every factory address made before still opens its page.
- **A factory's page** (`FactoryView`) sets its tile and name over a row of
  its facts (its team, where its files come from), then the page; New session
  and the definition lay themselves out on the whole sheet
  (`factoryLayout`). A factory the list no longer holds is gone, or now
  another team's, and the page says so.
- **New session** (`FactorySessionPage`, `FactorySession.css`) starts a
  session with the factory, for its orchestrator, with the person's first
  message (`apps/cloud-api/AGENTS.md`, "Requests from the web"), as canvas
  option G draws it: a centred column of at most 760px whose first row is
  the factory's tile at 40px beside its name,
  then a plain text area that grows with what is typed ("Message <name>…";
  Enter sends, Shift+Enter breaks the line, and Enter while an input method
  composes does neither), over a row with the "Private to you" chip (a lock;
  a pill by a literal radius, since `--radius-full` is square inside Radix),
  "A new session, its own run" and the send button (an arrow, named Send, off
  while the box holds only blanks or a start is on its way). The box takes
  the keyboard as the page opens. Sending is
  `cloudSessionsService.startFactorySession`
  (`POST /api/factories/{factoryId}/sessions`, through `workspaceCalls`,
  every answer read strictly: a refusal only with the status and the fields
  the contract gives it). A start belongs to the workspace and the factory,
  not to the page that sent it (`factorySessionStarts.ts`, in the page's
  memory, which the page subscribes to): while one is on its way, any page of
  that factory shows it sending and sends no other, even after the person
  left and came back; once the API took it, the text goes, and the session's
  run opens (`openHash(hashOfRun(id))`: a run's id is its session's) only
  while that factory's New session page is still shown
  (`showFactorySessionPage`), else nothing moves and the run is in Runs. The
  API saves the session and its run together or starts nothing (503
  `not_saved`), so a session it took always has the run the page opens. A
  refusal keeps the text and says why under the box, on the page or when the
  person comes back to it, until they change the text or send again (`factorySessionRefusalWords`: the message
  empty, too long or unsendable, the factory gone, no orchestrator in its
  files, connections that do not resolve in the API's own words, files that
  cannot be turned into a session, a repository or harness the runner does
  not offer, no model key for the harness its orchestrator runs on, which the
  409 names ("This workspace has no Claude Code key. An owner or admin can
  add one in Settings › Model keys."), no runner, GitHub not answering ("GitHub
  didn’t answer. Try again in a moment."), a session that could not be
  saved), and so does a
  start the API recorded but that ended `failed` at once because its runner
  could not be told, or its way to its MCP servers could not be made
  (`opensStartedSession`, `startEndedWords`), and the
  caller's refusals every page shares. What is typed is held in the page's memory per
  workspace and factory (`factorySessionDrafts.ts`, as `composerDrafts.ts`
  holds a session's), never in storage, and let go once a session starts.
  The page's words name the factory and say "session"; none says "agent".
- **Factory definition** (`FactoryDefinitionPage`) is where
  a factory's files are made and kept, in the browser, with no clone: files
  are added, renamed, removed and edited here, all a draft until Save. A
  factory is an agent team (`apps/cloud-api/AGENTS.md`, "Factories"): the
  steps design was dropped on 2026-11-28, and nothing of it is made or offered
  here. It
  stays at the level of files; forms over a file come later, on pages beside
  it. It takes the whole width of the page's sheet
  (`factoryLayout`) and loads only when it opens (`React.lazy`), since it
  carries the editor. A bar under the breadcrumb bar, which names the
  factory and the page ("Version N, saved <when>", "by you" when it was the
  person, `savedWords`; what Save will do, `changeLine`; Add a template,
  Discard and Save), the banner until it is
  hidden for good in this browser, then the files beside the editor:
  - **The files** (`FactoryFileTree`) as the folder holds them
    (`fileGroups`): `factory.yml`, then `agents/`, `automations/` and
    `skills/`, which always show, empty or not, a skill's files under the
    skill. A filter by path (`/` puts the keyboard there) hides the folders
    with no match. A file the person changed has a dot, one the saved
    version lacks "new", one renamed "renamed" with its old path in the
    title; its own problems a red count. An agent's or automation's row
    (`orchestrator/agent.md` under `agents`) leads with its folder's name, the
    one that tells it apart, and its file's name after it is quieter and gives
    way first when the row is narrow; a file deeper in a skill
    (`refs/queries.md`) sets its inner folder quieter instead, and that gives
    way first. A factory with no files shows its empty folders, and offers New
    agent, New automation, `factory.yml` and Add a template where the editor
    would be, under a line that says the first agent leads the factory.
  - **New by kind, never by path** (`factoryKinds.ts`). The + at the tree's
    top offers New agent, New automation, New skill, and `factory.yml` while
    there is none; each folder's + makes its kind, a skill's + a file inside
    it. Each kind is a folder: an agent is `agents/<name>/agent.md`, an
    automation `automations/<name>/automation.md`, a skill
    `skills/<name>/SKILL.md`. The person types a name in a field with the
    path's fixed parts around it (`agents/ [reviewer] /agent.md`; they give
    way to the name when the row is narrow, what follows it first), checked as
    it is typed (`checkNaming`: the name rule, a folder the draft holds a file
    in or holds one in under Removed, a skill's file path as a factory path),
    with one sentence under it (`nameSentence`). Enter makes the file from its
    kind's skeleton and opens it in front with the caret in its body. A
    factory's first agent is its orchestrator (`agentType: ORCHESTRATOR`,
    `holdsAgent`), a later one an agent it dispatches (`CUSTOM`); an
    automation's skeleton names no `agent:`, so it goes to the orchestrator,
    takes an opened pull request, and is `enabled: false`, so it starts no
    run until the person turns it on; `factory.yml`'s holds `version: 1` and
    an empty `repos:`, said in a comment. Each passes the checker, but an
    automation in a factory with no orchestrator yet, which the problems say.
    The name rule is the narrowest of factory-spec's (an agent's or
    automation's folder and a skill's), copied and pinned by
    `factoryKinds.test.ts` through the checker, so the page's bundle never
    loads factory-spec early.
  - **Rename and delete** from each file's ⋯, also on a right-click, and F2
    and Delete on the row (`factory.yml` deletes only, and so does any file
    the team does not read, a steps file among them; a skill's `SKILL.md`
    neither, its skill's ⋯ acting on the folder). Renaming an agent or an
    automation renames its folder (`agents/ [reviewer] /agent.md`). A rename
    keeps the file's text and its tab's place, and renaming it back leaves no
    change; renaming a skill moves its folder and its `SKILL.md`'s `name:`,
    and renaming an agent moves nothing else either (an automation's
    `agent:`, or a `spawnableBy`, naming it shows as a problem). A delete asks nothing:
    the file, or the whole skill as one entry, waits under "Removed on save"
    with the person's text, and Restore brings it back as it was (off, and
    saying why, while a file holds a path it would take).
  - **The editor** (`CodeEditor`, CodeMirror 6) shows the files open as tabs
    (`EditorTabs`, `factoryTabs.ts`; closing one keeps its edits; a tab names
    a file in a folder of its folder by that folder too, `review/agent.md`,
    since every agent's file is an `agent.md`), each file
    keeping its own undo history and place, which follow it when it is
    renamed (`pathMoves`); a change is always the shown file's, at the path
    it has now. YAML, and Markdown with YAML
    front matter (from `@lezer/markdown` itself: CodeMirror's Markdown
    package brings HTML, CSS and JavaScript along), shaded in the run page's
    colours; its look is an `EditorView.theme` on the app's tokens.
  - **A Markdown file is rendered, or source** (`MarkdownViewToggle` at the
    tab bar's end while a `.md` file is in front, or ⌘E in it), one choice
    for every Markdown file, kept in this browser (`services/markdownView.ts`)
    and rendered when it holds none. Rendered (`markdownRendered.ts`) is the
    same CodeMirror document drawn as it reads, never a second copy or a
    preview, so the file holds exactly what is typed, and undo, search,
    problems and reveals work as in source: headings at the scale's steps,
    emphasis, links in the accent, lists with bullets and a hanging indent by
    depth, tasks as boxes, quotes, code and the front matter on quiet panels
    ("Properties"), with no gutter, in a 68ch column. Its marks (`#`, `**`,
    `[…](…)`, a list's marker, the fences) are hidden by replace decorations
    and show where the selection touches them, while the editor has the
    keyboard: a block's on the caret's line, an inline span's inside it, a
    list item's while the caret is before its text. Each hidden stretch stays
    in one line, as a view plugin's must. `renderedDecorations` is a pure
    function of the state, so `markdownRendered.test.ts` reads it with no
    page. In it Enter goes on with a list and ends it on an empty item,
    Backspace at an item's start takes its marker, ⌘Enter or a click ticks a
    task's box, and ⌘B and ⌘I wrap the selection; none of it in code or the
    front matter. A link opens only on ⌘-click (Ctrl-click), only to an
    address written out in full (`linkTarget`), with `noopener`; an image
    shows its description, never its picture. Turning the view keeps the line
    at the editor's top where it was.
  - **Problems as the person types.** `factoryCheck.ts` runs factory-spec's
    `checkAgentTeamFiles` over the set shortly after typing stops: the very
    function the API's `checkFactoryFiles` checks a save with, so the two
    never drift. It reads `factory.yml` (`version: 1`, `repos:`), every
    agent, automation and skill and the references across them, and says of
    any other path what it is: a file in the old steps format
    (`automations/<name>.yaml`, `agents/<name>.md`, `environments/…`,
    `factory.yml`'s `automations:` and `mcpServers:`) says where the team
    keeps the same thing, so a factory saved before the design was dropped
    opens with its steps files named as problems, each to move or delete. A
    blank factory, or one with `factory.yml` alone, has none. It is loaded
    with `import()` once the page opens: it carries YAML and zod. factory-spec is built as CommonJS, so
    `vite.config.ts` has the dev server pre-bundle it and the build convert
    it (`COMMONJS_LINKED`). A problem shows in the panel under the
    editor (`ProblemsPanel`), as a wavy line and a red line number, and in
    the counts; one that only shows another file's (`cause`) is quieter and
    counted at its cause. A problem opens its file at its line and lights
    the line once. Save stays off while any problem of the files' own
    stands; ⌘S then lights the panel's head and says why.
  - **Save** sends every file as the next version, from the version they
    were read from (`POST /api/factories/{factoryId}/versions`, which
    answers the version it saved and nothing beside it), adds,
    renames and removals being only a different set: no service, route or
    contract knows of them. The API checks again and is the authority:
    what it finds that the page did not (its limits on the set) shows in the
    same panel, "nothing was saved". Someone else's save in between
    (`version_moved`, or a newer version the sidebar's list read) is said in
    a strip with "Bring in version N" (`broughtIn`), by one rule: what the
    person did stands, and every file where it meets a change of theirs is
    named. A file they did not touch takes the newer version (added and
    removed files included); one both changed keeps the person's text; one
    the person removed stays removed; one they only renamed takes the newer
    text at its new name; a skill's folder renamed or removed takes the
    newer version's files inside it along. What the person does while a
    save is on its way is kept (`afterSave`), and what it removed leaves
    "Removed on save". Discard returns to the saved version: new files go,
    removed ones come back, renames are undone.
  - **Add a template**, in the bar (and in a factory with no files), reads
    `GET /api/factory-templates` as it opens and lists each template, agent
    teams alone (today the code review team), with Add, which merges its files into
    the draft (`withFiles`): a file at the same path takes the template's
    text, a path the draft lacks is a new file, and one the person removed
    stays under "Removed on save". A strip says how many were added,
    replaced and left alone (`templateAddedLine`). Nothing is saved until
    Save; Discard drops them with every other change.
  - **Unsaved edits** stay in the page's memory per workspace and factory
    while the person moves around the dashboard (`factoryDrafts.ts`), with a
    dot on the sidebar's Factory definition row; closing or reloading the tab
    asks first. Nothing is written to storage. Discard asks first, in place.
  - **Moments, once each**: Save turns green and its check draws itself as
    the version number rolls over; the last problem fixed draws a green
    check in the panel's head; the Markdown switch's thumb slides to the view
    chosen and the file settles into it; a task's box fills and its tick
    draws itself as it is ticked, never as a file opens on ticked boxes. None
    plays under `prefers-reduced-motion`.
- **Settings** (`FactorySettingsPage`): Name, renamed in place; Team, moved
  to another of the person's teams by Move, which asks first, in place,
  since it changes who sees the factory; and Files, the source shown and not
  changeable yet (`SourceChoice`). Whoever sees a factory may rename and move
  it, so there is no `canManage` to read; each sends
  `PATCH /api/factories/{factoryId}` with its one field. There is no delete.
- **Slack** (`FactorySlackSection`, under Settings; see "Slack") is the
  factory's own Slack app.
- **MCP servers** (`FactoryMcpSection`, under Slack; see "MCP connections")
  are the servers the factory's agents may use and what their files ask of
  them.
- **New factory** is a dialog over the dashboard (`NewFactoryDialog`, a
  native modal `<dialog>` drawn as the desktop's dialogs), opened from the
  group's +, the picker's foot, the Factories page, or a name typed that no
  factory has (filled in, `newFactoryDraft`), the keyboard in the name: a name
  (`checkFactoryName`, the API's rule), the team that owns it (chosen for
  the person when they are in one only) and where its files come from:
  stored by Consola, with a GitHub repository shown as coming later and never
  chosen. Every problem is said under its field (`messagesForFactoryChange`).
  Someone the API lists in no team is told to ask an owner or admin to add
  them to one. Once made, it closes, the list is read again, and the new
  factory, now the current one, opens on its definition.

## Runs

The Runs section (`#/runs`, `ui/RunsSection.tsx`, a `wide` entry of
`SECTIONS` after Overview) shows the workspace's runs, which live in the API
(`apps/cloud-api/AGENTS.md`, "Runs"), through `runsService`
(`services/runs.ts`), naming the workspace on every call as Teams and
Factories do. The API decides
everything: which runs a person sees (a member, those of their teams'
factories), each run's phase, the chips' counts and the factories the picker
offers (`facets`). The page never derives a phase.

Every run is an agent run (below, "Agent runs"): a request handed to an
agent of a factory's team (`RunDetail.agent`, by default its orchestrator),
whose `conversation` is a cloud session it works in, started by a pull
request's event, a message in Slack or a person's New session. The steps
engine, whose runs had step traces, approvals and the automations a request
started, went on 2026-11-28; the API keeps nothing of it either
(`apps/cloud-api/AGENTS.md`, "Runs"), and nothing on these pages draws it.

- **The address holds the place.** The list is `#/runs`, its filters after
  `?` (`runFilters.ts`: `filtersOfQuery`, `queryOfFilters`, one order for one
  set, an unknown value dropped, an older link's `automation`, `trigger` and
  `background` among them); a run is `#/runs/<id>` (`runsRoute.ts`), and
  whatever follows its `?` (a view, a step or an automation an older build
  kept there) is let go. A run opens as a new history entry (its row is a
  link); a filter changed replaces the entry (`showRunsFilters`, which tells
  its listeners, since `replaceState` fires no `hashchange`; the dashboard is
  one, so the bar and the panel follow a factory picked in the list). The
  run's page leads back to the list as the section last showed it.
- **Filters**: the factory picker (every factory, a team's, or one, under
  their teams: `factoriesByTeam`), My runs, a chip per phase with the API's
  count (Running, Complete, Failed, Blocked for `needs-you`, Cancelled for
  `stopped`; several at once are any of them), and search, which the list
  follows once typing settles (`/` puts the keyboard there). Clear, at the
  chips' end, shows while any is set.
- **The list reads itself again** (`usePoll`): every 5 s while a run shown
  can change, every 30 s once none can, never while the tab is hidden
  (`pageVisibility.ts`), and at once when it shows again. One read at a time;
  a new filter starts again, and a read for the old one is never shown. A
  refresh asks for the newest runs, as many as are shown (`refreshLimit`, up
  to 100), and `mergeRefresh` lays them over the rows, keeping any pushed past
  its end, so Load more goes on after them. A refresh that fails keeps the
  rows and says when they were read.
- **A row** is Warp's, and a link to the run's page: the status, the title,
  the item and factory as tags, who started it (a member's picture, someone
  who left, or an event's mark: `starterOf`) and when. The Overview's Recent
  runs are the same rows.
- **A run's page** is the desktop's session: its header (a status chip, Stop,
  the item's link and the info panel's toggle, under the breadcrumb bar,
  which names the run under its own factory, "Consola / factory / Runs /
  name", however it was opened: see "The dashboard"), the main pane, its
  conversation (`ui/RunPane.tsx`), and the info panel (`ui/InfoPanel.tsx`,
  the desktop's sections, rows and folds, redrawn; `ui/RunInfoPanel.tsx`).
  Its first section is Request: its status, who or what started it, the
  automation of its team that fired, its factory and version, a link to the
  factory's definition, the agent that takes the first turn
  (`RunDetail.agent`), its item, and when it started and ended; then Harness
  and model, Usage, Sandbox and Agents (below, "How a run ran"), unless its
  session could not be read. It reads the run again every 3 s while it works, every 15 s while it
  waits on someone, and not at all once it has ended. Whether the panel shows
  and which sections are folded are kept in this browser (`runPagePrefs.ts`).
- **How a run ran** (`domain/runFacts.ts`, drawn by `RunInfoPanel`'s
  `InfoFacts` and `InfoFact`: a quiet name and the fact at the row's end,
  cut with an ellipsis, the whole in its `title`). Each fact comes from what
  knows it, and says nothing it does not:
  - **Harness and model**: the harness the session runs (`CloudSession.harness`,
    "Claude Code" or "Codex", with the CLI's version while a running
    session's host lists it); the model its turns reported running on
    (`threadFacts.ts`, `providerTurns[].model`), named as the host lists it or
    as people say it (`modelName`: "Claude Opus 5.5"); the thinking level,
    speed, Ultracode and access mode the thread was set to, read as the model
    picker reads them (`ui/chatFacts.ts`, over `conversation-ui`'s
    `thinkingLevelsOf`, `modelModesOf` and `RUNTIME_MODE_WORDS`). What a file
    asks for is never said as what ran: before a turn reports its model, the
    row says the thread's or the agent file's model with "· requested"
    (`RunDetail.agents`, the API's reading of the version the run executed),
    and once one does, a note says what the file asked for when that is not
    what ran, and the models earlier turns ran on. A level nothing set is
    "Default", the harness's listed default named only in its `title`.
  - **Usage**: the thread's turns (one per message it worked on), how long
    they took together, the tokens its ended turns used ("At least" when one
    did not report all of it), its context as last reported, the harness's
    own subagents, and the run's cost when one was reported. What the agents
    it dispatched used is in their own conversations, which nothing reads:
    Agents says so.
  - **Sandbox**: the repository (a link to it on GitHub), the commit a pull
    request's run checks out (a link) or "Default branch" (which commit is not
    recorded) or "Empty folder", and where it runs.
  - **Agents**: what the runner reported of each dispatched agent (below,
    "The agents it dispatched"), with the model its file asks for.
  - **Live, then ended.** The chat reads the facts from the thread it shows,
    live or from the record (`SessionChatView.facts`, kept as one object
    until it says something new, so a reply streaming changes nothing), and
    tells the page (`SessionChat`'s `onFacts`); `useCloudSession` keeps them
    (`facts`, `mergeChatFacts`), so what only a live host says (the CLI's
    version, the model's levels) stays once the record takes the chat's place.
  - **No row jumps.** A fact still to come keeps its row with a dash ("Not
    known yet" for a screen reader); a fact that will never come is left
    out: a session that never ran has no model settings or usage, and a
    conversation that cannot be read says so once (`CONVERSATION_LOST_WORDS`).
  - **Untrusted.** Every name (a model, an agent, a file, an automation) is
    drawn as text, and a link is made only from what reads as a GitHub
    repository and a 40-character commit (`gitHubUrl`). The facts are the
    run's page's, so a private request's reach nobody but its person.
- **Stop** (`RunStop`, in the header) shows while the session a run's
  conversation is held in starts or runs, to whoever the API shows that
  session to: a request from Slack or an automation's, any member; one from
  the web app, its person. It asks first, in place ("Stop this run?", Keep it,
  Stop run), since what was not pushed is lost, then sends
  `cloudSessionsService.stopSession`, shows the session ended at once
  (`showStopped`) and reads the run again. A stop that failed leaves Stop
  there and says why in a line under the header (`messageForStopAnswer`).
- **A run's conversation is its cloud session's.** An agent run is a request
  whose `conversation` names its session (see "A run's session", "Agent
  runs"). The page reads that session for itself (`useCloudSession`, from
  `RunPage`'s `WithHeldSession`, keyed by the session), so the header's Stop
  and the info panel follow it; its main pane shows it (`RunPane`, through
  `SessionConversation`).
  - **One conversation.** Once the chat has a conversation to show, live or
    read from the session's record, the pane is the chat alone
    (`SessionChat`, see "A run's session"): no report above it (the orchestrator's
    result is its last message), no line of where the run came from (the
    info panel and the header say it), no warning about unpushed changes
    (nobody types changes into an agent run), and no outcome under it: a
    session that failed says why in its ended line, and one that stopped as
    it should says nothing beside the chat's own ended line.
  - **The chat fills the pane, laid out as the desktop's session**
    (`.run-conversation[data-chat]`, while the session runs, and while the chat
    shows its conversation or has it on its way: `ConversationShowing`, which
    the chat tells the pane, `conversationShowingOf`; an ended one whose record
    is still saved, or was never kept, keeps a frame of its own height under
    the request): the page
    is the window's height (`.run-page:has(…)`), the pane drops its gutter,
    and the chat spans it whole, from the header down, with no box of its
    own, so its scrollbar sits at the pane's edge beside the info panel;
    conversation-ui centres the items in the conversation's measure
    (`--cui-content-width`, 52rem) and the composer under them, 96px wider
    (`--cui-composer-width`), and a stale read's line keeps the items' column
    above it. It opens at its latest message. Nothing in the pane reaches past
    it (`overflow-x: clip`), so the info panel keeps its 300px in the window
    at every width. At 960px and narrower, where the info panel stands above
    the pane, the page scrolls again and the chat keeps a window's height less
    the header.
  - **Its first message is the request** (`requestFramingOf`, see "Agent
    runs").
  - **The agents it dispatched** are the info panel's Agents section, after
    Sandbox (`AgentsSection`): each a row of its status (drawn as a run's),
    its name and "Working", "Done" or "Failed", live with the page's reads of
    the session, that opens on what its file asks it to run on (never what it
    ran on, which only its own conversation says) and its last report, as
    text with its line breaks kept; an agent run that dispatched none says so
    (`noAgentsWords`), and under any it did, that Usage does not count what
    they used (`DISPATCHED_NOT_COUNTED_WORDS`). Each
    report also reaches the conversation as Consola's message once its agent
    ends (`conversation-ui`'s host's messages).
  - **While no conversation shows or is on its way** (an ended session's
    record still saved, read again after a failed read, or never kept), while
    the session starts, and for a session that never ran (its start failed),
    the request as it was sent stands first, introduced as the chat's first
    message would be (`RequestMessage` with the framing), then what the
    session says (while it starts, beside its sandbox coming up), and how the
    run ended. Nothing is drawn around the chat while the session is first
    read or its conversation is on its way (a running session's, or an ended
    one's record in its first read): drawn then, the request and the outcome
    would flash for a moment before the conversation, which holds the same,
    in a layout of its own.
  - **A run read in a moment goes from its header straight to its
    conversation.** Every wait on the way (the run's loading bars, the words
    while its session is read, the chat's code or connection on its way, a
    record still saved) is said only once it lasts 400 ms (`data-waiting`, and
    `.session-record[data-tone="reading"]`), with no fade under
    `prefers-reduced-motion`; the record's first read is the timeline's shape
    of messages, which comes after 300 ms (`conversation-ui`). Each starts at
    the conversation's left edge (`RunPage.css`). The run's page starts loading
    the chat's code as it opens (`preloadSessionChat`), so the chat is drawn at
    once once there is one, with no loading line of its own.
- **A run's status** is one of the API's six (`statusWords`, `lookOf`):
  queued, running, waiting ("Waiting for an answer": an agent run waits on a
  person alone), completed, failed or cancelled; a word a newer API sends is
  said as it sent it, and drawn by its phase. A run starts on an event or by a
  person (`triggerWords`).
- **A request from Slack** says so wherever its item would show: its
  item is the message (`kind: 'slack'`, its permalink and first line, no
  `repo` or `number`), its `triggerDetail` says how it came (`slack_mention`,
  `slack_dm`, `slack_reply`) and `startedBy` is the linked person. The run's
  domain reads an item's kind as any word (`itemKindOf`), so `slackSourceOf`
  finds Slack by either sign: the row's tag is Slack's mark and "Slack", the
  info panel's row "Mentioned in Slack", "Direct message in Slack" or "Reply in
  a Slack thread" with Open in Slack,
  and the header's link opens the message. Its conversation says none of
  it again: the info panel's Sandbox section names the repository it works in
  once the session is read, or "No repository" for a factory that names none,
  and its chat opens on what the person asked (see "Agent runs").
  The run's record holds no repository for a Slack request (its item is the
  message), so the list's row names none.
- **A request from the web app** (a session a person started from a
  factory's New session page) is private: the API lists, counts and opens it
  for its person alone, owners and admins included, so only they ever see it
  here. It has no item and a `triggerDetail` of `web` (`isWebRequest`, which
  no other detail, one this build does not know included, ever reads as);
  `startedBy` is the person, and its title the first line of their message,
  as the API gives it. Where Slack's way would be said, it says where it came
  from: the row's tag is a lock and "Consola" ("Started in Consola, private to
  you" for a pointer and a screen reader), the info panel's row "Started in
  Consola" with "Private to you", and the request as it was sent, before the
  chat has a conversation, is "From you, privately" over its first line, the
  prompt folded under it (`requestFramingOf`). Its page holds its session as
  any agent run's does. Its trigger is `manual`, so My runs holds it (a
  request from Slack stays `event`).
- **A session's origin is read by its kind, never assumed.** An agent run is
  started by an automation on a pull request (`kind: 'automation'`, with an
  `item`), by a request from Slack (`kind: 'slack'`: its factory, its
  orchestrator, `via` (`mention`, `dm` or `reply`) and its message, with no
  `item`), or by a person from a factory's New session page (`kind: 'web'`:
  its factory, its orchestrator and its `title`, the first line of their
  message).
  `requestFramingOf`, which says how its first message came, branches on
  `kind`. Only `agent` is read directly, since all three have it.
- **Text a run carries is untrusted** (a request may be a pasted ticket): it
  is shown as text, never markup, and an item's address is a link only on
  `https:` (`safeItemUrl`), which the API also holds it to.
- **Type is the scale's** (`--font-size-xs` to `--font-size-xl`, the weights
  and line heights in `styles.css`), never pixels: 14px for titles, names,
  fields, buttons and chips, 12px for what supports them (meta lines, the
  info panel's rows), 11px only for tags.
- **States** are the API's, as Teams has them (`messageForRefusal`),
  with `invalid` (filters the API could not read: Clear filters) and a run
  not found (none, or one of another team's factories: the API says the
  same of both). An empty list says what fills it; one empty for its filters
  offers to clear them.

The section needs the API running (`pnpm dev:cloud`);
`pnpm --filter @consola/cloud-api db:seed` writes demo agent runs into a local
database: one finished, and two that never ran.

## A run's session

A run's conversation is held in a cloud session: a sandbox the workspace's
runner runs, with an agent CLI working in it (`apps/cloud-api/AGENTS.md`,
"Cloud sessions"). Its run's page is the one place the web app shows it, in
its main pane (`SessionConversation`, `SessionConversation.css`), from the
session `useCloudSession` holds. It reaches the API through
`cloudSessionsService` (`services/cloudSessions.ts`), naming the workspace as
Runs does, and the API decides everything: who sees a session (any member an
automation's or a Slack request's, only its person one from the web app), and
every status.

- **There is no Sessions section.** It went on 2026-12-02: every session
  belongs to its run. Its old addresses lead to Runs in place, with no entry
  in the history (`runsHashOfOldSession`, `Dashboard`): `#/sessions/<id>` to
  `#/runs/<id>`, `#/sessions` and `#/sessions/new` to `#/runs`.
- **A session with no run is not shown.** A person's session on a repository,
  which the API still starts (`POST /api/cloud-sessions`, with no factory), has
  no run, so the web app no longer starts, lists or opens one, and its old
  address leads to a run page that says the run isn't here. What the chat does
  only for such a session is still in the code and is marked so below: the
  unpushed-changes warning, the model picker and the sandbox links' cards. Side
  chats are too: an agent run's host offers none.
- **What shows** is `sessionScreen`'s. Starting: its words, read again every
  2 s, beside its sandbox drawn as it comes up (`SessionStarting`), and nothing
  else, since nothing has run yet to report: `STARTING_WORDS`, or, while its
  start waits in the shared pool's line (`inLine`), why, by the session's
  `waiting` (`WAITING_WORDS`: `workspace_cap`, "This workspace runs as many
  sessions at once as Consola’s pool allows. This one starts when one of them
  ends."; `runner_room`, "Waiting for a runner with room…"). The services read
  `waiting` strictly (`isWaiting`): a reason the page does not know, or none
  from an older API, reads as null, so the sandbox is starting.
- **The sandbox coming up** (`SessionStarting`, `SessionConversation.css`) is
  a box the size of the words' first line, beside them: it draws itself in as
  the row rises, the C's cursor (`BrandMark`) starts to blink in it half way,
  and once it is whole a lit stretch of its edge runs round it, for as long as
  the sandbox is made. While the start waits in the pool's line, nothing is
  made yet, so the box is dashed and only breathes, its cursor grey and still;
  once a runner takes it, the box draws itself whole where the dashes were.
  With `prefers-reduced-motion` each is drawn as it stands, still. The words
  are the row's status (`role="status"`); the drawing is hidden from a screen
  reader. In a run's pane it stands under the request, the box in the avatars'
  column and the words where the request's text starts. Running: the chat,
  read again every 5 s (every 10 s for a session with no run, under the warning
  that changes not pushed to a branch are lost: nobody types changes into an
  agent run, so one has none). Stopped or failed: the conversation read from
  the session's record, with no composer (the composer's own ended line), and
  no more reads of the session; a failure's words stand in a line above it
  (`.session-ended`), a stop's do not. A session that never ran has its words
  alone (below). A failure says the runner's message as it came, or the
  sentence for the API's code (`runner_restarted`, `runner_unreachable`,
  `runner_failed`, the shared pool's `runner_lost`, `start_waited_too_long`,
  `no_model_key`, which names the harness, `github_unavailable` and
  `claim_unreadable`, which says the fault is Consola's and never that a
  runner went away, and an
  agent run's four: see "Agent runs"), never a code.
- **The chat** (`ui/SessionChat.tsx`) is `@consola/conversation-ui`'s
  `ConversationTimeline` and, below it, its `ConversationComposer`, with the
  package's stylesheet, inside the page's Radix `Theme`. It fills
  `.session-chat-frame`, the rest of the window under the warning
  (`.session-conversation`: the timeline takes what the composer leaves and
  scrolls inside it); it shows no header of its own, since the page's names
  the session. The view and the client are most of the app's weight, so they
  are a chunk of their own, which a run's page starts loading as it opens
  (`preloadSessionChat`, while the run and its session are read), and
  `SessionConversation` draws the chat once there is a conversation to show, a
  running session's or an ended one's: at once when the chunk is there, so
  nothing suspends (React holds a boundary's content back for a moment once
  its fallback showed), else through `React.lazy`, which of the two fixed as
  it mounts, so the chat never mounts again. A chunk that cannot load is
  logged, then says so in its place (`CHAT_NOT_LOADED_WORDS`).
- **The connection is the services'** (`services/sessionChat.ts`,
  `openSessionChat`): the page asks the API for a pass (`POST
  /api/cloud-sessions/{sessionId}/pass`) once it reads the session running,
  and opens the chat with it; closing the chat (it unmounts) ends the runtime,
  the socket with it. The client (`HostConnection.layerWebSocket`) signs in
  at the address the pass names, with `gateway` set unless the pass says the
  address is the host's own (`throughGateway`: the answer's `via`, which the
  service reads strictly, `isPassVia`, and never the address itself), so it
  refuses an address the pass says is the gateway's that does not name this
  session, and plain `http:` off loopback, before any pass is sent: the check
  fails closed. The first pass is handed over once; every later one
  (renewal, a refused ticket, a reconnect) is asked of the API as the client
  wants it, only while the session runs (`shouldRenewPass`), and an answer of
  none (a 404) has the page read the session at once. The client follows the
  thread (`openLiveConversation`, its record read through
  `getCloudSessionRecord`'s typed answer, handed in as it is, with no cast, so
  a change to the route's answer the client's port does not take fails this
  app's typecheck; it is read only once the page says the session ended), and
  the composer's commands run through it (`composerCommand` with
  `conversation.command`), so `ui` holds no socket and no runtime. The runtime
  provides the page's `crypto` (`SecureRandom`, a command's id).
- **An opened step is read over the chat's connection** while the session
  runs (`SessionChatView.itemSource`, `conversation-client`'s
  `makeItemSource`): a command's output, an edit's change, an image, by the
  row's thread and item, so a side chat's rows read through it too. A command's
  output is followed as it runs only once the host's config says it streams one.
  Once the page reads the session ended, and for one that had ended before,
  there is no source (`null`), so an opened row says its output was not kept.
  Paths are shortened against the sandbox's folder
  (`SessionChatView.workspaceRoot`, the config's `cwd`; null until it comes, and
  for a session read from its record alone). No row offers to open a file, since
  the app has no view of a checkout, and every step is drawn: the app keeps no
  display settings of a person's. A step's images are `blob:` URLs, which the
  page's content security policy allows already.
- **MCP apps.** The chat hands the timeline an app host
  (`appHostOf`, `SessionChat.tsx`): each app's document is drawn only from an
  address the API gives as its frame opens, asked anew each time
  (`cloudSessionsService.appDocumentAddress`:
  `POST /api/cloud-sessions/{sessionId}/app-documents/{attachmentId}/address`,
  read strictly, an http(s) URL or nothing): the session gateway's app origin
  for the session (`<id>-<tag>.apps.<domain>`), never this page's or the
  session's address, with a grant of a minute for the person and that one
  document. The gateway serves the copy the runner carried out with the
  record, with the tool's policy, framed by this page's origin alone
  (`apps/session-gateway/AGENTS.md`, "How an app document goes"). The page
  asks only for a document the session's sealed record keeps (its entries'
  attachment ids, `keptAppDocumentsOf` in `domain/sessionChat.ts`, which the
  API alone gives an address for), so a running session's apps, whose
  documents are in its sandbox alone, are plain rows, as they are on a
  deployment with no `APP_DOCUMENTS_URL`. The host is made anew only when
  those ids change, once, as the record seals: `conversation-ui` has a row
  that shows no app ask a new host again, so the apps of a chat kept across
  the end draw once its record is sealed, with no reload. An app's commands
  run through the chat's conversation, live or stored
  (`SessionChat.runAppCommand`, `mcpAppCommand` with `conversation.command`),
  so an ended conversation refuses them in its own words. No link is
  opened for an app (`openLink` is not given). The frame itself is
  `conversation-ui`'s (sandboxed, no same-origin, messages only from its own
  window over its port); this page adds no `message` listener of its own, and
  one it ever adds must check `event.source`, since an app can post to the
  page's window.
- **Sandbox links.** The agent asks for a link to a server it
  runs in the sandbox with Consola's `consola_sandbox_link` tool, and its row
  is drawn as `conversation-ui`'s card ("Sandbox links" in its `AGENTS.md`),
  from what this page hands the timeline (`sandboxLinks`,
  `ui/useSandboxLinks.ts`), never from the row:
  - **The links** are the API's (`GET /api/cloud-sessions/{sessionId}/links`,
    `sandboxLinksService.loadLinks`, each read strictly): each link's origin on
    the session gateway (`SANDBOX_LINKS_URL`), who may open it, when it ends,
    whether it ended, and whether this person may change who opens it. They
    are read every `LINKS_POLL_MS` (5 s) while the session runs, once more as
    it ends, then no more (`nextLinksRead`), never while the tab is hidden
    (`usePoll`), and only for a session with no run (`readsLinks`): an agent
    run keeps none, so its rows stay plain, and no page reads any today. A read that fails keeps
    what the cards show, and the object handed in changes only when the
    links do.
  - **Open** is a plain link, in a new tab, to this page's own
    `#/links/<session id>/<port>` (`hashOfLink`), never to an address with a
    grant. That page (`ui/SandboxLinkPage.tsx`, before the dashboard in
    `App.tsx`, whoever is signed in) asks the API for the link's address as
    the person, in the workspace they have open
    (`POST /api/cloud-sessions/{sessionId}/links/{port}/address`,
    `sandboxLinksService.linkAddress`), and goes there in its place
    (`goToLink`, `location.replace`) once `linkAddressOf` takes it: an
    absolute http(s) address with no credentials, on a host that is not this
    page's. It shows nothing of the link before the API answers. Signed out,
    it signs in back to itself, every way the API offers; a link the person
    may not open, or that ended, is `LINK_NOT_OPEN_WORDS`, a deployment with
    none `LINKS_NOT_SET_UP_WORDS`, and another tab's switch is said
    (`linkPageView`). The session gateway sends a visitor with no cookie of
    its own to the same page, so a teammate given a shared link's address
    opens it the same way.
  - **Who may open it** is the session's person's choice on the card alone
    (`PUT /api/cloud-sessions/{sessionId}/links/{port}/scope`,
    `sandboxLinksService.setScope`): a change settles once the links were read
    again, so the card shows it, and a refusal becomes the card's words
    (`scopeRefusalWords`). No agent reaches it: the tool takes a port alone.
- **What the chat says of its connection** (`ChatConnection`): nothing while
  it connects or is up (the timeline says "Loading the conversation…" or
  "Reconnecting…" itself); the client's words and "Trying again…" while it
  backs off; its words and Try again (`retryNow`) once it is blocked (a pass
  or an address refused). Each failure is logged once, in the client's
  words, which name the host as `This session` (`CHAT_HOST_LABEL`) and never
  hold a pass or an address. A thread the host refuses shows the host's words
  in the timeline (`ConversationState.error`), and above it
  `THREAD_REFUSED_WORDS` with Try again (`followAgain`, which subscribes
  again). Once the session has ended there is no connection to speak of
  (`none`), and Try again on it does nothing.
- **The composer** sends the person's messages and answers, and takes
  attachments (`allowAttachments`: the session host stores uploads),
  picked, pasted or dropped anywhere on the chat (`.session-conversation` is
  `conversation-ui`'s `ConversationDropArea`, so a file dropped there never
  opens in the tab), each image a thumbnail from a `blob:` URL of the
  person's own file that opens `conversation-ui`'s lightbox, which the page's
  `img-src` allows beside `data:`; the lightbox draws on its own layer at the
  page's root, above the run page's sticky header, with no setting of this
  page's (`--cui-overlay-layer` left to its default); its draft (the
  text, and a message the host has not confirmed, with its ids) is held per
  session in the page's memory (`ui/composerDrafts.ts`), so leaving the page
  and coming back finds it, and a resend keeps its ids. Images in the conversation load from no origin
  (`CONVERSATION_IMAGE_ORIGINS`), and the page's content security policy
  (`img-src`, `contentSecurity.ts`) holds the same behind the view's own
  policy, with the app's own sources (avatars) beside it.
- **Side chats**: `/side` or `/btw` and a question in the composer
  start a side chat of the session's thread (`SessionChat.startSideChat`,
  `conversation-client`'s `startSideChat`, one at a time, in the thread's
  access mode and on the next message's model), and open the side chats'
  panel beside the chat (`SideChatsPanel` in `SessionChat.tsx`, a column of at
  most two fifths of the row): `@consola/conversation-ui`'s `SideChatView`, a
  tab per side chat (the host's list, `SessionChatView.sideChats`, followed
  over the chat's own connection) and the chosen one's timeline and composer,
  that thread followed over the same connection (`SessionChat.sideChat`).
  Hide puts the panel away, and "Side chats (n)" at the chat's top right
  shows it again while the session has some. A side chat's composer offers no
  `/side` (they do not nest). The host says whether it offers side chats in
  its config (`sideChatsOffered`: an agent run's does not, and the composer
  says why); once the session has ended there are none to start or read, as
  an ended session's record keeps its own thread alone. An MCP app in a side
  chat draws as its tool's row.
- **The model picker** is `@consola/conversation-ui`'s `ModelPicker`, in the
  composer's bottom row (`controls`, `ModelControls` in `SessionChat.tsx`),
  while a session with no run runs (an agent run says its model instead, see
  "Agent runs", so no page shows the picker today): a chip naming the model the next message runs on,
  which opens the panel of its models, and their thinking levels, with
  the thread's access mode beside it (`conversation-ui`'s `AGENTS.md`, "The model picker").
  - **One provider.** A session keeps its harness, so the service hands the
    page the thread's own provider instance as its host lists it
    (`SessionChatView.provider`: `providerOf`, over the config the host
    streams, `subscribeServerConfig`), never another's; with none listed, or
    one with no models, there is no picker.
  - **What goes out.** The chip shows the thread's selection
    (`SessionChatView.threadModel`, its options with it) until the person
    picks; the pick goes with the next message as `modelSelection`, checked
    by the service first (`SessionChat.modelSelection`, `selectionToSend`):
    only on the thread's own instance, only a model its provider lists, and
    only the options that model offers with a value it takes, so a thinking
    level goes only with a model that has one. With no pick, nothing is sent
    and the thread keeps its model and options.
  - **The access mode** (`SessionChatView.runtimeMode`) is said beside
    the picker's chip, in t3's words (Supervised, Full access…), never offered:
    the session host takes no change of a running thread's mode (only the
    desktop's machine host does, from its permissions switcher), since a
    cloud session's mode is to be set by its factory, not in its chat, and an
    agent run's is part of its design (`packages/host/AGENTS.md`, "The host
    never moves a thread's access mode").
  - **Favourites** are this browser's, a convenience only
    (`services/modelFavourites.ts`, read defensively with
    `domain/modelFavourites.ts`; `ui/useModelFavourites.ts` reads them once
    as the chat mounts and writes each change): storage that is missing or
    refuses reads as none starred.
  - **The keyboard.** While the panel is open, ⌘1–9 (Ctrl on other
    platforms, `shortcutModifier` says which it shows) pick a model there
    and go no further; closed, the page's keys are its own. The page has no
    chord of its own on them.
- **What the chat before kept in the browser goes.** t3's chat
  (`@consola/agent-ui`) left its IndexedDB databases (its connection catalog,
  `t3code:connection-runtime`, with expired passes and cached snapshots, among
  them) and its `t3code:*` and `consola-agent-ui:*` keys; a run's page that
  holds a session sweeps them once per page load (`sweepOldChatLeftovers`, from
  `useCloudSession`). A store that refuses is skipped, with a warning.
- **A session that ends while its page is open** keeps its chat
  (`chatOnRead`): the chat stays mounted in the same place
  (`SessionConversation` keeps it at one position in its tree across the end),
  and the read that finds the session stopped or failed (or a stop's answer,
  `showStopped`) tells it so (`SessionChat`'s `ended`, the chat's `ended`,
  the conversation's `conversation.ended`). The client lets the host go: no
  pass is asked for again, nothing reconnects, and the composer gives way to
  its ended line. It reads the session's record (`getCloudSessionRecord`)
  every 5 s while the API answers `none` or `copying`, for the client's grace
  of 5 minutes, and switches to it once it is sealed and holds what was seen
  live, so the conversation on screen does not change; a record cut off short
  of what the page saw leaves the live view in place, and says so. A record
  holds the thread to its end, which the host stores as it stops, after the
  page let it go: its provider session stopped, which the timeline
  does not draw, and, for a session stopped mid-turn, the turn's end (the run
  `cancelled`, a request left open cancelled). Those rows change in place at
  the switch, keyed by their item as before, so none moves or remounts: the
  page shows how the turn ended, which it could not see live.
- **An ended session the page opens** is read from its record alone
  (`openStoredSessionChat`, from the session's `endedAt`, or from now when the
  API gives none), with no host, no pass and no connection: the same
  timeline, with no composer. The client's grace counts from the end on the
  page's clock, so a session that ended long ago is read once.
- **A session that never ran has no conversation** (`hadConversation`): one
  whose host never came up ended with no `hostUrl`, which the runner reports
  only as the session starts running and the API never clears. Its start
  failed (no runner took an agent run, a repository or harness not offered,
  connections that did not resolve, a start Consola could not compose, a
  sandbox or clone that never came up), or it was stopped while it started.
  Its page shows the failure's words alone, as before the record: no chat is
  loaded, and no record is read.
- **Where the record stands is said in words** (`recordNoticeOf`, from the
  conversation's `record` and where what shows came from, in a line above the
  timeline, `.session-record`): its first read (`RECORD_READING_WORDS`, which
  stands only while a conversation already shows: with none yet, the timeline
  loads in its place, its shape of messages after a moment), a
  record not saved yet (`RECORD_SAVING_WORDS`), a read that got no answer and
  is tried again; once the reads stop, a session with no record says it has
  none (`RECORD_NOT_KEPT_WORDS`), one half copied that it was not saved in
  full, and a read with no answer its words, each with Try again
  (`readRecordNow`); a sealed record Consola or the page cannot read says so
  with the field its reason names; a record cut off says the conversation may
  end early and why (`cutOffWords`), and app views it left out are counted
  (`appsNotKeptWords`). A page that saw the session live says it shows what
  it saw. A whole record says nothing.
- **A read that fails keeps the page only for a while** (`keepsShownOn`):
  while the API is out (`unavailable`) a session stays as last read, saying
  when. Signed out, with another workspace open, or with the session gone, the
  pane says so instead, and its chat unmounts, live or read from the record:
  nobody goes on using a session the page can no longer vouch for. The rest of
  the run's page, which only reads, stays through all of these; the chat is
  with an agent that has a shell.
- **States** are the API's (`messageForRefusal`), with a session not found
  (none, or another person's: the API says the same of both) and, for a pass,
  `no_runner`.

### Agent runs

An agent run is a cloud session an automation of a factory's agent team
started on a pull request, or a request from Slack started (`origin` set, by
its `kind`: see "Runs"), which nobody types into: its first agent (the
orchestrator) dispatches others and posts its answer (on the pull request, or
in the Slack thread). Every member opens and may stop one. A session a person
started from a factory's New session page is an agent run too (`kind:
'web'`), but theirs alone: only they open it, its run is private, and they
write in it as it runs, its answer in its conversation.

- **It is in Runs.** The API lists each agent run as a run, a request whose
  `conversation` is its session (`apps/cloud-api/AGENTS.md`, "Agent runs"), so
  it shows in the Runs list with every other run, and its run's page holds
  the session (see "Runs").
- **What its runner reported** (`agentRun`): each dispatched agent and its
  last report, which the info panel's Agents section says ("Runs"), live with
  the page's reads of the session. The orchestrator's result is its last
  message, in the chat; the pane draws no report of its own, since a session
  that starts or never ran has nothing to report yet, and once it runs the chat
  says it all. The session is read every 5 s while it runs
  (`sessionPollIntervalMs`), since only a read brings the report.
- **Its first message is its request, not Consola's prompt.** The host sends
  the orchestrator Consola's prompt before anything else (its role, the
  factory, how it runs, then the request), and the thread records it as a
  user message. The chat introduces it by what started the run
  (`requestFramingOf`, from `origin` by its `kind`, never from the prompt's
  words): over it, how it came ("Mentioned in Slack", "Direct message in
  Slack", "Reply in a Slack thread") or the automation ("The
  review-pull-requests automation, on a pull request"); as its text, the
  message's first line or the pull request, as text; and the prompt itself
  folded under "What the orchestrator was told" (`PROMPT_FOLD_WORDS`). It is
  told by being the thread's first message (`conversation-ui`'s
  `hostMessages`, whose `first` the timeline sets), and every other message
  the host sent (an agent's report, a person's follow-up passed on) says
  "Sent by Consola", never the person's.
- The service reads `origin` strictly (the page links what it names) and the
  report leniently: one it cannot read is none, and the session still shows.
- **Its model is its file's, said and not offered.** Its agents run on the
  models their agent files set (`model:` in `agents/<name>/agent.md`, the
  harness's default where a file sets none), part of the factory version
  people saved and approved. So its composer's bottom row has no picker:
  `SessionConversation` hands the chat the agent that takes the first turn
  (`origin.agent`), and the chat puts `conversation-ui`'s `ModelLabel` there
  instead, the thread's model and where it is set ("Opus 5.5 · set in
  agents/orchestrator/agent.md", `agentModelNote`, with `AGENT_MODEL_WORDS`
  for the pointer and a screen reader), and sends no `modelSelection`. The
  host runs an agent on its harness's default when the harness offers no
  model the file names, so the info panel says the model its turns reported,
  beside what the file asked for ("How a run ran").
- **No closed-source agent SDK reaches the bundle.** `vite.config.ts` runs
  `browserBundleGuard` (`tools/closed-source-sdks.mjs`, the rule every browser
  build of Consola's runs) first among its plugins, and in `worker.plugins`:
  the build fails, naming the importing file, on an import of
  `@anthropic-ai/claude-agent-sdk` or `@cursor/sdk` (subpaths and platform
  packages included), of a harness's Node side (anything but a harness's
  `client` and `settings`, and harness-core's contract side), or of the
  orchestration or the host, and on a module it loads from one however it was
  named. `tools/closed-source-sdks.test.mjs` builds fixtures through this
  config and fails when the guard is missing or not first, which is what
  holds it. Behind it, the build fails on an SDK in what it writes, and CI's
  `package` job runs `check:browser-bundle` on `dist/`: both find an SDK by
  its name or by a string of its code (`SDK_FINGERPRINTS`), so a chunk, a
  renamed copy or a file in `public/` fails them whatever the config, though
  not a sliver of an SDK tree-shaken down to code with no such string.
- **The bundle's notices ship with the build** (`build/thirdPartyNotices.ts`,
  a plugin of `vite.config.ts`, ported from agent-ui's): `dist/THIRD-PARTY-NOTICES`
  has an entry for every package the bundle's modules come from, npm's (React,
  Radix, CodeMirror, Effect, the chat's Markdown, the fonts…) and the
  workspace's forks under t3's notice (`@consola/conversation`,
  `@consola/conversation-client`, `@consola/harness-core`) alike: its name
  and version, its licence, and its text (its own `LICENSE`, `COPYING` or
  `NOTICE` files, or, for a package that ships none, the SPDX MIT or ISC text
  with the copyright its readme, its `author` or `KNOWN_COPYRIGHTS` names).
  Consola's own AGPL packages have none: they are the app's own code, whose
  source the page links to. The build fails on a package whose licence is not
  known or that has no text to carry, a workspace package with no `LICENSE`
  included.

The section needs the API running with a runner on its shared pool
(`pnpm dev:cloud:all`, and `apps/cloud-api/AGENTS.md`, "The runner pool").

## Signing in

A signed-out person sees the sign-in screen (`ui/SignInScreen.tsx`, with
`ui/SignIn.css`), which signs up too: each way makes the account the first
time (`apps/cloud-api/AGENTS.md`, "Signing in"). It sits in the narrow column
with no card around it: Consola's C, a title and a line, then the ways
(`SignInMethods`), then the switch between "Sign in" and "Create an account",
which changes only the words and adds "Your name" to the email form, for the
account a code makes.

- **The API says which ways there are** (`GET /api/sign-in/methods`,
  `loadSignInMethods`), read once per page load and shared
  (`useSignInMethods`), in the page's order (`offeredMethods`): a button per
  provider ("Continue with Google", "Continue with GitHub", each with its mark
  from `serviceMarks.tsx`), then "or" and an address with "Email me a code".
  When the API cannot say, Google alone, which every deployment has.
- **"Last used"** marks the way this browser last signed in: the API's cookie
  (`lastSignInMethod`, read once as the screen mounts), when it is one of the
  ways offered (`lastUsedOf`). Its button is ringed in the accent with a tag on
  its edge; on this page the accent marks only what was chosen, so the email
  form's own button is filled with the text's colour. A browser that last used
  a code starts in the address field. Signing out leaves the mark.
- **A provider's button** sends the person there and back to `returnTo`
  (`signInWith`), and says "Opening Google…" meanwhile; a failure returns as
  `?error=`, said by `messageForSignInError`, which cannot tell which provider
  it was and so names none. During early access, a domain the API does not let
  in yet comes back as `early_access_only`, and an emailed code to one is
  refused before it is sent, said under the address field.
- **An emailed code** is two steps. The address (and, signing up, the name) is
  checked as the API would take it (`emailProblem`, `nameProblem`), the code
  asked for (`sendSignInCode`), and the screen's title becomes "Check your
  email" (`onCodeStep`). Then six boxes (`CodeField`: one real input, unseen,
  over boxes drawn in the monospace, so typing, pasting "482 915" and the
  keyboard's `one-time-code` suggestion all work), which sign in once all six
  are there (`signInWithCode`, with the name for a new account). Refused, the
  boxes turn red and shake once, the typed code is selected so the next
  digits replace it, and the sentence says why (`messageForCodeRefusal`:
  wrong, expired, too many tries). Taken, "You’re in" shows, and the page
  reloads as the person (`enterAfterSignIn`). "Send a new code" waits
  `RESEND_WAIT_SECONDS` (30 s, which keeps under the API's three a minute);
  "Use another email" goes back. The API answers a send alike whether the
  address has an account or the email went, so the page never says either.
- **An invite's card holds the ways too** (`SignInMethods` alone, in its
  card), and the one-time link from Slack shows the whole screen with its own
  title (below).

## Workspaces

The API is `cloud-api` (its `AGENTS.md`, "Workspaces"), and it is the
authority on every rule. The web app imports none of its code, so
`workspace.ts` keeps its own copy of the name and slug rules: to check a
request before sending it and to suggest a slug. Whatever the server
answers is what the page shows, so a copy that drifts costs a round trip,
never a wrong workspace. Keep both in step: the contract's types catch a
region or a problem out of step, but not a rule such as a length.

- Only a 401 means signed out. A failed fetch, a status or error code a call
  does not expect, or a body that is not JSON is `unavailable`, so a service
  that is down never looks like a signed-out person.
- After a create or a switch the page loads `/api/me` and `/api/workspaces`
  again (`App.tsx`'s `load`); no reload. Only the latest load's answer is
  shown.
- A person with no workspace open sees the create form under their profile.
  One with a workspace reaches the switch, and the form, from the menu at
  the rail's foot.
- No region is asked for. Every new workspace takes the deployment's region
  (the API's `REGION`), which can never change, so the form has a name and a
  slug alone, and `POST /api/workspaces` sends no region. A workspace's
  region still shows where it is named (the Overview, Settings → General,
  the workspace menus). The slug follows the name until the person types their
  own.

## The dashboard

A person with a workspace open sees its dashboard, which has the whole window
(`.shell`), in four parts. The chrome is one surface, the desktop sidebar's,
and the page sits on a sheet beside it:

- **The rail** (`Rail`) runs down the window's left edge: Consola's C at its
  top, then the rail's sections, each an icon whose name shows beside it on
  hover or focus, the open one filled and marked by a bar at the rail's edge:
  Agents under the C, and Customize at the rail's foot. Under Customize the
  workspace's tile stands over the person's picture, as Amp's does, and both
  are one button for one menu (below). Its column (`--rail-column`, 52px and the sheet's gap) is the
  rail as the eye reads it, from the window's edge to the sheet or to the
  panel's divider, so everything in it centres there.
- **The panel** (`SectionPanel`) beside the rail lists the open rail
  section's pages, laid out as the desktop's sidebar: for Agents, Overview,
  Runs and Factories, then the Starred group, then the Factory group, the
  picker and the current factory's rows (see "Factories"); for
  Customize, Plugins, Skills (see "Plugins") and MCPs (see "MCP
  connections"); under a head
  row that holds the toggle's place and the section's name. A hairline parts
  it from the rail while it shows, fading at its ends (`.panel::before`, in
  `--line`); hidden, the sheet's own edge does. The C, the toggle, the
  section's name and the breadcrumb bar share the head row (`--head-height`,
  40px), on the chrome, as Entire keeps its "Browse" and its breadcrumbs on
  one line; under it the rail's sections and the
  panel's rows keep one rhythm (`--shell-rows-top`, `--shell-row-height`,
  `--shell-row-gap`: 2px under the head row, 30px tall, 2px apart), so a rail
  section sits level with the panel's row at its index, Agents with Overview.
- **The toggle** (`PanelToggle`) is one button in one place, at the top just
  right of the rail, as Amp keeps its sidebar's toggle: it heads the panel
  while the panel shows, and the breadcrumb bar makes room for it while the
  panel hides. It never moves or remounts, so focus, its tip and ⌘\ always
  find it.
- **The breadcrumb bar** (`Crumbs`, below) is outside the page, on the
  chrome in the head row, over every page: it starts just past the panel
  while the panel shows and just past the toggle while it hides
  (`--crumbs-start`, 44px then), moving with the panel on the one motion.
- **The page** sits on a sheet of its own (`.content`), under the head row and
  the same gap from the window's right and bottom, its corners rounded and
  its edge a hairline (`--sheet-edge`, the hairline as one solid colour).
  While the panel hides, the sheet reaches the rail, under the toggle. The page
  scrolls on its own (`.content-scroll`), so a page's own header sticks to its
  top while the chrome stays put; a page as tall as what scrolls takes
  `--page-height` (a run with its chat, a factory's definition), the sheet's
  height inside its edge, never the window's height.

Sign-in, the create form and the notices stay in the narrow column (`.page`,
`.main`), under a topbar of their own, whose workspace menu is
`WorkspaceSwitcher`.

- **The rail's sections are one list.** `ui/railSections.tsx` holds
  `RAIL_SECTIONS` (`{ id, label, icon, factories?, foot? }`), their ids in
  `domain/shell.ts`'s `RAIL_SECTION_IDS`. Each page of the dashboard names
  the rail section that lists it (`Section.rail`), and one section shows the
  Factory group under its pages (`factories`). A `foot` section's button (Customize) sits at the
  rail's foot, directly above the workspace and account menu: the rail's one
  navigation runs its height and holds two lists, the top one and the foot
  one (`.rail-list-foot`, pushed down by its own margin). Agents keeps the
  rhythm with its panel's rows; Customize, at the foot, does not. The address never names a rail section: the page
  open says which is open (`railSectionOf`), so every link made before the
  rail still lands. A new rail section is one id, one entry and its pages.
- **The panel shows unless the person hid it.** The toggle (`aria-expanded`,
  `aria-controls` on the panel, and a tip that says what it does) or ⌘\ and
  Ctrl+\ (`isPanelShortcut`, heard on the window, `onPanelShortcut`, which
  clashes with nothing: the definition's editor binds ⌘\ only with Shift or
  Alt, its Markdown ⌘B, and the composer ⌘1 to ⌘9) hide and show it, and this
  browser remembers which (`panelStore`). Hidden, the sheet slides over to the
  rail and the panel stays on the page, `inert`, so the keyboard never lands
  in it; hiding it with the keyboard inside hands the keyboard to the toggle.
- **Hiding and showing it is one motion** (`--shell-duration`, 240ms, and
  `--shell-ease`, the quartic ease-out, which every part uses): the panel's
  track moves the sheet's edge and the breadcrumb bar, the panel's rows slide
  12px and fade, the bar makes room for the toggle, and the toggle's pane
  fills or drains. Only the
  track is layout; the page under it is memoised (`SheetPage`), so a heavy
  page (the definition's editor, a chat) is not rendered again. Under
  `prefers-reduced-motion` the duration is none and it lands at once.
- **A narrow window** (760px and under, `viewport.ts`) keeps the rail and
  gives the page the rest. The breadcrumb bar always makes room for the
  toggle, and the panel starts hidden and opens over the page, under the toggle, which stays to close it,
  with a shade over the page; a page chosen in it, a factory picked, Escape or
  the shade closes it (the picker opens above it, and its Escape closes only
  the picker). The bar keeps the workspace's icon without its name, and a
  run's request steps out of it. None of it touches what is kept for a wide
  window.
- **The workspace and account menu** (`WorkspaceAccountMenu`) opens beside
  the rail's foot, as Notion's workspace menu holds its accounts: who the
  workspace is (its icon, name, region and the person's role); Settings…
  and Members… (Settings' General and Members pages, which every member
  has: whether Invite shows there is the server's `canInvite`); then, under
  the person's email, their workspaces to switch to (✓ on the open one, each
  with its region), their invites (tagged Invited, each with Join and
  Decline) and Create workspace…; then the running source with its commit
  (AGPL §13) and Sign out. Settings takes the keyboard as it opens, so the
  menu does not hand it back to its button. What fails (a switch, an invite's
  answer, a sign-out) says so beside the rail's foot until the person closes
  it or opens the menu again, and the button waits while a switch or a
  sign-out is on its way. There is no "Sign in with another account": with
  one session per browser it would only sign out.

- **One breadcrumb bar on every page** (`Crumbs`, its crumbs from
  `crumbsOf`), on the chrome in the head row, outside the page's sheet, level
  with the panel's name and the toggle: the workspace (its icon and
  name, to the dashboard's first page, Overview), the factory the page belongs
  to (its tile and name, to its definition, with the picker's chevron beside
  it), the page, and the item on it: `Consola / Overview`, `Consola / Runs`,
  `Consola / Software Factory / Runs` for Runs narrowed to one factory,
  `Consola / Software Factory / Runs / <run>` for a run, which
  always sits under its own factory however it was opened, `Consola / Software
  Factory / Factory definition`, `Consola / Factories`, `Consola / MCPs`. It is
  a `nav` labelled Breadcrumb holding an ordered list, the slashes drawn and
  never read, and the last crumb is the page on screen (`aria-current`). Each
  crumb is a pill that fills when pointed at; the workspace, the factory and
  Runs hold their width, and the page on screen keeps a few letters. What is
  still being read keeps a crumb's room, a quiet bar, and fades in where it
  was once known; the bar learns a run from its record and from every list
  that showed it (`runCrumbs.ts`, in the page's memory), so a run opened from
  the list is named at once. The pages' own crumbs are gone: a run's header and the
  definition's bar keep their status and controls, each page keeps one `h1`,
  visually hidden where the bar states the title.
- **One list of sections.** `ui/sections.tsx` holds `SECTIONS`, in the
  panel's order. A section is `{ id, label, icon, rail, View }` (the icon from
  the desktop's set, `lucide-react`), with `layout: 'wide'` for a page that
  takes the whole sheet and lays itself out (Runs, and a factory's New session
  and definition, `factoryLayout`), where any other
  sits in the 880px reading column; its `View`
  gets `SectionProps`: the person (`Me`), the workspace open (never null)
  and `onWorkspaceChanged`, which a page calls once it has changed the
  workspace, so the page loads again and the rail, its menu and the panel
  catch up.
  A new
  page is one entry there and files of its own; nothing else in the shell
  changes. The first entry, Overview, is what an address naming no section
  opens.
- **The address picks the page.** A section is `#/<id>` (`hashOfSection`),
  the Factories page among them (`#/factories`), and a factory's page
  `#/factories/<id>/<page>`, so a reload, a shared link
  and the browser's back and forward land where they point. The rail and the
  panel are plain links, and `Dashboard` follows the hash (`onHashChange`). An id never
  changes once a link may hold it: the API's GitHub callback sends a person back to
  `#/settings/connections`. The address of a section that is gone leads
  elsewhere in place (`replaceHash`), as Sessions' do to Runs. Whatever follows an id in the hash (`/…` or
  `?…`) is the section's own, and an id this build does not list opens the
  first section (`chooseSection`).
- **The query string is not the dashboard's.** `address.ts` reads and writes
  the hash only. A page sent back with a result before the hash (sign-in's
  `?error=`, GitHub's `?github=` and `&choice=`, Slack's `?slack=`) reads and clears it in its own service, with
  `history.replaceState` of `pathname + search + hash`, which keeps the
  section.
- **Every member sees every section.** What a person may do on a page is the
  page's to show or hide, and the server says: an answer carries whether the
  person may manage what it lists (`canManage`), and a page shows its controls
  by that, never by reading the role itself.
- **A section starts again for another workspace.** `Dashboard` keys the open
  section by workspace and section, so a switch never shows what a page
  loaded for the last workspace.
- **A workspace wears an icon** (`WorkspaceIcon`): one of the desktop's
  symbols or emoji (`MyWorkspace.icon`), or, with none, its initial on a
  tile, drawn as the desktop draws it. It is changed in Settings → General,
  and shown at the rail's foot, in its menu and on the Overview.
- **The Overview** sets the workspace's icon and name over a monospace row of
  its facts, its slug copying itself (`CopySlug`, through `copyText`, saying
  so when the browser refuses); then its runs (`OverviewRuns`, its rules in
  `domain/overview.ts`), from one read of `GET /api/runs` with no filter
  through `runsService`, read again as the Runs list is
  (`overviewPollDelay`: every 5 s while a run it lists or counts can change,
  every 30 s once none can, never while the tab is hidden). Nothing follows
  them: the region is a fact in the row under the name, and the person and
  their role are in the rail's menu.
  - **The tiles** (`OVERVIEW_TILES`) are one strip, parted by hairlines:
    Running, Needs you, Completed and Failed, each the API's count for its
    phase, the glyph its runs wear in the list, and a link to the Runs list
    narrowed to it (`hashOfPhase`). The counts cover every top-level run the
    person sees, by the phase it is in now, since the workspace began, so the
    live phases say "now" and the ended ones "all time", never "today";
    stopped runs are left to the list. Only a live phase with runs in it
    wears its colour (`tileIsLit`: the accent for Running, yellow for Needs
    you), and a count a read moves rolls in from the side it came from
    (`countMove`).
  - **Recent runs** are the newest `RECENT_RUNS` (6), drawn with the Runs
    list's own `RunRow`, who started each looked up as the list does, under
    All runs (`#/runs`). A row opens its run. A run a read brought slides in,
    and one seen ending draws its check.
  - **States.** Before the first answer the tiles hold their numbers' place
    and the rows stand as still bones in theirs. A refusal is
    `messageForRefusal`'s, with Try again while the API is out; a refresh that
    fails keeps what was read and says when. A workspace with no runs yet
    shows one dashed place for them, with the glyph of a run still to start
    (it turns one dash as its link is pointed at), and where the first comes
    from (`firstRunOf`): the one factory the person sees, straight to its New
    session, or the factories (`#/factories`), to pick one or make the first.
- **The panel is the desktop's sidebar** (`Sidebar/styles.css`), measure for
  measure, in `.sidebar`'s own variables: every row (`.nav-row`) 30px tall
  with 14px medium text, as the desktop's Automations row, so Overview, Runs
  and Factories and the current factory's rows are one size; 4px by 8px
  inside, group headings 11px medium in the secondary colour with 20px icon buttons
  (`.sidebar-group-*`), 14px icons in the secondary colour, 3px corners
  (Settings' 6px, as the desktop's settings button), the hover fill at 10%
  and the open row's at 15%, and focus drawn 1px inside the row. The Factory
  group's picker trigger is the one control drawn as a field (32px, the
  page's surface, a hairline, its 18px tile, its name and the chevrons), with
  the current factory's rows under it as the panel's other rows. Nothing
  slides between rows: the open row is told by its fill alone.
- **Styles are the desktop app's.** `styles.css` declares its tokens for
  both schemes, each under `data-theme` (`:root, [data-theme="light"]` and
  `[data-theme="dark"]`; see "Appearance"), never a media query, with the
  desktop themes' own values (`--bg`
  #050505, `--bg-sidebar` #111111, `--bg-pop` #1e1e1e for menus, `--hover`
  and `--active` at 10% and 15%, `--text` at 90/60/40%, `--line`, `--cyan`,
  and the status colours `--success`, `--warning` and `--danger`, yellow
  only for what waits on a person),
  and points Radix's surfaces and fonts at them, so its menus and Settings
  match. Its scrollbars are the desktop's too (`global.css`): 8px, a square
  thumb (`--scrollbar-thumb`) on no track, through `::-webkit-scrollbar`
  alone, since the standard `scrollbar-width` or `scrollbar-color` would make
  Chrome ignore those rules (Firefox gets them, as it has no
  `::-webkit-scrollbar`). Its type is the desktop's scale (`styles/themes/tokens.css`), by
  the same names (`--font-size-xs` to `--font-size-xl`, the weights and
  line heights), and every stylesheet sizes text by them, never in pixels:
  14px (`md`) for what a page says and for every field, button and menu
  (Radix's root and menus included), 12px (`sm`) for what supports it, 16px
  or 18px for a page's title, and 11px (`xs`) only for the sidebar's
  uppercase group labels and the smallest metadata (a monospace fact row, a
  chip, the footer). Nothing is smaller. The sidebar's rows, and Settings'
  list of pages, run at the desktop sidebar's 13px (`--sidebar-font-size`).
  The one size outside the scale is the Overview's, 24px: its runs' counts. Its shapes too: 3px rows, 6px controls, 12px groups drawn as
  Connections draws them (`.group`, `.group-label`, `.group-box`). A
  rail or sidebar icon is never coloured, the open one's included: it is marked by
  `--active` alone. A factory's tile is the one colour in the sidebar, as
  its initial's square (`.factory-tile`). Type is Geist for the interface
  and JetBrains Mono (the desktop's) for what a person would type, both
  bundled (`@fontsource-variable/*`), so every system shows the same type.
  The shell's classes (`.shell`, `.rail-*`, `.panel-toggle`,
  `.panel`, `.panel-head`, `.sidebar`, `.nav-row`, `.sidebar-group`,
  `.factory-trigger`, `.factory-picker`, `.content`, `.crumbs`, and
  the narrow page's `.switcher-trigger` and `.workspace-menu`) sit beside the
  shared ones (`.card`, `.heading`, `.muted`, `.error`, `.button`, `.avatar`,
  `.workspace-icon`). A page's own styles go in a stylesheet beside it
  (`ui/OverviewPage.css`, `ui/FactoriesPage.css`, `ui/FactoryView.css`, `ui/FactorySession.css`, `ui/FactoryDefinition.css`,
  `ui/NewFactoryDialog.css`,
  `ui/SourceChoice.css`, `ui/FactorySlack.css`, `ui/SlackLinkPage.css`, `ui/InvitePage.css`,
  `ui/ActAs.css`, `ui/McpConnections.css`, `ui/Plugins.css`, `ui/CodeReader.css`,
  `ui/MarkdownViewToggle.css`,
  `ui/AppearancePage.css`, `ui/GeneralPage.css`,
  `ui/ConnectionsPage.css`, `ui/ModelKeysPage.css`,
  `ui/TeamsPage.css`, `ui/MembersPage.css`, `ui/RunsList.css`, `ui/RunFileView.css`,
  `ui/ApprovalCard.css`, `ui/RequestAutomations.css`, `ui/SessionConversation.css`,
  `ui/SignIn.css`),
  imported by the page.
- **Motion plays once, or answers the person.** An Overview count rolls up or
  down as a read moves it and a run that arrives slides into its Recent runs, the panel slides shut or open
  as the toggle is pressed (the sheet and the breadcrumb bar gliding with
  it, and the toggle's pane filling or draining in step),
  a rail section's bar stands up as it opens, another factory's tile and name
  come into the picker's trigger as it is picked, a crumb still being read
  (a run's title) fades in where the bar kept its room, a new icon pops into
  its tile, a theme chosen in Settings › Appearance spreads across the window
  from the press (its window settling and its check popping in), the slug's icon
  turns to a check when copied, and the sign-in screen's C blinks its cursor
  three times as the screen opens (the rail's C blinks it when pointed at). On
  the sign-in screen, "Last used" pops
  onto its button, an emailed code's next box holds the same blinking cursor
  (a text field's caret, the one thing that blinks for as long as it waits),
  a refused code shakes its boxes once, and a code taken turns them green
  from left to right. A run's status moves only as the run does (its pie fills to
  where it is now, its check draws itself as it ends, a run that arrives
  washes in), and nothing loops: a run at work is a pie, not a spinner.
  None of it plays under `prefers-reduced-motion`.

## Settings

Settings looks and works as the desktop app's (its `Dialogs/SettingsModal.tsx`
and its styles): a dialog over the dashboard, with a list of its pages on the
left under groups that name whose they are, the person's own above the
workspace's ("Account · Dana Ortiz", then "Workspace · Acme", as the desktop's
App group sits above its Workspace group), each page with
an icon from the same set (`lucide-react`), and the page beside it: a title,
then options, each a label and a description over its control
(`ui/SettingsDialog.tsx` and `SettingsDialog.css`, whose `.settings-section`,
`.settings-option`, `.settings-button` and `.settings-chip` every page uses).
Its layout and spacing are the desktop's, its type a step larger, on the
scale above (a page's title 16px, its labels and buttons 14px, its
descriptions 12px); colours are this app's Radix tokens.

- **It is no section.** The rail's menu opens it, Settings… on General
  (`#/settings/general`) and Members… on Members (`#/settings/members`),
  through `openSettingsPage`, as does an address (`#/settings` alone opens
  the first page), and `Dashboard` shows
  it over the section that was open, or the first section when the address
  opened Settings directly (the API's GitHub callback). Escape and its
  close button go back to that section. It is
  a native modal `<dialog>`, so the dashboard behind it is inert, and the
  keyboard starts on the open page's entry in the list.
- **The address picks the page.** A page is `#/settings/<id>`
  (`hashOfSettingsPage`, `settingsPageIdOfHash` in `domain/settings.ts`), and
  `#/settings` alone, or an id this build does not list, opens the first
  (`chooseSection`). `services/settingsAddress.ts` reads the hash only, as
  `address.ts` does. A page's id never changes once a link may hold it.
- **Its pages are one list,** `SETTINGS_PAGES` (`ui/settingsPages.tsx`):
  `{ id, label, icon, group, View }`, each shown with `SectionProps`, in the
  order the list shows them, so the first, Appearance, is what `#/settings`
  alone opens (the rail's menu names its page). A new settings page (the
  workspace's details, its members, billing) is one entry there, in its group
  (`SETTINGS_GROUPS`: `account`, the person's own, kept on their account and
  the same in every workspace, then `workspace`), and files of its own.
- **A Radix overlay inside a page renders into the dialog (`container`), or
  it is inert.** Radix puts a DropdownMenu's, Popover's, Select's or
  Tooltip's content at the end of the page's body, which the modal dialog
  makes inert: it shows, and takes no click. `useSettingsMenuHost()`
  (`SettingsDialog.tsx`) gives a page the dialog to hand as the content's
  `container`, from a `ref` on any element of the page (`TeamCard` uses it).
- On a narrow screen it fills the window and its list becomes a row above
  the page.

### Appearance

Settings' Account group holds one page, Appearance (`ui/AppearancePage.tsx`,
with its own `AppearancePage.css`, at `#/settings/appearance`): the person's
theme, System, Light or Dark (`THEMES`, the desktop app's ids), which the API
keeps on their account (`apps/cloud-api/AGENTS.md`, "Preferences"), so every
browser they sign in on wears it.

- **Each theme is a radio drawn as a small window of the app** (`MiniApp`:
  the rail with Consola's C, the panel's rows, the sheet with a few runs) in
  that theme's very colours: a preview names its scheme with `data-theme`,
  which `styles.css` keeps each scheme's colours under, so it is drawn from
  the tokens the page wears in that theme, whatever the page wears now. Its
  sizes are fractions of its width (`cqw`). System draws both schemes, parted
  on a slant that leans toward what the computer asks for now, and glides
  there when the computer changes. Cyan marks the one chosen (a ring a step
  off it and a check); pointing at a choice blinks its C's cursor, as the
  rail's does. The radios themselves are unseen and still what the keyboard
  and a screen reader work, in one `radiogroup` named by the option's label.
- **The page's scheme** is `data-theme` on the root, `light` or `dark`, the
  scheme the person's theme comes to (`schemeOf`), and Radix's `Theme` takes
  the same (`ui/AppTheme.tsx`, `showScheme`). A colour made from another
  (`--focus-ring`) is declared again in each scheme's block, or a preview
  would take the page's. Nothing reads `prefers-color-scheme` but
  `services/colorScheme.ts`.
- **Before the page paints**, `build/themeBeforePaint.ts` writes one inline
  script into `index.html`'s head (a Vite plugin) that sets the root's
  `data-theme` from this browser's copy of the theme (`THEME_KEY`) or the
  computer's scheme, as `schemeOf` would; without it a light choice on a dark
  computer, or a dark computer at all, would flash the wrong colours on every
  load. Its test runs it over every copy and computer and holds it to
  `schemeOf`. The page's policy sets `img-src` alone, so it runs; a policy
  that refuses inline scripts would need its hash.
- **The account decides; this browser keeps a copy.** `AppTheme` starts in
  the copy (`readThemeCopy`), reads the account once per page load
  (`loadPreferences`, `loaded`) and takes its answer, unless the person
  pressed first. The copy follows what the page wears (`writeThemeCopy`), and
  other tabs of the browser follow the copy (`onThemeCopyChange`, `followed`)
  while no press of theirs is on its way. The sign-in screen, which has no
  account to ask, wears the copy.
- **A press shows at once** and goes to the account (`saveTheme`,
  `PUT /api/me/preferences/theme`), each after the one before, so the account
  ends as the last says (`pressed`, `settled`). Should the last fail, the page
  goes back to what the account holds (or wore before the presses, when the
  account was never read) and says so under the choices
  (`themeFailureWords`), with Try again, until the next press.
- **The reveal answers the press** (`ui/themeReveal.ts`): when the choice
  moves the page to the other scheme, the browser's view transition clips the
  new scheme in as a circle spreading from the pointer that pressed (or the
  middle of the chosen window, from the keyboard, or of Try again) to the
  window's far corner,
  in 520 ms on the expo ease-out. `styles.css` turns the transition's own
  crossfade off only while `data-theme-reveal` is on the root, so no other
  transition is touched. With no view transitions, under
  `prefers-reduced-motion`, or for a choice that keeps the scheme (System on
  a computer already in it), the page changes at once; a failure's way back,
  and a computer moving, change it at once too.

### General

Settings' first page (`ui/GeneralPage.tsx`, with its own `GeneralPage.css`,
at `#/settings/general`) is the workspace itself, as the desktop's General
page shows one (its `WorkspaceSettings/ManifestHeader.tsx`): its icon in a
tile beside its name, over a monospace row of its slug, region and the
person's role, then what cannot change. An owner or admin (the server's
`canManage`) changes the icon from the tile (`WorkspaceIconPicker`, the
desktop's picker: a search over Emojis and Icons, and Reset to default, which
takes the icon off). A pick is set at once (`setWorkspaceIcon`), then the page
loads again (`onWorkspaceChanged`); anyone else sees the tile and no picker,
and the server refuses them whatever the page shows. An uploaded image, which
the desktop also offers, is not offered: it would put a person's file in
the API's accounts. The page ends with the link to the running source
(`Footer`, AGPL §13), the commit's first seven characters, under a hairline.
The dashboard has no footer of its own; only the narrow page (sign-in, the
create form) shows the same link at its foot.

### Connections

Settings' Connections page (`ui/ConnectionsPage.tsx`, with its own
`ConnectionsPage.css`, at `#/settings/connections`) is a catalogue of every
service Consola has or has planned, laid out as Devin's (the Linear spec
"Cloud · Spec: Connections as a catalogue, and MCP servers in Customize"), and
each service a workspace can connect has a page of its own
there, where it is connected, configured and disconnected. MCP servers are no
connection: they are Customize's (see "MCP connections"). The API is
`cloud-api` (its `AGENTS.md`, "Connections"), and it decides everything: a
page shows Connect and Disconnect only when the server says `canManage`, and
the server refuses anyone else whatever the page shows.

- **The overview** (`ui/ConnectionsOverview.tsx`): the title and a line
  naming the workspace (`connectionsIntro`), then the catalogue's groups
  (`CONNECTION_CATALOGUE`, `domain/connectionsCatalogue.ts`): Git providers
  (GitHub), Communication (Slack), Task management (Linear, Jira), each a
  title and a line of what the kind is for over a rounded card of its
  services. A service is its mark, its name and its status (`gitHubStatus`,
  `slackStatus`, said by `STATUS_WORDS` and `connectedCount`): Connected in
  green with how many accounts (GitHub) or factories with an app (Slack), Not
  connected, or Not set up (GitHub without the app's settings on this server;
  Slack off on the server or with no factory's app). One with a page is a link
  to it with a chevron, and Configure once connected; one coming later is
  quiet, says Coming later and is no link. Only services Consola has or has
  planned are listed: a row for one it cannot connect would offer something
  that does not exist. The catalogue is one list: a new service is one entry,
  and a page and a status of its own once it can be connected.
- **Its shape holds while it reads.** Every row shows at once; a status not
  read yet is a bone where its line goes, and a service that could not be read
  says why in its row (`unreadWords`), with Try again, while the others show
  as usual.
- **A service's page** is `#/settings/connections/<service>`
  (`connectionPageOfHash`, `hashOfConnectionPage`; `CONNECTION_PAGES` are
  `github` and `slack`, and a service this build has no page for opens the
  overview). Settings leaves whatever follows its page id to the page, so
  `ConnectionsPage` reads its own sub-path and needs nothing of the dialog. A
  page opens on its head (`ServiceHead`, `ui/ConnectionParts.tsx`): "‹
  Connections" back to the overview, then the service's mark, its name, what
  it is for and its status; then all the page holds of it, as the list did
  before it was a catalogue.
- **One read for every page.** `ConnectionsPage` reads GitHub
  (`loadConnections`) and Slack (`slackService.loadConnections`) once and
  hands them to the overview and the pages, so a status and its page always
  agree and moving between them reads nothing again.
- **The keyboard** goes to the page's heading when a service's page opens and
  when the person goes back, but not as Settings opens, which puts it on its
  list. A row that leaves (an account disconnected, a Slack account unlinked)
  hands it to its group's heading, or to the page's when the group goes, and a
  notice or a choice dismissed hands it to the page's heading. A Disconnect
  or Unlink on its way keeps it (`aria-disabled`, never `disabled`, which
  drops it to the page's body), so a failure leaves it where it was.
- **Every call names the workspace the page shows** (`loadConnections`,
  `startGitHubConnect`, `loadGitHubChoice`, `connectChosenGitHub` and
  `disconnectGitHub` take it), as every call about what a workspace holds
  does (see "What a workspace holds"). A load refused for another workspace,
  none, or one the person left is `switched`; a Connect, a choice made or a
  Disconnect refused so is `unavailable`, and changes nothing.
- **GitHub's page** (`ui/GitHubConnectionPage.tsx`) lists the accounts the
  workspace holds under Accounts, each with Choose repositories and
  Disconnect, and Connect another account last; before any is connected, a
  card says how (`GITHUB_CONNECT_HINT`), or that it is not set up on this
  server (`GITHUB_NOT_CONFIGURED`), or who to ask (`GITHUB_ASK_HINT`), with
  Connect for those who may.
- **Connect** asks the server where to go and sends the person to GitHub's
  sign-in for the app (`url`, through `goToGitHub`), only if it is on
  `https://github.com`; the answer's install page (`installUrl`) is checked
  the same way. It starts with the sign-in, not the install page, because
  GitHub sends no one back from an existing installation's settings
  (`apps/cloud-api/AGENTS.md`, "Connections"). GitHub sends them back through
  the API's callback to `/?github=<result>#/settings/connections`, an address
  the two keep in step (`CONNECTIONS_PAGE` in `cloud-api`).
- **The overview passes a Connect that came back on to its page.** Mounted on
  the overview with `?github=` (or `&choice=`) or `?slack=` in the address
  (`connectionPageReturnedTo`, which reads it without clearing it, decided by
  `connectionPageOfReturn`), `ConnectionsPage` shows that service's page at
  once and puts its address in place of the overview's (`replaceHash`, no new
  entry), so back never lands on the overview only to be passed on again. The
  service's page takes the result as it mounts (`takeGitHubReturn`,
  `takeSlackResult`, which clear it), so it is said once: GitHub's in its
  notice (`messageForGitHubResult`), a result it does not know as `unknown`,
  never shown raw. No API change was needed.
- **A choice of account** (`?github=choose&choice=<signed choice>`): the
  person signed in and owns accounts with the app installed already, which no
  workspace holds. GitHub's page reads them from the API (`loadGitHubChoice`)
  and shows them as a group above its accounts (GitHub, then each account
  under it with **Connect <account>**, `connectAccountLabel`), with **Install
  on another account** last, which goes to the install page (`installUrl`),
  and Not now, which drops the choice. Choosing one sends it back
  (`connectChosenGitHub`); connected, the choice goes and the page's notice
  says `connected` (or `already_connected`) and marks the account, as a fresh
  install's does. Every refusal (`messageForChoiceFailure`: another session's,
  too late, for another workspace, no longer an owner or admin, not offered,
  taken meanwhile) is said in the page's voice; one that comes as the choice is
  read stands in the group's place, as a notice. A `choose` with no choice is
  a Connect that did not finish.
- **Accounts another workspace holds** (`heldElsewhere`, which never says
  which workspace): in a choice, they follow the accounts to connect, marked
  "Connected to another workspace" (`HELD_ELSEWHERE`) with no Connect
  (`splitCandidates`). When every one is (`?github=taken_elsewhere&choice=…`,
  read as the same choice), the group is "Connected elsewhere" and says so
  (`GITHUB_HELD_ELSEWHERE_HINT`), with Install on another account. A
  `taken_elsewhere` with no choice is said in its own sentence.
- **Disconnect** asks first, in place, never with a browser dialog, and says
  that the app stays installed on GitHub. Each installation links to its
  settings there (`settingsUrl`).
- The repositories are GitHub's answer of the moment: an installation GitHub
  no longer has is `gone`, and one whose list GitHub did not give is
  `unavailable`. Both still show, so they can be disconnected. The page
  counts an installation's repositories and never lists them: their names
  are GitHub's to show, behind "Choose repositories".
- While an account's owner has not accepted Consola's Workflows permission
  (`workflows: 'pending'`), its row says agents can't change workflow files
  there until they accept it on GitHub (`WORKFLOWS_PENDING_WORDS`, through
  `workflowsNote`), to every member. Nothing is said once it is `accepted`,
  when GitHub did not say (`unknown`), or for an installation that is `gone`.
- **GitHub is read again as the page comes back into view**
  (`onPageVisibilityChange`), most often after the person changed an
  installation's repositories in GitHub's tab, but not within
  `CONNECTIONS_REFRESH_MIN_MS` (5 s) of its last read (`refreshesOnShow`).
  That read is quiet: the list stays on screen with no loading state, and a
  read that does not answer keeps it (`afterQuietRead`). The API drops its
  own copy of an installation's repositories when GitHub's webhook reports
  the change (`apps/cloud-api/AGENTS.md`, "Connections"), so the read shows
  GitHub's list once that delivery has arrived.
- **Its look is Devin's in Consola's colours.** Rounded cards of rows; a
  service is known by its mark (`ui/serviceMarks.tsx`: each owner's
  trademark, shown only to name the service; GitHub's in the text colour),
  whose status line alone says it is connected (no dot on the tile), and an
  account by GitHub's picture of it (`avatarUrl`), round for a person and
  square-cornered for an
  organisation, with an icon under it if it never loads.
- A Connect that GitHub sends back as `connected` marks the account it added
  ("Just connected", `justConnectedId`): the newest installation, only if it
  is minutes old. An installation says when it was connected in words for the
  last few days (`connectedSentence`).
- **Slack's page** (`ui/SlackConnectionPage.tsx`): Slack is each factory's
  own, so nothing is connected from it. Under Factories it lists the factories
  with an app (`slackService.loadConnections`: the factories the person sees,
  each one's app read, those not set up left out), each its tile, name,
  `@handle in <Slack workspace>`, state and a link to the factory's settings,
  where it is set up, or, with none, where to set one up or who to ask; then
  "Your Slack accounts", the person's own links in the workspace, each its
  Slack workspace, its Slack id, when it was linked (`linkedSentence`) and
  Unlink, which asks nothing: the bot sends a new link at the next mention.
  Slack off on the server says so, with no list. How an "Add to Slack" that
  named no factory ended (`?slack=`) is said here.
- Motion plays once, as a row arrives or an answer lands (a staggered rise,
  the success check drawing itself, the connected dot's ping), and none plays
  under `prefers-reduced-motion`. Escape inside Disconnect's question answers
  Keep instead of closing Settings.

### Model keys

Settings' Model keys page (`ui/ModelKeysPage.tsx`, with `ModelKeysPage.css`, at
`#/settings/model-keys`, right after Connections) shows the API key each
harness's sessions run on in the workspace: for each of Claude Code and Codex
its words (`MODEL_KEY_WORDS`, which provider's key and where it is made) over
its state (`MODEL_KEY_STATE_WORDS`: set, with the date it was entered; not set,
so sessions on that harness can't start; or needs entering, which is what a
stored key reads once the server's `CONNECTION_SECRETS_KEY` changed). The page
says the key is used only for this workspace's sessions, is kept sealed, and
that the agent in a session can read it, since its CLI needs it inside the
sandbox. It reads `GET /api/model-keys` through `services/modelKeys.ts`
(`load`, `set` and `remove`), which answers in domain types and never throws.
A runner's claim of a session reads the key (`cloud-api`'s `AGENTS.md`,
"Model keys"), which the runner puts among that session's sandbox's
variables.

- **Only an owner or admin changes a key** (the server's `canManage`, and the
  server refuses anyone else whatever the page shows). They get a password
  field with a label, Save and, once a key is kept, Remove. A member sees the
  states only.
- **The key goes out once and is never kept.** It is typed into the field,
  sent in the body of one `PUT /api/model-keys/{harness}` (never an address or
  a header), and the field is cleared as the request leaves, whatever the answer
  is. The field is read-only, never disabled, while the request is on its way,
  so the keyboard stays on it after Save and after Remove, whatever the answer;
  the page then loads the states again. The page is keyed by the workspace, so
  a switch drops the list read and any key typed for the other workspace. No
  answer holds a key, and the page puts it in no store, storage, address or
  log. A key the API refuses (`invalid_key`) is said under the field
  by its problem (`MODEL_KEY_PROBLEM_WORDS`: empty, too short, too long, not
  text).
- **`configured: false` means the server has no `CONNECTION_SECRETS_KEY`,** so
  it cannot seal a key: the page says model keys are off on this server and
  offers no field. A key stored before then reads `needs entering`.

## Slack

Slack is a connection of each factory's own (the Linear design
"Cloud · Design: Slack as a Connection"): every factory has a Slack
app with its own `@handle`, which people mention, or message, to send the
factory's orchestrator a request. The API is the authority on everything
(`apps/cloud-api`'s Slack routes, `slackContract.ts`), reached through
`slackService` (`services/slack.ts`), which names the workspace as every
service does. With Slack off on the server (no `CONNECTION_SECRETS_KEY`),
every Slack route answers 503 `slack_not_configured`, and each page says so
plainly (`not-configured`).

- **A factory's Slack app** (`ui/FactorySlackSection.tsx`, with its own
  `FactorySlack.css`, under the factory's Settings): Slack's mark, the app's
  name (`@handle in <Slack workspace>` once installed) and its state's chip
  (`SLACK_STATE_WORDS`), then, until it is in Slack, the setup's three steps
  (`slackSteps`): **Create in Slack**, Slack's create-app page with the
  factory's manifest filled in (`setup.createAppUrl`, linked only on Slack's
  own address, `isSlackAddress`), or Copy the manifest; the **credentials**,
  Client ID, Client Secret and Signing Secret, checked as the API checks them
  (`checkSlackCredentials`, its rules copied) and sent once, the secrets in
  password fields and never kept after the save; and **Add to Slack**, which
  waits for the credentials and sends the person to Slack's authorise page
  (`goToSlack`, only on Slack's address). Once installed: `/invite @handle`
  with Copy, and Disconnect, which asks first, in place, and links the app's
  page in Slack, where it is deleted. An app Slack no longer accepts
  (`needs_reinstall`) says so, with Add to Slack again. An app Slack did not
  grant `assistant:write` (`nativeStatus` false: made from an older manifest)
  shows it works with reactions alone. Owners and admins see three numbered
  steps that update it (`UpdateSteps`, words in `NATIVE_STATUS_UPDATE_HINT`
  and `NATIVE_STATUS_STEPS`): Copy the manifest; in Slack, open the app's App
  Manifest page (Open the app in Slack, the app's own page,
  `slackAppSettingsLink`, linked in a new tab only on Slack's own address),
  replace the manifest, Save Changes and verify the Request URL if Slack
  asks; and Add to Slack again, which is what records the scopes Slack
  granted, since only an install through Consola keeps them. A member sees
  the one-line note (`NATIVE_STATUS_HINT`). Only owners and admins
  (`canManage`) see the controls; a member sees the state and who to ask.
- **How "Add to Slack" ended** comes back as `?slack=<result>` before the
  factory's settings (or Connections, with no factory), from the API's
  callback. It is read once and cleared (`takeSlackResult`) and said in a
  notice (`messageForSlackResult`); a result this build does not know is
  `unknown`, never shown raw. `SLACK_RESULTS` must hold exactly the contract's
  `SlackCallbackResult` (`satisfies`, and the sentences' exhaustive switch).
- **Every change shows what the API answered**: a save of the credentials
  shows the app it answers; Disconnect reads the app again.
- **The one-time link page** (`ui/SlackLinkPage.tsx`, `SlackLinkPage.css`) is
  the hash `#/slack/link/<token>`, the address the bot sends someone it does
  not know yet (`<PUBLIC_URL>/#/slack/link/<token>`). `App.tsx` shows it in the
  narrow column whoever is signed in, before the dashboard
  (`currentSlackLinkToken`, `onSlackLinkChange`). Signed out, it is the
  sign-in screen with its own title, which signs in back to the link
  (`SignInScreen`'s `returnTo`: Better Auth takes a relative callback with a
  hash; a code signs in on the page, which then reloads). Signed in, it reads the link for the session's active workspace
  (`GET /api/slack/link-requests/{token}`, which says whether the link is for
  it: `inActiveWorkspace`) and asks "Link Slack account U… in <Slack
  workspace> to you in <workspace>?" with Link. A link for another of the
  person's workspaces offers Switch (`switchWorkspace`, then the page loads
  again and reads the link again); one for a workspace the person's list does
  not hold says they are not a member; one used, expired or unknown says to
  mention the factory's bot again for a new one. Once linked, it says to send
  the request again in Slack. What it shows is `linkPageView`'s, a pure
  function of who is signed in, their workspaces, the link and the confirm.
  Leaving it replaces its entry with the dashboard (`leaveSlackLink`), so back
  does not return to a link that has done its work.

## MCP connections

Remote MCP servers an owner or admin connects by address, acting as a service
account or as a person (below), for the workspace or one factory (the Linear
design "Cloud · Design: MCP connections for agents in sandboxes", §5.5). The
API is the authority on
everything (`apps/cloud-api`'s `mcpConnectionsContract.ts`), reached through
`mcpConnectionsService`, which names the workspace as every service does. No
answer holds a key, and the page never keeps one.

- **On Customize › MCPs** (`#/mcps`, `MCPS_SECTION_ID`, `ui/McpsPage.tsx`,
  listed by Customize's panel, drawn with what Customize's pages share,
  `CustomizeHeader`, `ItemRow`, `DetailDrawer`, and `Mcps.css`) there are two
  lists (`domain/mcpList.ts`), a server in one of them, once. **Added** is each
  connection the person sees (`addedMcps`): its logo, its name, its host (and
  the factory whose own it is) and how it stands (`connectionState`: Connected,
  Sign in again, Key needed, Credentials refused…), with the one thing it waits
  for at its right (`needOf`, `needLabel`: Set up, Sign in again, Enter key, Enter
  credentials), which opens it on the question of who agents act as, or Manage. **Available** is what is not added
  (`availableMcps`): the servers installed plugins name that can be connected,
  plugins that name one address sharing a row, then the well-known services no
  plugin names, then those that can't be connected, each with Connect for
  owners and admins; a member reads `MCP_ASK_HINT`. One search filters both.
  A logo shows only where the server's own `https` host, as it is written, is
  the vendor's (`brandOfMcp`), never for a name or a plugin. What is available
  is not listed until the plugins were read too, since one may name a
  well-known service; with the connections unread, only the plugins' servers
  are, under "From plugins", and none opens.
- **One MCP** (`ui/McpDrawer.tsx`, the shared drawer, two columns where there
  is room) has an address of its own (`domain/mcpsRoute.ts`):
  `#/mcps/<connectionId>`, `#/mcps/plugins/<installId>/<name>` and
  `#/mcps/services/<id>`, the last two leading to the connection once there is
  one (`mcpAt`). A connection's says who it acts as (below), its health in
  words when it is not ok and no person can put it right there, its
  tools as chips (`ToolChips`: read-only, then those that can change things)
  with when they were read, who it is granted to, and
  its facts; for owners and admins Check (never where it acts as no one,
  `mayCheck`), Edit, Change and Remove, the last two asking
  in place, where Escape answers (`DetailDrawer`'s `onEscape`, wherever the
  keyboard is) and goes no further. While a change or a removal is under way
  nothing closes the drawer or answers in it (`busy`, `useHeldEscape`), so how it
  ended is always said. Check is off, saying why, on a server with no relay (`relayConfigured`). A server that
  is not added says what to weigh first (`trustServerWords`, by its host). What a
  server is, which may stand beside its vendor's logo, is said in Consola's own words for a
  well-known service, else as the plugin's that names it (`aboutMcp`: "The Jira plugin says: …"). Under
  a dialog the drawer stays what it was, so what was just connected becomes its
  connection's drawer only once the dialog closes, never over it. The page reads
  the factories beside the connections (`factoriesService`), to name them and to
  offer them as owners and grants; the API already left out what a member may
  not see, and the page guesses nothing: only who may manage, and so sees every
  grant, reads that no factory may use one.
- **The dialog** (`ui/McpConnectionDialog.tsx`, a native modal `<dialog>`
  drawn as New factory's, at the page's root so a reload behind it never
  closes it): the well-known services as logos to start from, the name, the
  name in files (suggested, `suggestMcpName`), the address, who agents act as
  (below; an edit has only an API key's own field, write-only, empty to keep
  it unless the address changed, and how it is sent), the
  owner, and who may use it (each factory None, Read or Read and write, none
  by default; a factory's own Read or Read and write, Read by default). For a
  server that is known already, a plugin's or a well-known one, the name, the
  name in files, the address and the owner are one summary with Change (`Known`),
  so what the question asks for, five factories and the button fit at 860px; its
  buttons stay in sight however long it is, and it opens at the top of the place
  it would fill, so what unfolds in it moves nothing above. Its address is
  always shown whole, and it opens into its fields when one of them is refused
  or its address has a part to fill in. An edit sends only what changed
  (`changesOf`), then the grants when they did,
  so the API reads the server again only when its address, header or key
  changed. Once saved it shows the tools the relay read, which are read-only,
  or the health that says why not. Escape closes it alone, never what is
  under it, and not mid-save (`useHeldEscape`); closing it hands the keyboard back to what opened it: it
  closes in a layout effect's cleanup, while it is still in the page, since
  a dialog React has already taken out restores nothing.
  The page's state follows the dialog's `close` event only while the dialog
  is still closed as it arrives (`mcpDialogClosed`): `close()` queues the
  event, so the one its own effect's cleanup sends under StrictMode arrives
  after the effect opened it again, and must not unmount it.
- **Who agents act as** (`apps/cloud-api/AGENTS.md`, "Signing in to
  an MCP server" and what follows it) is one question, the same in the Add dialog
  and in a connection's drawer (`ActAsForm`, its state in `useActAs`): a
  **service account** or **the person**, two cards that are radios, always both
  shown. The API is asked what the server takes (`signInOptions`: the relay asks
  it) once typing settles on a whole address; while it is, a card keeps its room
  with bones in it. The one the server can't do is off and says why
  (`signInOffWords`, `clientSecretOffWords`). Nothing is chosen for the person
  where both can be used; where only one can, it is (`actAsNow`). An answer counts
  only for the address it was asked for (`offerFor`), and Try again asks the same
  address again where that could end otherwise (`mayAskAgain`).
  - A service account is given by an API key, which can always be tried, or by a
    client ID and secret where the server takes them, the one its service
    recommends first (`methodsOf`); once something is typed, the way it is typed
    for stays. Each says the one host it is sent to. Where a secret's is another
    site than the server's it warns (`otherTokenSiteWarning`) and asks the person
    to tick that they trust the server (`trustWords`): no button sends it before
    that, Save it anyway included (`maySend`, checked where each is sent), and the
    tick counts only for that server and host, asked again once the server answers
    again. A pasted key is never called a service account's: agents act as whoever it
    belongs to. "How to get one" is the catalogue's, by the server's address.
  - Choosing the person drops every secret typed (`withAuth`). Before they leave,
    it says whose account which server will use, by host and never by the name
    shown (`accountUseWords`), and warns, naming both, when the API says they are
    not one site (`otherSiteWarning`). The dialog adds the connection, starts the
    sign-in (`startSignIn`, with the address, the host and the version shown, which the API refuses
    if any changed: `address-changed`, `sign-in-moved`, `connection-changed`) and sends the browser to
    the service's page (`goToSignIn`, only an https page, or loopback in
    development: `isSignInAddress`). One that cannot start leaves the connection
    listed, saying why.
  - A connection's drawer says who it **acts as** (`ActsAsSection`,
    `actsAsIdentity`): a person by name, or one no longer in the workspace, a
    service account, whoever its key belongs to, or no one. Where it acts as no one
    both ways are offered there and then; where it waits for something, that comes
    first, with why (`needWhy`). Change asks the question in place, says who keeps
    their access (`accessKeptWords`) and what happens to what it used
    (`oldCredentialWords`), and tries new credentials first
    (`setCredentials`): what does not work changes nothing, says which host refused
    (`credentialsWords`), and may be saved all the same (`maySaveAnyway`). The
    question sends for the connection it was opened on, by its address and its
    `credentialVersion`: where that changed
    meanwhile (`isCrossed`), here and in an edit, what was typed is cleared
    (`forgetsSecrets`), nothing more is sent, and Show it again starts afresh on
    the connection as it is now; where that cannot be read, the warning stays and
    says so. Save it anyway says beside it what it forgets now, and that agents
    cannot use the connection until the new one works (`saveAnywayWords`). A
    sign-in page that never opens, or a person back from it, leaves the question
    and the Add dialog usable again (`useLeaving`). A change
    that worked is said quietly under it (`actsNowWords`). A sentence that a
    service account is better stands only beside the button that does it.

  A sign-in ends back on the page. The API sends the person back
  to `/?mcp=<result>#/mcps/<connectionId>`, or `#/mcps` where it may not name
  the connection. The page reads the result (`takeMcpSignInResult`, which clears
  it a moment later, so StrictMode's second run of the effect reads it too) and
  says it in words (`signInResultWords`), a result this build does not know as
  `unknown`, never shown raw: at the top of the connection's drawer until it
  closes, with Try again where another sign-in could end otherwise
  (`mayTryAgain`), or under who it acts as when it worked and its tools were read, or on the page when the address names no connection. Anyone
  may write an address that says a sign-in worked, so that is believed only over
  a connection that signs in and acts as the person looking (`signInResultFor`),
  and never on the page itself. One whose server then refused the new token says
  so, with who may have to allow Consola and Check, since signing in again would
  end the same (`isRefusedSignIn`). `MCP_SIGN_IN_RESULTS`
  is a copy of the API's list (the callback answers no body, so the contract
  has no type of it): keep the two in step. No token reaches the page.
- **Well-known services** (`domain/mcpCatalogue.ts`, `MCP_CATALOGUE`, a short
  list of the page's own: not the API's public plugin catalog, which holds
  plugins synced from GitHub, nor Connections' catalogue): Atlassian,
  Notion, Miro and Coralogix (with its regions), each its name, address, what it
  is for, who may connect it, and what a service account is there, with the steps
  to get one and the vendor's own page (`serviceAccount`), read on each vendor's
  documentation and public metadata on 2026-12-02 and 2026-12-03. Claim nothing
  there that the vendor's page does not say. Available lists those that
  are not added, and "Start from" in the Add dialog fills the form from one
  (`draftFromCatalogue`); nothing else about them is special: the API
  asks each server how it is signed in to, as for any address. The list is not
  offered over a plugin's server, whose address is the plugin's.
- **A factory's section** (`ui/FactoryMcpSection.tsx`, under its Slack): the
  connections it may use, with the access its grant gives, a workspace one its
  own of the same name overrides listed as not used (`shadowed`); then each
  agent that names a server, what each server gives it and its problems in
  the API's words. Add there makes the factory's own; the rest is done on
  Customize › MCPs, which its link opens (`CHECK_EDIT_GRANT`), and the
  section reads itself afresh when the person comes back to the factory.
  The API's own sentences in an agent's problems name Customize › MCPs too.
- **Plugins' servers**: each MCP server an installed plugin names is in
  Available ("From the Jira plugin", its plugin's page a link in its drawer).
  On Plugins, "Connect jira to use it" and the plugin drawer's link beside each
  server open that server here, or its connection once it has one
  (`mcpOfServer`). It stays in Available until a connection has its address
  (`connectionOf`), whichever plugin named it: then that connection carries the plugin's name. Its Connect, for owners
  and admins, opens the dialog started from what the plugin says (`mcpStartOf`:
  its name, its address with each `${NAME:-default}` filled with its
  default, and the header and scheme of its one placeholder header, the
  dialog's own `Authorization: Bearer` otherwise; never a key). One that can't
  be connected says why (a program, SSE, no address, not `https`). The dialog offers the
  same question as for any address, the server asked only while the address keeps the
  plugin's rules; choosing the key puts the plugin's header back
  (`withAuth`).
  The dialog holds the address to the plugin's (`pluginAddressProblem`): a
  part inside the host takes one label, the whole host a host name, the
  address's start an `https` origin, and a part after the host no `/`,
  `..`, `?`, `#` or `%`; the browser must then read the scheme and host as
  written. An address whose fixed pieces are no longer the plugin's is the
  person's own, said under the field ("This address is not the plugin's."),
  and added as any other. Wherever a plugin's servers are listed, one line
  says what it takes for an agent to use one (`HOW_AGENTS_USE_SERVERS`, and in a
  drawer here `howAgentsUse`: it is connected, granted to the factory and named
  in the agent's file).

## Plugins

Claude Code plugins an owner or admin installs for the whole workspace.
Every workspace sees one ready-made list of them, and adds others by a GitHub
link. The API is the authority on everything (`apps/cloud-api`'s
`pluginsContract.ts`): it reads GitHub, stores what it read, pins every install
to a commit and keeps its files, and answers whether the person may manage
(`canManage`), which every page shows its controls by. Where a plugin comes from
is a **source**, of one of three kinds: a `list` Consola keeps, which every
workspace sees; a `link`, a public repository or folder someone pasted; or
`private`, a private repository of the workspace. The pages say "list", "link"
and "private source", never "marketplace". Every call goes through
`pluginsService` (`services/plugins.ts`), which names the workspace and reads
each answer strictly. Three pages under Customize, in this order: Plugins,
Skills and MCPs.

**Agents never get a plugin's subagents, commands and hooks**, so no page lists
them. Where a plugin has any, its drawer and its dialog say so in one line, with
the other parts Consola doesn't use (`alsoHasWords`), and a plugin with nothing
else is said to give agents nothing (`onlyHasWords`). The API still reads, stores
and answers them, and the contract and `pluginsService` still hold them, since
they will be used again later; an approval never covered them (what its digest
is of leaves them out). Their old pages (`#/subagents`, `#/commands`,
`#/hooks`) lead to Plugins in place (`pluginsHashOfOldPart`, `Dashboard`).

- **Plugins** (`#/plugins`, `ui/PluginsPage.tsx`): Installed, Available, then Private sources, only
  where there is one. An installed plugin's row says how it stands only when there is something to
  see to: "Update available", "Connect jira to use it" (`serversToConnect`, for who may connect it),
  parts that could not be read. Available is every plugin of the kept lists and the private sources
  that is not installed (`GET /api/plugins/available`, `pluginsService.available`), those that can
  be installed first, then those that can't be, each in its source's order (`searchListed`), the
  first `ENTRIES_SHOWN` until "Show all", with a chip for each source when there is more than one
  (`sourceFilters`). Under the chips is when they were read: for All "Lists updated 4 minutes ago",
  the oldest of them (`oldestSync`), with any list that failed, what of a list could not be read and,
  for owners and admins, one Sync now for every list and private source; for one, its own sync. **One nobody
  opened yet looks as any other row**, with Install: it is read as it is opened. Only a private
  source's, which that source's sync alone reads, says "Not read yet" (`waitsForSync`). One that
  can't be installed says why in one sentence (`unsupportedWords`). One search filters both lists as
  the person types (`searchInstalled`, `searchListed`: name, title, description, keywords, category
  and author, those it named first); `/` goes to it, Escape empties it, the letters it matched are
  marked (`matchedParts`, which builds no expression), and what it found is said for a screen
  reader. Private sources are left out while it does.
- **Add from GitHub** (`AddFromGitHubDialog`, owners and admins) takes one address: a repository, or a
  plugin's folder in one. What is wrong with it is the API's to say. A link to one plugin opens that
  plugin, one to several opens `#/plugins/from/<sourceId>` (`LinkedPluginsPage`), where they are
  picked one by one, since each install shows everything agents get. One that answers after the
  dialog was closed moves the person nowhere. A kept list's own address
  chooses its chip, and a private repository joins the list as a private source. Nothing of a link is
  kept but what is installed, so its page goes after a while ("Paste the link again.").
- **One plugin is a drawer** (`ui/PluginDrawer.tsx`) over the page it was opened from, by its
  address (`pluginsRouteOfHash`): an installed one is `#/plugins/<installId>` and a listed one
  `#/plugins/available/<sourceId>/<name>`, over Plugins, and a link's
  `#/plugins/from/<sourceId>/<name>`, over what the link leads to. Closing it goes back to that page
  (`hashUnder`), in place, so no drawer is left in the history. `#/plugins/sources/<id>` chooses a
  source's chip, in place, and so does the address of a source's old page
  (`#/plugins/marketplaces/<id>`; `…/<id>/<name>` opens that plugin); a link's lead to its page. An
  installed plugin's drawer shows the skills and MCP servers it brings, what of that does nothing in
  Consola yet, and its facts with its folder at its commit on GitHub (`sourceUrl`), with Update and
  Remove (asked in place) for owners and admins; one added by link also says when it was last
  checked, with Sync now. Each server that can be connected, or is, links to itself on MCPs
  (`mcpOfServer`), and only where there is one does it say how an agent uses it. It reads its plugin
  again after every change made here (`changes`), since one approved again stays at its commit. A
  listed plugin that is installed is drawn as the installed one. Under a dialog the drawer stays what
  it was (`DrawerFacts`), and changes once that closes: a drawer is a modal dialog too, so a new one
  would open over it and take its keyboard. The page holds the install dialog and the drawer, so
  neither goes as a row does, and the keyboard goes to the drawer's or the page's title when what
  opened it is gone.
- **A listed plugin is read from GitHub as it is opened** (`useOpenedPlugin.ts`, for the drawer and
  the install dialog): the page asks for it to be read (`POST …/plugins/{name}/read`), asks again
  while that goes on (`askAgainIn`: every two seconds, less after a while; at the time a limit ends;
  every half minute where nobody said when), and loads the preview once it is `ready`. Only an open
  drawer or dialog asks, and only while its tab is in view; a list never does. The drawer opens at
  once with what the list says, its one line under the name says how it stands, what it brings takes
  the place of its shape, and what only reading told stands at the end, so nothing on screen moves
  (`ListedPlace`, `ReadFacts`). Install is off until it is read. A limit says when it goes on, and it
  goes on by itself; a private source's plugin, whose row may say it is ready, waits for that source's
  sync when one it needs is not read (`bySync`); GitHub not answering says so, with Try again. One that is `ready` and whose
  preview then is not is asked for a few times more, then says so, with Try again (`previewAgainIn`).
  An update is read the same way only when its preview says it was not (`plugin-not-read`).
- **A sync is shown where its source is** (`ui/SourceSync.tsx`: under its chip, on a private source's
  row, in the drawer of a plugin added by link; a page holds its presses once, `useSyncPresses`, so
  two places say the same): when it last was (`syncWords`: "List updated", "Checked" or "Synced", the
  exact time as its title; a list's first, "Reading the list for the first time…"), and Sync now for
  owners and admins. Only what went wrong is amber (`syncFailed`): one a limit holds back
  (`syncWaiting`) says how much of a private source was read and that the rest follow on their own.
  An installed plugin whose newest version could not be read yet is said quietly (`SourceFindings`);
  what is wrong with a list itself folds under it.
  Sync now never says it worked when GitHub was not asked (`syncOutcome`, `heldWords`): what there was
  is read first, since a page open for long may show what another sync has changed since. All's
  Sync now (`useSyncAll`) asks for one after another, waits for those that go on, and says one result
  (`syncedAllWords`). A press that read a list, but not some of its plugins, says only that they are
  tried again (`part`); a source at rest does not say its list was read, so it says the API's words.
  While one syncs, the page reads itself again every few seconds, quietly. A member is never shown a private
  source's plugins inside (`mayPreview`): only each entry's own words. Remove is a private source's
  alone (`PrivateSources`), refused in words while a plugin of it is installed. A page opened from
  another takes the keyboard to its title, once it has one, shows no ring for it, and starts at its
  top.
- **A logo says whose a thing is** (`domain/brands.ts`, drawn by `BrandTile` from `ui/brandMarks.ts`:
  Simple Icons' paths (CC0), in the app, never loaded from another site). An MCP server wears the
  logo of the vendor whose host its https address is at (`brandOfHost`). A plugin wears one only
  when it comes from a list Consola keeps, which the API says by the repository's number
  (`source.kind`, `brandOf`): a name, a title, a vendor's repository (GitHub serves anyone's fork's commits under it) or a vendor's server
  named beside other things is not enough. Its servers' hosts count only when every server has a certain one
  (`certainHosts`). `LIST_REPOSITORIES` are the API's own lists, held to them by a test. Anything
  else, from a link or a private source, wears a letter on a quiet tint. A new vendor is one entry there with
  its path, which the test asks for, checked as the list's comment says: a host from the vendor's own
  documentation, an owner GitHub shows as verified for its domain or its own site links to. List as
  `domains` only what nobody else can have a name under (the test refuses those it knows), and no host
  where the address alone chooses someone else's tools.
- **The shared pieces** of Customize's pages are each a file with its own CSS: `CustomizeHeader`
  (with `SearchBox`), `ItemRow` (with `ItemGroup`, `ItemGrid`, `NothingFound`, `ItemsLoading`),
  `BrandTile`, `StateDot`, `DetailDrawer` (with `DrawerSection`), `FactsList` and `NoticeCard`. What a
  drawer or a dialog of theirs started may end after it closed: it asks `useStillOpen` before it
  changes the address or leaves for a sign-in.
- **An install shows everything first** (`PluginDialog`, a native modal
  dialog drawn as New factory's, its head and foot fixed and its body
  scrolled): its facts (what it brings, its version, its folder at its commit),
  a notice of who is trusted (the repository that lists it, `trustWords`, amber only where agents
  get something, which speaks of
  instructions only where agents get files, `agentsGet`, with the API's words
  for a plugin whose files are in another repository, since nobody
  checked that its commit is on a branch there), then each plugin that would
  be installed, the one asked for and then each it needs, as a block of its
  own with its facts and its folder at its commit. Each block lists **every
  file agents would get** (`Given` in `PluginGiven.tsx`): a sentence says how
  many files and how much text, or why there are none, then each skill's files
  and the shared ones in groups that fold, each file by its whole path, opening
  in Source. The MCP servers it names that can be connected (`connectableServers`)
  are listed under them, and never among the skills and servers agents don't get, which fold under that name: a
  plugin that brings only servers says so, and "Agents get nothing" is said of one that gives
  neither, the same plugins whose Install, and whose Update, is not the main button (`givesNothing`). What is needed
  and would not come is last. What the list holds is the API's `carried`, whole,
  and nothing of this app decides what is in it. A long text is drawn from its
  start with Show all (`shownAtFirst`).
- **An update lists what it changes first, open** (`Changes`): what names and
  describes the plugin, each skill with what agents are told of it, and every
  file changed (the old text beside the new, the lines that differ marked),
  added and removed, then the skills and MCP servers that change, and in one line
  that its subagents, commands or hooks do (`otherChangesWords`). How it stands against what was approved is decided once,
  by `updateStanding` (`domain/pluginUpdate.ts`), for the whole dialog. "Nothing
  agents get changes" shows only for `same`: the API says `unchanged`, the
  before is known, every list came and is empty, and agents get something from
  the plugin, installed and updated. Anything missing or not known stands as
  `new`: its reason, and every file open as new.
- **An approval is exactly what was shown** (`approvalOf`): each plugin's
  commit and the digest of what agents get of it. A 409 `plugin_moved` reads
  the preview again and says what moved (`movesBetween`, `previewMovedWords`),
  and nothing was installed; a 409 `plugin_not_read`, then or of that preview, has it read from
  GitHub again, with what was shown, and Install, gone until it is. What an installed plugin gives agents is the
  API's `given`, read in one place (`installedGiven`): `nothing` is said
  plainly, `refused` with why, and `not_approved`, `missing` or a word this
  build does not know with Review and update, which approves it again at the
  same commit too; the first two offer an update only when there is one. A
  repository GitHub
  would not show says why with what would fix it: connect GitHub, or have the
  connection cover it, linked to Settings › Connections' GitHub page, which
  closes the dialog on the way.
- **Skills** (`SkillsPage.tsx`) lists the skills every installed plugin brought,
  each row naming its plugin (a link), with a search from eight rows. A row says
  "Given to agents" or "Only a person can run this", and opens on its text, read
  then, once per plugin (`usePluginTexts`). An empty list says what would fill
  it, with a link to Plugins. The plugins' MCP servers are on MCPs, in its
  Available.
- **A plugin's text is someone else's.** It is shown as text, never run, never
  logged. On a row, a name, a description or an address is
  one line (`oneLine`) with every character a person cannot see written out
  (`[U+202E]`, `writeOutUnseen`), never dropped. A file is read in
  `CodeReader` (CodeMirror, read only), which marks each such character
  (`highlightSpecialChars` with `UNSEEN_SPECIAL_CHARS`) and says "This text
  holds characters you cannot see." over a text with tag characters or
  bidirectional controls (`holdsDeceiving`). A preview's texts open in Source,
  whatever this browser keeps; read only, the rendered view hides nothing but
  Markdown's own marks (`isMarksOnly`): every link and image is as written,
  its target and title with it, and so are HTML comments and a fence's words. No regular expression is built from
  a plugin's text: a placeholder address is matched by a scan of its fixed
  pieces (`pluginAddress.ts`), with the parts and the length capped.
- **A limit for reading GitHub is said in the API's words.** Should a 503
  `github_rate_limited` come, with `message` and `resetsAt`, the page shows
  `message` as text on one line (`rateLimitWords`) and holds Try again, Find plugins,
  Sync now, Install and Update until `resetsAt` passes (`limitedUntil`,
  `useLimited`).
- **Every read keeps what it showed** (`useReading`, `domain/reading.ts`): a
  quiet read after a change that found Consola Cloud not answering marks the
  page stale with Try again rather than emptying it, and only the latest read
  asked is shown. Each page has its loading shape, its failure with Try again,
  and its empty words.

Its classes are `plugins-*`, in `ui/Plugins.css`, beside Connections' lists,
the MCPs page's head and Settings' buttons and chips, which it reuses.

## Members and invites

Settings → Members (`#/settings/members`, an entry of `SETTINGS_PAGES` before
Teams: `ui/MembersPage.tsx`, the form in `ui/InviteForm.tsx`) shows who is in
the workspace, their roles and the invites waiting, which live in the API
(`apps/cloud-api/AGENTS.md`). The API is the authority on every rule, so the
page never reads a role to decide what to show: `canInvite` shows Invite
people and the pending invites, each member's `actions` (`roles`, `remove`,
`leave`) show the role menu, Remove and Leave, and an invite's `canManage`
shows Resend, Copy new link and Revoke. `domain/members.ts` holds the types and
`domain/memberMessages.ts` says every answer; every call goes through
`membersService` (`services/members.ts`) and `workspaceCalls`, so a page another
tab has switched away from changes nothing. Its classes are `members-*`, in
`ui/MembersPage.css`.

- **Confirmations are in place.** Remove, Leave and a new link ask on the
  member's or invite's own row (`members-confirm`), not in a dialog, so the
  page keeps one layer; nothing is sent before the person confirms.
- **The invite form sends one request per address.** It splits what was typed
  or pasted (`splitAddresses`: commas, semicolons and whitespace, repeats
  ignored case-insensitively) and sends each address on its own, so every
  address has its own answer and link, listed after the send. It stops at the
  first refusal that is about the person and not the address (`limit`,
  `not-allowed`, a switch, signed out, unavailable), since the rest would say
  the same, and leaves what did not go through in the field to fix and send
  again. An email that did not go is said, with the link to copy by hand.
- **Every change loads the page again**, so it shows what the API holds.

### The invite page

An invite's link is the hash `#/invite/<token>`
(`inviteAddress.ts`: `currentInviteToken`, `onInviteChange`, `leaveInvite`;
`inviteTokenOfHash` and `hashOfInvite` in `domain/invites.ts`). `App.tsx` shows
`ui/InvitePage.tsx` in the narrow column whoever is signed in, and before the
Slack link and the dashboard: a person who follows an invite is mid-way
through joining, so nothing else may take the page, and a signed-out one must
not meet the sign-in card without knowing why. What it shows is
`invitePageView`'s, a pure function of who is signed in and the preview
(`previewInvitation`, which masks the address and says whether the invite is
`forYou`).

- **Signed out, it signs in back to the invite**, every way the API offers
  (`SignInMethods` in the invite's card, with `returnTo`), as the Slack link
  does.
- **An invite for another account** says which account is signed in and offers
  "Sign in with another account" (`signInWithAnotherAccount`: it signs out
  and the page reloads, offering every way to sign in again). Join is not offered, since the API would
  refuse it.
- **Join loads the page's data before leaving the invite** (`onJoined`, then
  `leaveInvite`), so the dashboard opens on the joined workspace and a new
  account never sees the create form in between. Leaving replaces the entry,
  so back does not return to a finished invite.
- **Invites in the person's own list** (`loadMyInvitations`) show in the
  rail's menu (`WorkspaceAccountMenu`) and the narrow page's workspace menu
  (`WorkspaceSwitcher`), each with Join and Decline, and, on
  the narrow page, in `InvitesCard`, which shows even when the person is in no
  workspace. Both answer through `useInviteAnswers`, which loads the page
  again, because a join made the joined workspace the session's active one.

### Removal

A person removed from the workspace they are looking at learns it from the
API: a call answers 403 `not_a_member`. `workspaceCalls` and `loadConnections`
report it (`services/removal.ts`: `reportRemoved`, `onRemoved`) as well as
answering `switched`, and `App` decides what to do with `removalOf`
(`domain/removal.ts`): say "You’re no longer in <workspace>.", then move to
another workspace the person is in, or to the create page. It is an event the
services report, not something each page checks, so any page's call can end
in it. Only 403 `not_a_member` counts: a 409 `workspace_switched` means
another tab changed the session's workspace, which says nothing about
membership, and a report for a workspace that is no longer the active one is
stale and decides nothing. The server does not move a removed person's
session, so the page does.

## Adding a feature

1. A rule, a sentence or a type goes in `domain`.
2. A call to the API, to Better Auth or to the page's address goes in
   `services`, and answers in domain types. A call to the API goes through
   `createApi`'s client, never `fetch`. A route the API has just gained
   reaches the client once `pnpm --filter @consola/cloud-web api:generate`
   rewrites `domain/apiContract.ts`; a type it answers in is taken from
   there, never written by hand. A call about what a workspace holds goes
   through `workspaceCalls`, which names the workspace the page shows and reads
   the caller's refusals (see "What a workspace holds"); the service is given
   the workspace, and never finds it itself. Another API would get its own
   generated file and its own client the same way.
3. A new screen is a component in `ui`, mounted from `ui/App.tsx`; a new page
   of the workspace is a section (`ui/sections.tsx`, above). It calls the
   services it needs and passes what they return down as props. A React hook
   goes in `ui` too, beside the screen that uses it, because `services` refuse
   `react`.
4. Only `main.tsx` mounts the app. Nothing else does.

## Tests

A test sits beside its module and is named after it (`api.ts`, `api.test.ts`).
They run in Node, so no test touches a DOM: a service takes the API's client
as an argument (`loadMe(createApi({ fetch, baseUrl }))`, with an absolute
`baseUrl`, since Node has no page to resolve `/api` against), or, when it
names the workspace, where to send from (`createTeamsService({ fetch,
baseUrl })`, `loadConnections(workspace, { fetch, baseUrl })`), so the test
sees the header it sends. One stand-in `fetch` answers every route the
service calls. `signInRedirect.test.ts` stands in for `window` just for the
test. `sessionChat.test.ts` also opens a chat for real, over Node's own
`WebSocket`, `fetch` and `crypto`, at addresses the client refuses (plain
`http:` off loopback, another session's gateway address: blocked, no pass
asked) or cannot reach (retrying), and an ended session's chat against a
stand-in API whose record route answers a sealed record spelled out in the
wire's JSON (a short thread's stored events, as the runner's stand-in record
holds them), or `none`, `copying`, `unreadable` or a refusal: a live chat
told the session ended lets its host go, asks no pass again and switches to
the record, and tries the host no more past the backoff it would have retried
after (a stand-in host on loopback that answers 503 counts each attempt's
descriptor read), and one opened from the record alone asks no pass at all; a chat
against a real host is the cloud
session end-to-end test's (`packages/cloud-session-e2e`), which drives
`conversation-client` as these services do. `ui/composerDrafts.test.ts`
and `ui/factorySessionDrafts.test.ts` read the drafts' stores, with no React,
and `ui/factorySessionStarts.test.ts` the starts' store, with a stand-in start
and address bar; `ui/chatFacts.test.ts` reads a chat's view as the info panel
is told it (a host's listed models, cut to what is read), `threadFacts.test.ts`
a thread's projection, in the shapes real agent runs' records hold, and
`domain/runFacts.test.ts` every row the panel says, while a run starts, runs,
ends, never ran or lost its conversation; `ui/markdownRendered.test.ts` reads
the rendered view's decorations from an editor state, with no view, a
read-only state's included;
`sandboxLinks.test.ts` (the service's and the domain's) reads each answer
strictly, an address on the page's host, `javascript:` or with credentials
refused, the link page's states and when links are read;
`oldChatLeftovers.test.ts` sweeps stand-in stores;
`build/thirdPartyNotices.test.ts` writes the notices of package folders it
makes, and fails as the build does on each kind of missing licence. Screens
are checked by running the app (`pnpm dev:cloud`).
