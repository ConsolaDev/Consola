import * as fs from 'node:fs';
import * as path from 'node:path';
import { SessionOpenedError } from '@consola/automation-engine';
import { launchFieldsFor } from '../shared/harness';
import type { Harness } from '../shared/harness';
import type { ActionConversation } from '../shared/workItemActions';
import { generateSessionInstanceId, generateUuid } from '../shared/workspace';
import type { NewSessionFields, Session, Workspace } from '../shared/workspace';
import { toolPolicyProblem } from './drivers';
import { openingFor } from './harnessSwitch/handoff';
import { mcpConfigForSession } from './mcp/SessionMcpHost';
import type { RelaunchFields, TerminalService, TerminalServiceOptions } from './TerminalService';

/**
 * Start a session with no renderer involved.
 *
 * The Layer-1 gap, closed: fan-out and conductors need sessions that exist
 * before any pane mounts. The launcher creates the record through the same
 * single writer every window uses, then spawns the PTY headlessly through
 * TerminalManager. A pane that mounts later goes through the ordinary
 * TERMINAL_CREATE path, takes ownership, and repaints from the replay buffer.
 *
 * Order matters and mirrors the spec: record first, spawn second — and the
 * record is rolled back if the session turns out to have nowhere to run,
 * because a tab that fails on every open is worse than no tab.
 */

/** The slice of WorkspaceService this launcher needs. Structural, for tests. */
export interface SessionRecordStore {
  getAll(): Workspace[];
  createSession(workspaceId: string, fields: NewSessionFields): Session | undefined;
  updateSession(
    workspaceId: string,
    sessionId: string,
    updates: Partial<Pick<Session, 'name' | 'hasStarted'>>,
  ): void;
  deleteSession(workspaceId: string, sessionId: string): void;
  replaceConversation(workspaceId: string, sessionId: string, claudeSessionId?: string): Session;
}

/** The slice of HarnessService this launcher needs. */
export interface HarnessRecordStore {
  getAll(): Harness[];
}

/** What the launcher may do to a session's terminal that is already there. */
export type ExistingTerminal = Pick<
  TerminalService,
  | 'queuePrompt'
  | 'startFreshConversation'
  | 'runningUnattended'
  | 'hasClaudeExited'
  | 'restartClaude'
>;

/** The slice of TerminalManager this launcher needs. */
export interface HeadlessTerminalStarter {
  startHeadless(instanceId: string, options: TerminalServiceOptions): void;
  /** Whether a session already has a terminal, live or exited. */
  has(instanceId: string): boolean;
  /** The terminal for a session, if it has one. */
  get(instanceId: string): ExistingTerminal | undefined;
  /** Start an exited terminal again in place, keeping the instance. */
  relaunch(instanceId: string, launch: RelaunchFields): void;
}

/**
 * A new session's record fields, plus how its first launch goes. The extras
 * are delivery-only: they describe one spawn, never the session, and must
 * never reach the record.
 */
export type LaunchSessionFields = NewSessionFields & {
  initialPrompt?: string;
  /** Run the first turn unattended (`TerminalServiceOptions.unattended`). */
  unattended?: boolean;
  /** Start the session as a fork of this conversation. */
  forkFrom?: string;
  /** What is left of its run's budget, for the first unattended turn only (slice 3-B, Call 15). */
  maxBudgetUsd?: number;
};

/** What one spawn of a recorded session is asked to do. */
export type SpawnFields = Pick<
  TerminalServiceOptions,
  | 'resume'
  | 'initialPrompt'
  | 'unattended'
  | 'forkFrom'
  | 'launchNotice'
  | 'turnMaxTurns'
  | 'turnMaxBudgetUsd'
>;

/**
 * Whether a session's unattended turns report (Call 2): an automation
 * step's do. The one rule, for every launch path.
 */
export function reportTurnsFor(session: Pick<Session, 'automation'>): boolean {
  return session.automation?.step !== undefined;
}

/**
 * What every launch takes from a session's record, never from a window:
 * whether its unattended turns report, and its turn cap and its agent's
 * grants, each only when the record has them. No record (a terminal
 * nothing names): nothing reports.
 */
export function recordLaunchFields(
  session: Pick<Session, 'automation' | 'maxTurns' | 'grants'> | undefined,
): Pick<TerminalServiceOptions, 'reportTurns' | 'maxTurns' | 'grants'> {
  if (!session) return { reportTurns: false };
  return {
    reportTurns: reportTurnsFor(session),
    ...(session.maxTurns !== undefined ? { maxTurns: session.maxTurns } : {}),
    ...(session.grants !== undefined ? { grants: session.grants } : {}),
  };
}

/**
 * For an automation's session, what its record says it launches on: its
 * model and its harness's launch fields, every key present so a spread
 * replaces whatever a window sent; {} for any other session. A step's reopen
 * then runs on its agent's harness and model, whatever the window holds.
 */
export function automationRecordLaunch(
  record: Pick<Session, 'automation' | 'model' | 'harnessId'> | undefined,
  harnesses: readonly Harness[],
): Partial<
  Pick<
    TerminalServiceOptions,
    'model' | 'driverId' | 'binaryOverride' | 'configDirOverride' | 'extraArgs'
  >
> {
  if (!record?.automation) return {};
  const fields = launchFieldsFor(harnesses.find((candidate) => candidate.id === record.harnessId));
  return {
    model: record.model,
    driverId: fields.driverId,
    binaryOverride: fields.binaryOverride,
    configDirOverride: fields.configDirOverride,
    extraArgs: fields.extraArgs,
  };
}

/**
 * Makes a session's checkout exist before it spawns: a worktree a cleanup
 * rule removed is rebuilt (`WorktreeRebuilder.ensureCheckout`). Returns a
 * line for the pane, and throws with one when it cannot.
 */
export type PrepareCheckout = (
  workspace: Workspace,
  session: Session,
) => Promise<{ notice?: string }>;

/** A harness record's launch fields; shared with the renderer so both resolve one config directory. */
export { launchFieldsFor };

/**
 * What a step's full-tools continuation asks of its run (slice 3-B Task
 * 20, *A full-tools continuation of a step's session*), set at wiring time.
 */
export interface StepContinuation {
  /** Why the step's session cannot be continued yet (`AutomationService.continuationRefusal`); null when it can. */
  refusal(runId: string, stepId: string): string | null;
  /** The run's checkout as its record names it; null when history has no such run. */
  checkoutOf(
    runId: string,
  ): { kind?: 'item' | 'scope' | 'run-owned'; cwd: string; head?: string } | null;
  /**
   * A worktree of its own for the continuation, at `commit` (the one the
   * step read), made from the person's clone of the session's item; its
   * folder. `WorktreeService.addContinuationWorktree`.
   */
  continuationFolder(workspace: Workspace, source: Session, commit: string): Promise<string>;
}

export class SessionLauncher {
  /**
   * The Consola MCP endpoint every session gets, set at wiring time
   * (ipc-handlers). Optional so unit tests and early boot need no MCP.
   */
  public mcpHost?: { register(session: Pick<Session, 'id'>): Promise<string> };

  /** Set at wiring time; optional so unit tests need no rebuilder. */
  public prepareCheckout?: PrepareCheckout;

  /** Set at wiring time; optional so unit tests need no runner. */
  public continuation?: StepContinuation;

  /**
   * Set at wiring time (`runCheckoutSpawnRefusal`): why nothing may start in
   * a session's folder, a run's own checkout whose git folder changed, or
   * null. Asked by a full-tools continuation before its first spawn, after
   * any rebuild (review NB1, the 3-B code review's F11), as `TERMINAL_CREATE`,
   * `TERMINAL_RESTART` and a shell ask it in main.
   */
  public spawnRefusal?: (session: Pick<Session, 'cwd' | 'agentCwd'>) => string | null;

  constructor(
    private readonly workspaces: SessionRecordStore,
    private readonly harnesses: HarnessRecordStore,
    private readonly terminals: HeadlessTerminalStarter,
  ) {}

  public async launchSession(workspaceId: string, fields: LaunchSessionFields): Promise<Session> {
    const workspace = this.workspaces.getAll().find((candidate) => candidate.id === workspaceId);
    if (!workspace) {
      throw new Error(`Cannot launch a session: no workspace ${workspaceId}`);
    }

    // A session that must be restricted and cannot be is refused before
    // it has a record, rather than at spawn with a tab already open.
    const harness = this.harnesses.getAll().find((candidate) => candidate.id === fields.harnessId);
    const policyProblem = toolPolicyProblem(launchFieldsFor(harness), fields.toolPolicy);
    if (policyProblem) throw new Error(policyProblem);

    // Delivery-only; none of these may reach the record.
    const { initialPrompt, unattended, forkFrom, maxBudgetUsd, ...sessionFields } = fields;
    const session = this.workspaces.createSession(workspaceId, sessionFields);
    if (!session) {
      throw new Error(`Workspace ${workspaceId} refused the session record`);
    }

    // A session runs in its own cwd when it has one (worktrees, fan-out
    // targets) and in its scope's folder otherwise — the home-vs-runs-in
    // split from the spec.
    const cwd = workingFolder(workspace, session);
    if (!cwd) {
      // The record exists but can never spawn. Back the creation out
      // rather than leaving a tab that fails on every open.
      this.workspaces.deleteSession(workspaceId, session.id);
      throw new Error(
        `Session "${session.name}" has no working folder: scope ${session.scopeId} not found and no cwd given`,
      );
    }

    // A folder that is gone is the same failure as a folder that was never
    // named, and it has to be caught here: node-pty enters the directory
    // inside the PTY child, where the failure is silent (see
    // TerminalService.describeCwdProblem). Without this the launch looks
    // like a success, the session dies moments later with a blank pane,
    // and fan-out reports a moved or deleted target as launched.
    if (!fs.existsSync(cwd)) {
      this.workspaces.deleteSession(workspaceId, session.id);
      throw new Error(`Session "${session.name}" has no working folder: ${cwd} does not exist`);
    }

    // First launch of a fresh record; later attaches resume.
    await this.spawn(workspace, session, cwd, harness, {
      resume: false,
      initialPrompt,
      unattended,
      forkFrom,
      ...(maxBudgetUsd !== undefined ? { turnMaxBudgetUsd: maxBudgetUsd } : {}),
    });

    this.workspaces.updateSession(workspaceId, session.id, { hasStarted: true });
    return { ...session, hasStarted: true };
  }

  /**
   * Resume an automation's turn that Consola quit in the middle of: the
   * recorded session, resumed, unattended, with `prompt` as its turn.
   *
   * Only a read-only session — an unattended turn skips the CLI's trust
   * prompt — and only one with no terminal yet: once the person opened it,
   * it is theirs, and a second process on one conversation would fork it.
   * `maxTurns` caps this turn alone (a step's reminder, cut off by the quit);
   * the record's cap stays for every later launch.
   */
  public async resumeUnattended(
    workspaceId: string,
    sessionId: string,
    prompt: string,
    options: { maxTurns?: number } = {},
  ): Promise<void> {
    const workspace = this.workspaces.getAll().find((candidate) => candidate.id === workspaceId);
    const session = workspace?.sessions.find((candidate) => candidate.id === sessionId);
    if (!workspace || !session) throw new Error('Its session was closed.');
    if (session.toolPolicy !== 'read-only') {
      throw new Error('Consola resumes a turn unattended only in a read-only session.');
    }
    const opened = () => {
      if (this.terminals.has(session.instanceId)) throw new SessionOpenedError();
    };
    opened();
    const { cwd, notice } = await this.resolveFolder(workspace, session);
    // Checked again after the await inside: a pane may have mounted meanwhile.
    await this.spawnRecorded(
      workspace,
      session,
      cwd,
      {
        resume: true,
        initialPrompt: prompt,
        unattended: true,
        launchNotice: notice,
        ...(options.maxTurns !== undefined ? { turnMaxTurns: options.maxTurns } : {}),
      },
      opened,
    );
  }

  /**
   * The one reminder turn of an automation's step: its session's turn has
   * ended, and its conversation is resumed once more, unattended, to say
   * what it forgot. Only a session with a policy (read-only, or a write
   * step's, slice 3-B), and only a terminal whose CLI has exited (relaunched in place, so a pane showing it keeps streaming)
   * or none at all (spawned): a CLI still running is the person's, and a
   * second process on one conversation would fork it. It never refreshes
   * the checkout — the step is reviewing that very commit —
   * and cannot go through `resumeUnattended`, which refuses any terminal
   * still in the map, as an exited one is.
   */
  public async relaunchUnattended(
    workspaceId: string,
    sessionId: string,
    prompt: string,
    options: { maxTurns?: number } = {},
  ): Promise<void> {
    const workspace = this.workspaces.getAll().find((candidate) => candidate.id === workspaceId);
    const session = workspace?.sessions.find((candidate) => candidate.id === sessionId);
    if (!workspace || !session) throw new Error('Its session was closed.');
    // Any policy (slice 3-B): a write step is reminded as a read-only one is, under its own policy.
    if (session.toolPolicy === undefined) {
      throw new Error('Consola reminds a step only in a session it started for that step.');
    }
    const opened = () => {
      if (this.terminals.has(session.instanceId)) {
        throw new Error('You opened its session before Consola could remind it.');
      }
    };
    const terminal = this.terminals.get(session.instanceId);
    if (terminal && !terminal.hasClaudeExited()) {
      throw new Error('You opened its session before Consola could remind it.');
    }
    const cwd = workingFolder(workspace, session);
    if (!cwd || !fs.existsSync(cwd)) {
      throw new Error(`Its working folder is gone: ${cwd ?? session.scopeId}.`);
    }
    if (terminal) {
      const harness = this.harnesses
        .getAll()
        .find((candidate) => candidate.id === session.harnessId);
      const policyProblem = toolPolicyProblem(launchFieldsFor(harness), session.toolPolicy);
      if (policyProblem) throw new Error(policyProblem);
      this.terminals.relaunch(session.instanceId, {
        cwd,
        prompt,
        unattended: true,
        ...(options.maxTurns !== undefined ? { maxTurns: options.maxTurns } : {}),
      });
      return;
    }
    // Checked again after the await inside: a pane may have mounted meanwhile.
    await this.spawnRecorded(
      workspace,
      session,
      cwd,
      {
        resume: true,
        initialPrompt: prompt,
        unattended: true,
        // This turn's own cap; the record's stays for every later launch.
        ...(options.maxTurns !== undefined ? { turnMaxTurns: options.maxTurns } : {}),
      },
      opened,
    );
  }

  /**
   * Run `prompt` in a session that already exists, keeping it the same
   * session: one tab per job, however many passes the job takes.
   *
   * 'continue' types the prompt into the current conversation through the
   * guarded queue every prompt uses — it waits for Claude to go quiet and
   * never answers a menu. 'fresh' moves the session onto a new, empty
   * conversation first, so the pass starts with a clean context; harness,
   * model, tool policy, checkout and linked item all stay, because they
   * are the record's and only the conversation id changes.
   *
   * A session with no terminal yet spawns one headless, as opening it
   * would, so an action started from the Inbox runs whether or not its
   * pane is ever shown. An unattended turn is never interrupted or typed
   * into: its automation run is waiting on that process.
   */
  public async runInSession(
    workspaceId: string,
    sessionId: string,
    prompt: string,
    conversation: ActionConversation,
  ): Promise<void> {
    const workspace = this.workspaces.getAll().find((candidate) => candidate.id === workspaceId);
    const session = workspace?.sessions.find((candidate) => candidate.id === sessionId);
    if (!workspace || !session) throw new Error('That session no longer exists.');
    // Its prompt would be typed into a terminal, which a conversation never gets (42.39).
    if (session.onMachineHost) {
      throw new Error(
        "This session's conversation runs on the Mac's machine host; send it the message there.",
      );
    }
    const { cwd, notice } = await this.resolveFolder(workspace, session);

    const live = this.terminals.get(session.instanceId);
    if (live?.runningUnattended()) {
      throw new Error(
        'An automation is still running its turn in this session. Wait for it to finish.',
      );
    }

    if (conversation === 'continue') {
      if (live) {
        // An exited CLI resumes, and the queue holds the prompt until
        // its composer is back.
        if (live.hasClaudeExited()) {
          if (notice) live.restartClaude(cwd, notice);
          else live.restartClaude(cwd);
        }
        live.queuePrompt(prompt);
        return;
      }
      await this.spawnRecorded(workspace, session, cwd, {
        resume: session.hasStarted,
        initialPrompt: prompt,
        launchNotice: notice,
      });
      if (!session.hasStarted) {
        this.workspaces.updateSession(workspaceId, session.id, { hasStarted: true });
      }
      return;
    }

    if (live) {
      // The terminal first: it is what can refuse (a launch already
      // under way), and a refusal must leave the record naming the
      // conversation that is actually running.
      const claudeSessionId = generateUuid();
      live.startFreshConversation(claudeSessionId, prompt);
      this.workspaces.replaceConversation(workspaceId, session.id, claudeSessionId);
      return;
    }
    const replaced = this.workspaces.replaceConversation(workspaceId, session.id);
    await this.spawnRecorded(workspace, replaced, cwd, {
      resume: false,
      initialPrompt: prompt,
      launchNotice: notice,
    });
  }

  /**
   * Continue a read-only conversation as an ordinary session of the
   * person's own: a fork of it, under a new record with no tool policy and
   * no automation. The original keeps its restriction and its provenance —
   * neither is ever lifted in place.
   *
   * The fork stays on the source's harness, because the transcript lives in
   * that harness's config directory and only a CLI reading it can fork it;
   * a driver that cannot fork refuses when the tab starts.
   *
   * A step's session (slice 3-B Task 20): refused while its run is open,
   * since its checkout and its branch are the run's. A step that worked in
   * its run's own checkout continues there. One that read an item's
   * automation checkout continues in a worktree of its own at the commit
   * the step read, forked from its conversation there (canary row 41: a
   * fork works across folders): a full-tools session launched in the
   * automation checkout would keep every later run from moving it.
   */
  public async forkWithFullTools(workspaceId: string, sessionId: string): Promise<Session> {
    const source = this.workspaces
      .getAll()
      .find((candidate) => candidate.id === workspaceId)
      ?.sessions.find((candidate) => candidate.id === sessionId);
    if (!source) throw new Error(`No session ${sessionId} in workspace ${workspaceId}.`);
    if (!source.hasStarted) throw new Error('There is no conversation to continue yet.');
    const workspace = this.workspaces.getAll().find((candidate) => candidate.id === workspaceId);
    const elsewhere = workspace ? await this.continuationCwd(workspace, source) : undefined;
    // The fork runs in the source's folder, which a cleanup rule may have removed.
    if (elsewhere === undefined && workspace && source.removedWorktree) {
      await this.prepareCheckout?.(workspace, source);
    }
    const cwd = elsewhere ?? source.cwd;
    // The folder the fork starts in, as it is now: a run's own checkout whose git folder changed starts nothing.
    const refused = cwd !== undefined ? this.spawnRefusal?.({ cwd }) : null;
    if (refused) throw new Error(refused);
    return this.launchSession(workspaceId, {
      name: `${source.name} (full tools)`,
      workspaceId,
      instanceId: generateSessionInstanceId(workspaceId),
      harnessId: source.harnessId,
      model: source.model,
      scopeId: source.scopeId,
      kind: 'interactive',
      ...(cwd !== undefined ? { cwd } : {}),
      ...(source.groupId !== undefined ? { groupId: source.groupId } : {}),
      ...(source.workItem ? { workItem: source.workItem } : {}),
      ...(source.workItemAction !== undefined ? { workItemAction: source.workItemAction } : {}),
      forkFrom: source.claudeSessionId,
    });
  }

  /**
   * For a step's session, where its continuation runs when that is not its
   * own folder: a worktree of its own when the step read an item's
   * automation checkout. Throws while the step's run is open; undefined to
   * fork in place (any other session, a run's own checkout).
   */
  private async continuationCwd(
    workspace: Workspace,
    source: Session,
  ): Promise<string | undefined> {
    const step = source.automation?.step;
    if (!source.automation || !step || !this.continuation) return undefined;
    const refusal = this.continuation.refusal(source.automation.runId, step.id);
    if (refusal) throw new Error(refusal);
    const checkout = this.continuation.checkoutOf(source.automation.runId);
    if (!checkout || checkout.kind === 'run-owned' || checkout.head === undefined) return undefined;
    if (
      !source.workItem ||
      !source.cwd ||
      path.resolve(source.cwd) !== path.resolve(checkout.cwd)
    ) {
      return undefined;
    }
    return this.continuation.continuationFolder(workspace, source, checkout.head);
  }

  /**
   * Start a session's terminal headless from `session` as given, which
   * may not be the stored record yet: a harness switch starts the target
   * before it writes the record that names it, so a write that fails can
   * stop the terminal and leave nothing behind. `beforeStart` runs after
   * the last await, just before the spawn, for a check that must hold then.
   */
  public async startRecorded(
    workspaceId: string,
    session: Session,
    launch: SpawnFields,
    beforeStart?: () => void,
  ): Promise<void> {
    const workspace = this.workspaces.getAll().find((candidate) => candidate.id === workspaceId);
    if (!workspace) throw new Error(`No workspace ${workspaceId}.`);
    const { cwd, notice } = await this.resolveFolder(workspace, session);
    await this.spawnRecorded(
      workspace,
      session,
      cwd,
      notice ? { ...launch, launchNotice: notice } : launch,
      beforeStart,
    );
  }

  /**
   * Where a recorded session runs, made to exist first: a worktree a cleanup
   * rule removed is rebuilt here, before any spawn looks for it. Throws when
   * the folder is gone and cannot come back.
   */
  private async resolveFolder(
    workspace: Workspace,
    session: Session,
  ): Promise<{ cwd: string; notice?: string }> {
    const notice =
      session.removedWorktree && this.prepareCheckout
        ? (await this.prepareCheckout(workspace, session)).notice
        : undefined;
    const cwd = workingFolder(workspace, session);
    if (!cwd || !fs.existsSync(cwd)) {
      throw new Error(`Its working folder is gone: ${cwd ?? session.scopeId}.`);
    }
    return { cwd, ...(notice ? { notice } : {}) };
  }

  /**
   * Start an existing record's terminal on its own harness, refusing first
   * if that harness can no longer enforce the session's tool policy — it
   * may have been edited since the session started.
   */
  private async spawnRecorded(
    workspace: Workspace,
    session: Session,
    cwd: string,
    launch: SpawnFields,
    beforeStart?: () => void,
  ): Promise<void> {
    const harness = this.harnesses.getAll().find((candidate) => candidate.id === session.harnessId);
    const policyProblem = toolPolicyProblem(launchFieldsFor(harness), session.toolPolicy);
    if (policyProblem) throw new Error(policyProblem);
    await this.spawn(workspace, session, cwd, harness, launch, beforeStart);
  }

  /** Start a recorded session's terminal, resolved from the record and its workspace. */
  private async spawn(
    workspace: Workspace,
    session: Session,
    cwd: string,
    harness: Harness | undefined,
    launch: SpawnFields,
    beforeStart?: () => void,
  ): Promise<void> {
    // Every session gets an endpoint and a config file pointing at it;
    // `mcpConfigForSession`, shared with TERMINAL_CREATE, decides what a
    // failure to set one up means for each kind.
    const mcpConfigPath = this.mcpHost
      ? await mcpConfigForSession(session, this.mcpHost)
      : undefined;
    beforeStart?.();

    this.terminals.startHeadless(session.instanceId, {
      cwd,
      claudeSessionId: session.claudeSessionId,
      ...launch,
      model: session.model,
      // The workspace's provider binding, resolved here the same way the
      // TERMINAL_CREATE handler resolves it: TerminalService turns the
      // login into a token at spawn time, under the driver's variable.
      providerId: workspace.provider?.id,
      providerAccountLogin: workspace.provider?.accountLogin,
      mcpConfigPath,
      toolPolicy: session.toolPolicy,
      // Whether its unattended turns report, and its cap: the record's.
      ...recordLaunchFields(session),
      opening: openingFor(session),
      ...launchFieldsFor(harness),
    });
  }
}

/** Where a session runs: its own cwd (worktrees, fan-out targets), else its scope's folder. */
function workingFolder(workspace: Workspace, session: Session): string | undefined {
  return (
    session.cwd ?? workspace.scopes.find((candidate) => candidate.id === session.scopeId)?.path
  );
}
