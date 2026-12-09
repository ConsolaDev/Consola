# factory-spec

The one definition of a factory's files, read by every runner. Two designs
live here: the steps design (`parseFactory`, `parse.ts` and the modules
beside it), which the desktop's labs-gated automations run on, and the agent
team (`src/team/`), the only kind of factory Consola Cloud keeps. The package
is MIT and does no I/O: callers hand it texts.

## Rules

- **The team module runs in the browser.** cloud-web checks a factory as the
  person types with `checkAgentTeamFiles`, so nothing under `src/team/`
  imports a Node builtin (`templates.test.ts` holds it).
- **Each design reads its own `factory.yml`.** The steps parser
  (`parseFactoryYml`) and the team's reader (`team/factoryYml.ts`) share no
  schema, so the desktop's file and the cloud's change apart. Never make one
  read through the other, and never change what the steps parser accepts for
  the cloud's sake.
- **A run never stops on `factory.yml`.** `parseAgentTeam` takes the settings
  the file gives (`factoryYmlOf`) and leaves every problem with it to
  `checkAgentTeamFiles`, which refuses a save. So a version saved before a
  rule changed, with no `factory.yml` or an old one, runs as it did. A new
  rule goes in the stored check; it goes in what a run reads only if the old
  file's meaning is kept.
- **Defaults are resolved here.** An agent runs on its own `harness:`, else
  `factory.yml`'s `defaults.harness`, else `claude` (`agentHarnessOf`), and a
  run on its first agent's: every agent it dispatches shares its session, so
  runs on that harness whatever its own file names. A model is its harness's,
  so `defaults.model` needs `defaults.harness`: an agent runs on its own
  `model:`, else on `defaults.model` only when the run is on
  `defaults.harness`, else on the harness's default (`agentModelOf`, handed
  the run's harness). For the same reason a template's harness and model join
  a factory's file together, and only when it sets neither
  (`completedFactoryYmlText`). Every other reader of an agent's harness (the
  `mcpServers` check) asks `agentHarnessOf`, never `harness:` alone. The plans
  carry each agent's effective model, so the runner and the host know nothing
  of defaults. An agent's file goes to the sandbox as written: a default is
  never written into it.
- **A model id is the runner protocol's.** A run carries every model its
  files name, and the protocol refuses one outside its rule, so the check of
  an agent's `model:` and of `defaults.model` is that rule
  (`MODEL_ID_PATTERN`, a copy, since this package imports no workspace
  package): change both together, as cloud-api's `factoryModels.test.ts`
  demands.

## `factory.yml`'s versions

The agent team's `factory.yml` is versioned as Dependabot versions its
config: `version` is a required whole number.

- **What bumps it.** A new optional key that no earlier file could hold keeps
  the version. A change that makes a valid file invalid, or makes one mean
  something else (a key made required, a meaning changed, a key dropped),
  bumps it. Requiring `name` and `alias` made version 2.
- **The reader reads every version it ever accepted**, and `upgraded` alone
  turns an older one into the current shape (`FactoryYml`), so nothing past
  the reader sees an older shape. A version 1 file gives a run its `repos`
  and no defaults, as before; it may hold the steps design's keys, which a run
  reads past.
- **The stored check takes only `FACTORY_YML_VERSION`.** An older file's
  issue says how to move it; a newer one's says which versions this Consola
  reads.
- **To bump it**, add the new version's reader and its step in `upgraded`,
  raise `FACTORY_YML_VERSION` and `FACTORY_YML_VERSIONS`, move the templates
  and `newFactoryYmlText` to it, and keep a test that every older file still
  gives a run what it gave before.

## The templates

Each folder under `templates/` ships as data in
`src/team/templates.generated.ts`, and `src/team/templates.ts` makes the
templates of them, a template that takes another's skills naming them there.
Run `pnpm --filter @consola/factory-spec templates:embed` after changing a
file there, and `templates.test.ts` fails while the two differ. Every
template is a whole factory: it passes `checkAgentTeamFiles` with no issue,
and its `factory.yml`, in the current version, names it (its alias
`suggestFactoryAlias`'s for its name) and sets `defaults.harness` and
`defaults.model`, which its orchestrator runs on, so an agent names a
`model:` of its own only when it differs. Every file in a template's folder
is embedded, so `templates/NOTICE.md`, the notice for the files adapted from
Warp's examples, sits outside them.
