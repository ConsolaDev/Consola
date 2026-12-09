import type { ChatAttachment, RunId, RuntimeMode } from '@consola/conversation';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  ConversationComposer,
  ConversationDropArea,
  ConversationTimeline,
  ModelPicker,
  SubagentStage,
  worktreeSetupFailure,
  worktreeSetupShown,
} from '@consola/conversation-ui';
import type {
  ComposerMenusSource,
  ComposerWorktreeSetup,
  ModelPickerProps,
} from '@consola/conversation-ui';
import '@consola/conversation-ui/styles.css';
import { CONVERSATION_IMAGE_ORIGINS } from '../../../shared/machineConversation';
import type { TabFacts } from '../../sidePanel/tabKinds';
import { conversationBridge } from '../../services/conversationBridge';
import { showConversation } from '../../services/conversationRegistry';
import { preferencesBridge } from '../../services/preferencesBridge';
import { conversationKey, sessionConversationFor } from '../../services/sessionConversation';
import type {
  ConversationAccess,
  SessionConversation,
  SessionConversationView,
} from '../../services/sessionConversation';
import { useModelFavouritesStore } from '../../stores/modelFavouritesStore';
import { useNewSessionPicksStore } from '../../stores/newSessionPicksStore';
import { useCheckout, useCheckoutStore } from '../../stores/checkoutStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { isMac } from '../../utils/platform';
import { swallowHeldKeyRepeats } from '../SidePanel/keyboardAfterClose';
import { appHostOf } from './appHost';
import {
  checkoutFor,
  checkoutReadFailed,
  checkoutReadStarted,
  keepCheckoutOptions,
  useHeldCheckout,
} from './checkoutChoice';
import { useComposerDraft, useQuestionDrafts } from './composerDrafts';
import { conversationLinkHandler, conversationLinkMenu } from './conversationLinks';
import { FolderQuestion } from './FolderQuestion';
import { rememberedSelection, useModelPick } from './modelPicks';
import { sendAgain } from './sendAgain';
import { OpenSubagentView } from './OpenSubagent';
import { useSessionFolder } from './sessionFolder';
import type { SessionFolder } from './sessionFolder';
import { startSideChatIn } from './sideChatStart';
import { useConversationSignIn } from './signIn';
import { useComposerUsageLimit } from './usageLimit';

/** What the stage calls the conversation itself, beside its subagents' threads. */
const THE_CONVERSATION = 'conversation';

/** What the pane says above the conversation when the host refused its thread. */
export const THREAD_REFUSED_WORDS = 'The conversation could not be followed.';

/**
 * A session's conversation on the machine host (42.39, CON-207): `@consola/conversation-ui`'s
 * timeline and composer, drawn from the conversation the window holds for the session
 * (`services/sessionConversation.ts`), which outlives this view. Mounting it takes the keyboard
 * into the composer, as a session's terminal takes it on mount; nothing else here does.
 * Before the conversation opens, the host may ask about the session's folder: the question takes
 * the pane until the person answers it. A session main will not open here says why, with Try
 * again: a refusal may not last (a worktree that could not be rebuilt, a folder not there yet),
 * so the pane shown again asks again too, as a terminal's pane launches again.
 *
 * An MCP app is drawn in its tool's place (42.43, CON-211) from the document main serves on its
 * own scheme, to an address main makes for this window and session (`appHostOf`); the frame is
 * `@consola/conversation-ui`'s, sandboxed, at an opaque origin, with messages taken only from its
 * own window. A link an app asks to open opens in the person's default browser, only from a click
 * in the app. Nothing here listens to the page's messages: a frame can post to the window.
 *
 * A plain click on a web link in the conversation opens in the session's Browser tab once the
 * person chose Consola in Settings › Browser › "Open links in" (`conversationLinkHandler`), as a
 * terminal's links do; otherwise, and for a click with ⌘, Ctrl, Shift or Alt, in their default
 * browser. A right-click on one, or the menu key or Shift+F10 on it, opens its menu, as t3's chat
 * does (`conversationLinkMenu`): the session's Browser tab or the default browser, whatever "Open
 * links in" says, or a copy of its address. A subagent's timeline does the same.
 *
 * The composer's bottom row holds the model picker (`ModelControls`): the thread's own provider's
 * models as the host lists them (a session keeps its harness), their thinking levels, and beside it
 * the permissions switcher of the thread's access mode. The pick goes with the next message
 * (`modelSelection`) and is remembered for its harness, so a conversation with no messages yet
 * starts on the last one (`modelPicks.ts`); with none, the thread keeps its model. While its panel is open, ⌘1–9 pick
 * there and go no further, so the window's workspace chord (`useKeyboardShortcuts`, on `window`)
 * does not fire too. A change of the access mode goes to the machine host at once
 * (`set-runtime-mode`, which it applies from the next message), and once the host took it main
 * keeps it as the person's choice, which every new conversation opens in (`Preferences`).
 *
 * While the thread's harness is stopped on its usage limit, the composer wears conversation-ui's
 * usage-limit strip (`useComposerUsageLimit`): when the limit resets, as main learned it from the
 * harness's CLI, and Snooze until reset (or Wake now) through main's snoozer, as the terminal's
 * strip offers it.
 *
 * A run that failed because its agent is signed out offers Sign in on its row
 * (`useConversationSignIn`): main runs the CLI's own sign-in for the session's harness, which opens
 * the person's browser, and the row then offers Resend message, which sends that run's message
 * again (`sendAgain`). Nothing is started or sent but on the person's press.
 *
 * `/side` and `/btw` (CON-262) start a side chat of the thread through the conversation
 * (`startSideChat`), in the thread's access mode and on the next message's model, and bring the
 * Side chats tab forward on it in this session's side panel; the keyboard stays in this composer.
 *
 * A subagent's row opens its own thread in the conversation's place (`OpenSubagentView`), where the
 * host serves one. Which are open belongs to the held conversation (`conversationSubagents.ts`), so
 * the pane shown again finds them open. The conversation's timeline and composer are away
 * meanwhile: the draft and a half-filled answer are held apart, and the model picked stays here.
 * Going back opens the timeline where it was left, with the keyboard on the subagent's row. A key
 * held down as either takes the keyboard repeats nothing there. The pane shown again with a
 * subagent open takes the keyboard too, to that subagent's list.
 *
 * The timeline's rows are read over the conversation once they are opened (`view.itemSource`),
 * shorten their paths against the session's own checkout, and open an edited file in the side
 * panel's Changes tab (`useSessionFolder`). Which steps are drawn is the person's setting
 * (`settingsStore.toolCallVisibility`), applied as it changes.
 *
 * Under the composer's box, before the first message, the checkout strip lets the person choose
 * where the conversation works, where main offers worktrees (`conversationBridge.checkoutOptions`):
 * the current checkout, a new worktree from a base (the workspace's setting chooses which is
 * first), or the previous worktree. The choice is held per session while the pane is away
 * (`checkoutChoice.ts`) and goes with the first message; the host prepares the worktree, and the
 * setup card on the box shows its stages, with Cancel and Work in the current checkout, and a
 * failure (read from the thread) with Retry. From the first message on there is no strip: main
 * follows the thread into the worktree, so every git view, the info panel and the sidebar say
 * where it works. Nothing here takes the keyboard.
 */
export default function ConversationPane({ facts }: { facts: TabFacts }) {
  const { id, claudeSessionId, harnessId } = facts.session;
  const folder = useSessionFolder(facts);
  const key = conversationKey({ id, claudeSessionId });
  const conversation = useMemo(
    () => sessionConversationFor({ id, claudeSessionId }),
    [id, claudeSessionId],
  );
  useEffect(() => {
    if (conversation.view().access.kind === 'refused') conversation.retry();
    return showConversation(key);
  }, [key, conversation]);
  return (
    <ConversationView
      key={key}
      sessionId={id}
      sessionName={facts.session.name}
      harnessId={harnessId}
      conversation={conversation}
      folder={folder}
    />
  );
}

function ConversationView({
  sessionId,
  sessionName,
  harnessId,
  conversation,
  folder,
}: {
  sessionId: string;
  sessionName: string;
  harnessId: string;
  conversation: SessionConversation;
  folder: SessionFolder;
}) {
  const view = useSyncExternalStore(conversation.subscribe, conversation.view);
  const subagents = useSyncExternalStore(
    conversation.subagents.subscribe,
    conversation.subagents.view,
  );
  const depth = subagents.path.length;
  const shown = subagents.path.at(-1);
  const viewKey = shown?.threadId ?? THE_CONVERSATION;
  // What is shown as the pane mounts takes the keyboard: its composer, or a subagent's list. What
  // the person goes to from there has it by its own rule (the way back, the row come back to).
  const [firstShown] = useState(viewKey);
  const [moved, setMoved] = useState(false);
  if (viewKey !== firstShown && !moved) setMoved(true);
  // The key whose press moved the keyboard may still be down: its repeats press nothing there.
  const viewBefore = useRef(viewKey);
  useLayoutEffect(() => {
    if (viewBefore.current === viewKey) return;
    viewBefore.current = viewKey;
    swallowHeldKeyRepeats();
  }, [viewKey]);
  // What asked for the keyboard has it once it is drawn.
  const { takesKeyboard } = subagents;
  useEffect(() => {
    if (takesKeyboard) conversation.subagents.shown();
  }, [conversation, takesKeyboard]);
  const { provider } = view;
  const providers = useMemo(() => (provider === null ? [] : [provider]), [provider]);
  const [draft, changeDraft] = useComposerDraft(sessionId);
  const [questionDrafts, changeQuestionDrafts] = useQuestionDrafts(
    sessionId,
    view.conversation?.threadId ?? THE_CONVERSATION,
  );
  // Where the conversation works: main's options, read again as the pane is shown and as the
  // workspace's choice for new conversations changes, and the person's pick, held per session.
  const [heldCheckout, changeCheckout] = useHeldCheckout(sessionId);
  const workspaceCheckout = useWorkspaceStore(
    (store) =>
      store.workspaces.find((workspace) => workspace.sessions.some((each) => each.id === sessionId))
        ?.conversationCheckout,
  );
  const readCheckout = useCallback(() => {
    checkoutReadStarted(sessionId);
    conversationBridge.checkoutOptions(sessionId).then(
      (options) => keepCheckoutOptions(sessionId, options),
      (error: unknown) => {
        // What was read last stays; with nothing read, the strip offers Try again.
        console.error('Could not read where the conversation may work.', error);
        checkoutReadFailed(sessionId);
      },
    );
  }, [sessionId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the workspace's choice is the cue to read again; main reads it, not the body.
  useEffect(() => readCheckout(), [readCheckout, workspaceCheckout]);
  // The folder's branch as the window reads it now (read again as the window regains focus), so
  // the strip never names the branch main read when the pane was first shown.
  const folderCheckout = useCheckout(heldCheckout.options?.folder ?? null);
  const liveBranch =
    folderCheckout === undefined
      ? undefined
      : folderCheckout.kind === 'none'
        ? null
        : (folderCheckout.branch ?? null);
  // The harness stopped on its usage limit, as main learned it from the harness's CLI.
  const usageLimit = useComposerUsageLimit(sessionId);
  const toolCallVisibility = useSettingsStore((state) => state.toolCallVisibility);
  const appHost = useMemo(() => appHostOf(conversation), [conversation]);
  const openLink = useMemo(() => conversationLinkHandler(sessionId), [sessionId]);
  const linkMenu = useMemo(() => conversationLinkMenu(sessionId), [sessionId]);
  const loadLocalImage = useCallback(
    (path: string) => conversationBridge.readImage(sessionId, path),
    [sessionId],
  );
  const threadId = view.conversation?.threadId;
  const loadAttachmentImage = useCallback(
    async (attachment: ChatAttachment) =>
      threadId === undefined ? undefined : conversation.loadAttachmentImage(threadId, attachment),
    [conversation, threadId],
  );
  // The composer's `/`, `$` and `@` menus, over the host (CON-262).
  const providerDriver = view.provider?.driver;
  const menus = useMemo<ComposerMenusSource | undefined>(
    () =>
      providerDriver === undefined
        ? undefined
        : {
            provider: providerDriver,
            catalog: view.composerCatalog,
            checkCatalog: conversation.checkComposerCatalog,
            reloadCatalog: conversation.reloadComposerCatalog,
            searchPaths: conversation.searchComposerPaths,
            freshContext: view.freshContext,
          },
    [conversation, providerDriver, view.composerCatalog, view.freshContext],
  );
  const [picked, setPicked] = useModelPick(sessionId, harnessId);
  const remembered = useNewSessionPicksStore((store) => store.models[harnessId]);
  const { access } = view;
  const state = view.conversation;
  // The person's pick goes with the next message while the thread's provider still offers it;
  // with none, a conversation with no messages yet starts on the model last picked on its harness,
  // and any other keeps its thread's model.
  const started = state?.stream.projection;
  const fresh = started?.runs.length === 0 && started.messages.length === 0;
  const threadModel = view.threadModel;
  const wanted = picked ?? (fresh ? rememberedSelection(threadModel, remembered) : null);
  const modelSelection = wanted === null ? undefined : conversation.modelSelection(wanted);
  // `/side` and `/btw` (CON-262): a side chat on the thread's access mode and the next message's
  // model, shown in this session's Side chats tab once started (the keyboard stays here), even if
  // the person has moved to another session while the host answered (`startSideChatIn`).
  const sideChatsOffered = view.sideChatsOffered;
  const threadMode = view.runtimeMode;
  const sideChat = useMemo<ComposerMenusSource['sideChat']>(
    () => ({
      disabledReason:
        sideChatsOffered === null
          ? 'Side chats are not ready yet. Try again in a moment.'
          : sideChatsOffered
            ? null
            : 'This conversation’s host does not offer side chats.',
      start: async (message) => {
        const started = await startSideChatIn(sessionId, conversation, {
          message,
          runtimeMode: threadMode ?? 'approval-required',
          modelSelection,
        });
        return started.started ? { started: true } : started;
      },
    }),
    [conversation, sessionId, sideChatsOffered, threadMode, modelSelection],
  );
  const composerMenus = useMemo(
    () => (menus === undefined ? undefined : { ...menus, sideChat }),
    [menus, sideChat],
  );

  // A run that failed signed out offers the CLI's own sign-in, and then the message again.
  const projection = state?.stream.projection ?? null;
  const live = state?.phase === 'live';
  const signIn = useConversationSignIn(sessionId, projection, live);
  // The thread's worktree as git reads it, read again as the thread's branch changes: the host
  // renames a new worktree's branch from the first message once it is made, which no window's
  // focus follows, so the info panel's Branch row and the sidebar's line would keep the temporary
  // name.
  const threadWorktree = projection?.thread.worktreePath ?? null;
  const threadBranch = projection?.thread.branch ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the thread's branch is the cue to read the folder again; git reads it, not the body.
  useEffect(() => {
    if (threadWorktree !== null) void useCheckoutStore.getState().load(threadWorktree);
  }, [threadWorktree, threadBranch]);
  const tryAgain = useCallback(
    (runId: RunId) => sendAgain(conversation, runId, modelSelection),
    [conversation, modelSelection],
  );

  // The checkout strip under the box, and the setup card of the worktree a first message waits on.
  const checkout = useMemo(
    () =>
      live
        ? checkoutFor({
            options: heldCheckout.options,
            pick: heldCheckout.pick,
            projection,
            change: changeCheckout,
            workspaceDefault: workspaceCheckout === 'new-worktree' ? 'new-worktree' : 'current',
            readFailed: heldCheckout.readFailed,
            retry: readCheckout,
            liveBranch,
          })
        : null,
    [live, heldCheckout, projection, changeCheckout, workspaceCheckout, readCheckout, liveBranch],
  );
  const setupFailure = useMemo(() => worktreeSetupFailure(projection), [projection]);
  const snapshot = view.worktreeSetup;
  const worktreeSetup = useMemo<ComposerWorktreeSetup | null>(
    () =>
      snapshot === null && setupFailure === null
        ? null
        : { snapshot, failed: setupFailure, act: conversation.worktreeSetupAction },
    [snapshot, setupFailure, conversation],
  );

  if (access.kind === 'question') {
    return (
      <div className="conversation-pane" data-conversation-pane>
        <FolderQuestion
          key={`${access.question.harnessId}:${access.question.cwd}`}
          question={access.question}
          answering={access.answering}
          words={access.words}
          onAnswer={(answer) => void conversation.answerFolder(answer)}
        />
      </div>
    );
  }
  if (access.kind === 'refused') {
    return (
      <div className="conversation-pane" data-conversation-pane>
        <div className="conversation-notice" role="alert">
          <span>{access.words}</span>
          <button type="button" className="conversation-button" onClick={conversation.retry}>
            Try again
          </button>
        </div>
      </div>
    );
  }

  // What the conversation's timeline and a subagent's share.
  const timeline = {
    imageOrigins: CONVERSATION_IMAGE_ORIGINS,
    loadLocalImage,
    skills: view.composerCatalog.skills,
    itemSource: view.itemSource,
    toolCallVisibility,
    providers,
    onOpenSubagent: subagents.offered ? conversation.subagents.open : undefined,
    returnToSubagent: subagents.returnTo ?? undefined,
    onReturned: conversation.subagents.returned,
    onOpenLink: openLink,
    linkMenu,
    ...folder,
  };
  // The pane is the conversation's drop area: files dropped anywhere on it join the composer's
  // draft, and none is left for the window to load. An image's lightbox draws on the dialogs'
  // layer (`--cui-overlay-layer` in `tokens.css`), above a shown page of the in-app browser.
  return (
    <ConversationDropArea className="conversation-pane" data-conversation-pane>
      <AccessLine access={access} onRetry={conversation.retry} />
      {state?.phase === 'live' && state.thread === 'failed' && (
        <div className="conversation-notice" role="alert">
          <span>{THREAD_REFUSED_WORDS}</span>
          <button type="button" className="conversation-button" onClick={conversation.followAgain}>
            Try again
          </button>
        </div>
      )}
      <SubagentStage depth={depth} viewKey={viewKey}>
        {shown === undefined ? (
          <>
            <div className="conversation-pane-timeline">
              <ConversationTimeline
                projection={projection}
                status={state === null ? 'loading' : (state.thread ?? undefined)}
                error={state?.error ?? null}
                loadAttachmentImage={loadAttachmentImage}
                appHost={appHost}
                hideUsageLimitNotice={live && usageLimit !== null}
                hideWorktreeSetup={live && worktreeSetupShown(worktreeSetup) !== null}
                signIn={signIn}
                onTryAgain={live ? tryAgain : undefined}
                {...timeline}
              />
            </div>
            {state && (
              <div className="conversation-pane-composer">
                <ConversationComposer
                  threadId={state.threadId}
                  projection={projection}
                  phase={state.phase}
                  status={state.thread}
                  runCommand={conversation.runCommand}
                  modelSelection={modelSelection}
                  draft={draft}
                  onDraftChange={changeDraft}
                  allowAttachments
                  questionDrafts={questionDrafts}
                  onQuestionDraftsChange={changeQuestionDrafts}
                  autoFocus={!moved || takesKeyboard}
                  keys={isMac ? 'mac' : 'other'}
                  menus={state.phase === 'live' ? composerMenus : undefined}
                  usageLimit={usageLimit}
                  checkout={checkout}
                  worktreeSetup={live ? worktreeSetup : null}
                  controls={
                    state.phase === 'live' ? (
                      <ModelControls
                        view={view}
                        selection={modelSelection ?? view.threadModel}
                        onPick={setPicked}
                        onRuntimeModeChange={(mode) =>
                          changeRuntimeMode(conversation, state.threadId, mode)
                        }
                      />
                    ) : undefined
                  }
                />
              </div>
            )}
          </>
        ) : (
          <OpenSubagentView
            conversation={conversation}
            view={view}
            subagents={subagents}
            shown={shown}
            sessionName={sessionName}
            timeline={{ ...timeline, autoFocus: !moved }}
          />
        )}
      </SubagentStage>
    </ConversationDropArea>
  );
}

/**
 * Changes the thread's access mode on the machine host (`set-runtime-mode`), and once the host
 * took it keeps the mode as the person's choice, which main sends with every new conversation's
 * open. A refusal (a turn under way on Claude, a policy's ceiling) rejects with the host's words,
 * which the switcher says, and keeps nothing.
 */
async function changeRuntimeMode(
  conversation: SessionConversation,
  threadId: NonNullable<SessionConversationView['conversation']>['threadId'],
  mode: RuntimeMode,
): Promise<void> {
  await conversation.runCommand({
    type: 'set-runtime-mode',
    input: { threadId, runtimeMode: mode },
  });
  // The thread took it; a preference that fails to save must not read as the host's refusal.
  preferencesBridge.setConversationRuntimeMode(mode).catch((error: unknown) => {
    console.error('Could not keep the access mode for new conversations.', error);
  });
}

/**
 * The model picker of the composer's bottom row: the thread's own provider's models (a session
 * keeps its harness), the person's favourites (`modelFavouritesStore`) and, beside its chip, the
 * permissions switcher of the thread's access mode, of the modes the provider offers. Nothing
 * until the thread and its provider are known.
 */
function ModelControls({
  view,
  selection,
  onPick,
  onRuntimeModeChange,
}: {
  view: SessionConversationView;
  selection: ModelPickerProps['selection'] | null;
  onPick: (picked: ModelPickerProps['selection']) => void;
  onRuntimeModeChange: (mode: RuntimeMode) => Promise<void>;
}) {
  const favourites = useModelFavouritesStore((store) => store.favourites);
  const setFavourites = useModelFavouritesStore((store) => store.setFavourites);
  const { provider, runtimeMode } = view;
  if (provider === null || selection === null) return null;
  return (
    <ModelPicker
      providers={[provider]}
      selection={selection}
      onSelectionChange={onPick}
      favourites={favourites}
      onFavouritesChange={setFavourites}
      runtimeMode={runtimeMode ?? undefined}
      onRuntimeModeChange={onRuntimeModeChange}
      shortcutModifier={isMac ? '⌘' : 'Ctrl+'}
    />
  );
}

/** What stops the conversation from connecting: nothing while it connects or is up. */
function AccessLine({ access, onRetry }: { access: ConversationAccess; onRetry: () => void }) {
  if (access.kind === 'retrying') {
    return (
      <p className="conversation-notice" role="status">
        {access.words} Trying again&hellip;
      </p>
    );
  }
  if (access.kind === 'blocked') {
    return (
      <div className="conversation-notice" role="alert">
        <span>{access.words}</span>
        <button type="button" className="conversation-button" onClick={onRetry}>
          Try again
        </button>
      </div>
    );
  }
  return null;
}
