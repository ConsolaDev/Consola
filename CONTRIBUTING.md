# Contributing to Consola

Thanks for helping. This page says what a pull request needs to be reviewed.
How to install, run and test the repository is in [AGENTS.md](AGENTS.md),
under "Commands". AGENTS.md also maps the code, and each app or package with
rules of its own has an AGENTS.md beside it. Read the one for the code you
change.

## The CLA

You sign the [Contributor License Agreement](CLA.md) once, by commenting on
your first pull request with the sentence the CLA bot asks for. It then
covers everything you contribute. You keep your copyright and grant the
project a licence, which lets it change or add licences later.

If you contribute as part of your job, your employer may own what you write.
Make sure they allow it before you sign: that is section 4 of the CLA.

## Licences

Consola is AGPL-3.0-only ([LICENSE](LICENSE)), with one added permission
([LICENSE-EXCEPTION](LICENSE-EXCEPTION)). The packages other people build
against are MIT, each with its own `LICENSE`. Every `package.json` names its
licence, and your change takes the licence of the package it is in. A new
dependency must be AGPL-compatible: CI checks every one. AGENTS.md,
"Licensing", has the rest.

## One problem per pull request

A pull request solves one problem. A fix and the refactor it suggests are two
pull requests.

## The description

The [pull request template](.github/pull_request_template.md) asks for:

- **What and why**: the problem, and what the change does about it.
- **Verification**: what you ran or did, and what you saw. "Tests pass" on
  its own is not evidence. Say what you could not check.
- **Screenshots**, when something on screen changes: before and after, in
  the light and dark themes, and a short video when something moves. Drag
  them into the description; never commit them. If you changed UI files but
  nothing on screen changed, write "No visual change".
- **The `Agent:` line**, last: the model and harness that wrote the code, as
  in `Agent: Claude Opus 5.5 in Claude Code`, or `Agent: none`.

## Agents

Agents are welcome: Consola is built with them. Name the one you used on the
`Agent:` line. You are responsible for every line you submit, whoever typed
it. Read it, run it, and be ready to answer questions about it. If an agent
writes the description, check that it filled in the template and that it
says what really happened.

## Your first pull request

- Until your first pull request merges, its checks wait for a maintainer to
  let them run. GitHub asks this of every new contributor.
- The CLA check stays red until you sign.
- The PR evidence check reads the description and lists what is missing from
  it. Edit the description and it runs again.
- Then a maintainer reviews it.
