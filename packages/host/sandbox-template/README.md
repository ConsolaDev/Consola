# The `consola-session` sandbox template

The sandbox a Consola cloud session runs in. A runner (`consola-runner`,
`packages/runner/AGENTS.md`) makes one per session, from this template, on
Consola's own E2B account, and runs its start script there.
People never see E2B.

The template and the host's bundle in it are Consola's alone. The bundle holds
the Claude Agent SDK, a closed-source SDK, inline, which only Consola's own
deployments may do (the desktop installer carries the SDK beside the machine
host's bundle, as a dependency, instead), so neither is ever published, shared
or released (root `AGENTS.md`, "Licensing").

## What it holds

| Program | Version | From |
| --- | --- | --- |
| Node | 26.13.1 | nodejs.org's `linux-x64` build, checked against its SHA-256, unpacked whole |
| git | the base image's distribution's | `apt` |
| GitHub's CLI (`gh`) | 2.105.0 | its `linux_amd64` release, checked against its SHA-256, in `/usr/local/lib/gh/`, behind a wrapper at `/usr/local/bin/gh` |
| Claude Code (`claude`) | 2.1.330 | npm, `@anthropic-ai/claude-code` |
| Codex (`codex`) | 0.171.0 | npm, `@openai/codex` |
| `@ff-labs/fff-node`, with `@ff-labs/fff-bin-linux-x64-gnu` | 0.11.0 | npm, in `/opt/consola/node_modules`, with t3's patch |
| `ffi-rs`, with `@yuuang/ffi-rs-linux-x64-gnu` | 1.3.2 | npm, in `/opt/consola/node_modules` |

- **The host**, `/opt/consola/consola-host.mjs`, and Claude's history worker
  beside it, `/opt/consola/claude-history-worker.mjs` (from
  `@consola/harness-claude`), which Claude's adapter runs as a process of its
  own to read a conversation it resumes. Both
  are ESM files of the session host's bundle, `dist/session/`, from
  `pnpm --filter @consola/host bundle` (`scripts/bundle.ts`, built from the
  session host's own entry, `src/session/main.ts`, so it holds no other
  program's code), each holding all it runs but Node's own modules and two packages t3 requires
  at run time from beside it: `@ff-labs/fff-node` (t3's workspace file search,
  which the host loads as it starts) and `ffi-rs` (its native bridge). Both
  are installed here, at the versions the workspace runs the bundle with, and
  fff-node gets the patch pnpm gives it in the workspace
  (`patches/@ff-labs__fff-node@0.11.0.patch`: its async search methods, and its
  CommonJS entry pointed at them), applied with `git apply`.
- **The start script**, `consola-session-start` (on the `PATH`), which the
  runner runs (below), **the finish script**, `consola-session-finish` beside
  it, which the runner runs before it stops the sandbox (below), and **the
  follow script**, `consola-session-follow`, which a runner that takes a
  session over runs (below).
- **The `gh` wrapper**, `/usr/local/bin/gh`, over the real `gh` in
  `/usr/local/lib/gh/gh` (below).
- **`/workspace`**, the session's folder, owned by `user`, the user E2B runs
  commands as.

Every program is in `/usr/local/bin`, which the template's `PATH` names first:
E2B runs commands with no login shell, so a profile's `PATH` is never read.
`DISABLE_AUTOUPDATER=1` keeps Claude Code at its version. The base image
(`e2bdev/base:latest`) is E2B's, and git is whatever its distribution's `apt`
has as the template is built: the build's log prints every version (its last
`RUN`).

Node is unpacked whole into `/usr/local`, so its `LICENSE` and the licence
notices inside the packages npm bundles (`lib/node_modules/npm/node_modules`)
stay in the image. The base image has a Node of its own there (20.9.0, with
npm 10, corepack and yarn), which is removed first: unpacked over it, Node 26
would leave npm 10's files among npm 11's, and that npm fails to start
(`Class extends value undefined is not a constructor or null`).

Claude Code's npm package starts as a placeholder `claude`; its postinstall
copies the native build for the platform over it. Node 26's npm runs no install
script it is not told to allow, so the install names it
(`--allow-scripts=@anthropic-ai/claude-code`), and only it.

It writes no t3 settings (`settings.json` in the host's state folder): a
provider's launch arguments there would override the host's approval mode
(`AGENTS.md`, "The host never moves a thread's access mode"). The host keeps its
state in a temporary folder of its own.

### Claude Code's version

Claude Code is 2.1.330, while the Agent SDK the bundle holds (0.3.321) names
2.1.321 (its `claudeCodeVersion`): the CLI its own native build would have
been, which the workspace drops. The host always gives the SDK the path of the
template's `claude` (`pathToClaudeCodeExecutable`), so 2.1.330 is what runs. It
is the version Consola's desktop drives the same CLI on (its stream-json
fixtures and `apps/desktop/scripts/claude-steps-canary.mjs` were recorded on
it), and it is at or above every `minVersion` t3's model manifest asks of
Claude Code (2.1.321 at most). `bundle.test.ts` fails should the template's
version fall below the SDK's or the manifest's. Move it once the desktop's
canary passes on the new version.

## The start script

`consola-session-start` reads the variables the runner gives a sandbox
(`sandboxEnvFor`) and:

1. clones `https://github.com/$CONSOLA_REPOSITORY.git` into `/workspace/repo`.
   git asks a credential helper for github.com, which answers with the first
   line, trimmed, of the file `$CONSOLA_GIT_TOKEN_FILE` names when that is
   readable and not empty, read afresh at every call, else with `$GIT_TOKEN`
   as the environment holds it, else with nothing. The token is never in the
   URL (where it would reach the process list, `.git/config` and git's error
   text) or on a command line; it reaches git on the helper's stdout alone.
   Every runner of the shared pool gives the file for a session on a
   repository, never `GIT_TOKEN` (which only an earlier runner gave): it
   writes the session's token to one file, `/workspace/.consola/git-token`,
   before the script runs, and replaces it (through a temporary file and `mv`)
   before its hour runs out, since a running process cannot see its
   environment change. The agent can read that file, as it can read the
   environment. The repository keeps that helper (no other is asked), and
   `user.name` `Consola session`, `user.email` `session@consola.invalid`.
2. On a failed clone, prints one line on stdout, `{"type":"exit","reason":"clone-failed","message":"…"}`,
   git's words with the token (the file's and `$GIT_TOKEN`, each as it is and URL-encoded) taken out, and exits
   1. The runner says the session `failed` with that message.
   For an agent run on a commit (`CONSOLA_CHECKOUT_REF`, `CONSOLA_CHECKOUT_SHA`),
   it then fetches that ref through the same helper and checks the commit out
   detached; anything but `HEAD` at that commit prints the same one line.

   A session with no repository (an agent run of a factory that names none)
   has no `CONSOLA_REPOSITORY`, and no git token either: the script clones
   nothing, configures no repository and makes `/workspace/repo` empty, where
   the host works. A commit to check out needs a repository: with
   `CONSOLA_CHECKOUT_REF` and no repository, it says so on stderr and exits 1.
3. Makes `/workspace/.consola` `0700`, every time (the runner may have made
   it already, at `0755`, for `agent-run.json`): the host refuses a socket
   folder others may open (`--follow-socket`, step 6). Then writes
   `$CONSOLA_PASS_PUBLIC_KEY` to `/workspace/.consola/pass-public-key.pem`.
4. For a Codex session, signs Codex in: `codex login --with-api-key`, the key
   from `$OPENAI_API_KEY` on stdin. Codex reads no API key from its
   environment (its documentation: "Pipe the key to `codex login` through
   stdin"); Claude Code reads `ANTHROPIC_API_KEY` from its own. A failed sign-in
   says so on stderr and exits 1.
5. Writes its pid to `/workspace/.consola/host.pid` (`exec` keeps it, so it is
   the host's), for the finish script.
6. Becomes the host: `exec node /opt/consola/consola-host.mjs session
   --session-id … --harness … --cwd /workspace/repo --bind 0.0.0.0 --port 7420
   --pass-public-key /workspace/.consola/pass-public-key.pem --idle-minutes
   ${CONSOLA_SESSION_IDLE_MINUTES:-10} --follow-socket
   /workspace/.consola/host.sock`, and for an agent run `--agent-run
   "$CONSOLA_AGENT_RUN"` (the run the runner wrote at
   `/workspace/.consola/agent-run.json`, its factory files under
   `/workspace/factory`). Its first stdout line is `ready`
   (stderr carries the folder warning first). An agent run's sandbox with a
   repository also has `CONSOLA_GH_TOKEN_FILE`, the same file, which `gh`
   reads through the wrapper (below).

Stdout is the runner's: the script prints nothing else there. Its tests are
`src/session/bundle.test.ts`.

The token files (`CONSOLA_GIT_TOKEN_FILE`, `CONSOLA_GH_TOKEN_FILE`) need a
template built from this folder: one built before reads neither (its helper
answers from `$GIT_TOKEN` alone, and its `gh` is GitHub's own, which reads
`GH_TOKEN` alone), so a session there clones no private repository, pushes
nothing and has `gh` signed out. Every runner gives the token files now, so the
person rebuilds the template ("Building it", below) before a runner of the pool
starts a session on it, and again before one takes sessions over (PR H).

## The finish script

`consola-session-finish` is what the runner runs in the sandbox to ask the
session's host to finish before it stops the sandbox
(`packages/runner/AGENTS.md`, "Copying a session's record out"). E2B's stop
destroys the sandbox at once, so a host stopped that way never prints its
record's `record-done`, and its record seals `unfinished`. The script sends the
pid in `/workspace/.consola/host.pid` SIGTERM, on which the host prints
`record-done` and stops, and exits 0. With no pid file (the host is not running
yet, or the clone failed), or a pid that is no positive whole number (`0` would
signal its own process group) or no process, it signals nothing and exits 1, and the runner stops the sandbox at once. A template built
before it has no such script (the runner's command exits 127), and every stop
there seals `unfinished`, as before: rebuild the template. Its tests are in
`src/session/bundle.test.ts` too.

## The follow script

`consola-session-follow` is what a runner that takes a session over runs in
the sandbox: `exec node /opt/consola/consola-host.mjs follow --socket
/workspace/.consola/host.sock`, the host's `follow` command
(`packages/host/AGENTS.md`, "Following the session again"). It copies the
lines the host prints, from the point `CONSOLA_FOLLOW_FROM` names, to its
stdout (the runner's), exits 0 when the socket closes after the host sent
lines, and 1 when nothing listens or the host closes the socket before sending
anything (a request it refused, or a session ending). A template built before
it has no such script (the runner's command
exits 127) and cannot be taken over: its sessions are sealed instead, as
before. Rebuild the template (`pnpm --filter @consola/host template:build`,
below) before a runner of the pool, which gives the token files, starts a
session on it, and before one takes sessions over on E2B (PR H): that is the
person's step. The id recorded below is the last build's, and stays as it is
until then.

## The `gh` wrapper

GitHub's CLI reads `GH_TOKEN` from its environment, which a running process
cannot see change. The template installs `gh` under `/usr/local/lib/gh/` and a
wrapper at `/usr/local/bin/gh`: when `GH_TOKEN` is unset or empty and
`$CONSOLA_GH_TOKEN_FILE` names a readable file, it exports `GH_TOKEN` from that
file's first line, trimmed, for that call alone, then `exec`s
`/usr/local/lib/gh/gh` with the same arguments; otherwise it runs it unchanged.
The token is never an argument. Only an agent run's sandbox gets
`CONSOLA_GH_TOKEN_FILE`.

A runner gives `CONSOLA_GH_TOKEN_FILE` instead of `GH_TOKEN`, never both: the
wrapper takes a `GH_TOKEN` that is set over the file, and that token goes stale
after its hour. Giving `GIT_TOKEN` beside `CONSOLA_GIT_TOKEN_FILE` does no
harm: the credential helper reads the file first.

## Building it

On Consola's E2B account, under the name the runner creates sandboxes from
(`SESSION_TEMPLATE`, `consola-session`). Building again replaces it. To build
another one beside it (a branch's own), set `CONSOLA_SESSION_TEMPLATE`
(`consola-session-<branch>`, say) for the build and for the runner that should
use it. From the repository root:

```bash
pnpm exec turbo run build --filter=@consola/host^...   # the host's dependencies
pnpm --filter @consola/host template:build
```

`template:build` bundles the session host, stages this folder in
`packages/host/dist/sandbox-template/` (its Dockerfile, its three scripts and
the `gh` wrapper) with the two bundled files and the fff-node patch, and builds it with `@consola/sandbox/e2b`'s builder
(`scripts/build-template.ts`). The key is
`E2B_API_KEY`, from the environment, or else from `packages/sandbox/.env`; it is
never an argument and never printed. The build prints the template's id.

**Template id:** `hklvun2u4kalsi5no0ym`, last built 2026-11-27 from main at
`0f9b14e3` (build `8e4ad154-aa52-464d-b269-9aead66f19e1`). It runs agent runs
and sessions with no repository, so it is the one template every runner uses.
Record the id the build prints here, and only the id.
`consola-session-orchestrator` and `consola-session-foreman`, which agent runs
used before they reached main, were deleted on 2026-11-27.

## The sandbox's lifetime

The runner leases each sandbox for ten minutes at a time and renews the lease
every three while it holds the session (`keepAlive`), at a fixed rate whatever
each renewal takes, never past the session's lifetime cap
(`--max-session-minutes`), so a runner that dies leaves no sandbox running for
more than ten minutes, and E2B stops one at the cap even should the runner's
own stop fail. The runner stops the sandbox itself 30 seconds before the cap,
so a session that reaches it ends `stopped`, never as a sandbox E2B ended.
E2B's plan also bounds how long a sandbox may run; a session cannot outlast it,
whatever the cap says.
