import { Check, Info, TriangleAlert, X } from 'lucide-react';
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, RefObject } from 'react';
import type { McpHealthPlace } from '../domain/mcpConnectionMessages';
import {
  actsNowWords,
  ADDED_NOT_SIGNED_IN,
  CHANGE_KNOWN,
  CHANGE_KNOWN_LABEL,
  CHOOSE_ACT_AS,
  connectionHealthWords,
  credentialsWords,
  DISPLAY_NAME_HINT,
  EDIT_CROSSED,
  EDIT_MOVED,
  FACTORIES_UNREAD,
  GRANTS_HINT,
  grantsNotSaved,
  HEADER_BEARER_LABEL,
  HEADER_OTHER_LABEL,
  headerNameHint,
  keyEditHint,
  MCP_DIALOG_INTRO,
  messagesForMcpAnswer,
  movedWords,
  NAME_HINT,
  needLabel,
  needOf,
  NO_FACTORIES_TO_GRANT,
  NO_RELAY_FOR_CHECK,
  NOT_GRANTED_HINT,
  NOTHING_CHANGED,
  OWN_ACCESS_HINT,
  OWNER_HINT,
  ownerWords,
  SHOW_AGAIN,
  SHOW_AGAIN_FAILED,
  signInStartWords,
  submitWords,
  toolsReadWords,
  URL_HINT,
} from '../domain/mcpConnectionMessages';
import { MCP_CATALOGUE, draftFromCatalogue } from '../domain/mcpCatalogue';
import type { McpCatalogueEntry } from '../domain/mcpCatalogue';
import {
  accessOf,
  asksForSignIn,
  authOf,
  changesOf,
  draftOf,
  editChanges,
  fillInWords,
  forgetsSecrets,
  grantsChanged,
  headerChoiceOf,
  mcpDialogClosed,
  mcpFormProblems,
  newMcpDraft,
  openMcpDialog,
  suggestMcpName,
  withAccess,
  withAuth,
  withHeaderChoice,
  withKeyOption,
  withOwner,
} from '../domain/mcpConnections';
import type {
  FactoryName,
  McpAccess,
  McpConnection,
  McpDraft,
  McpProblems,
  McpStart,
  Owner,
} from '../domain/mcpConnections';
import { addressOfService, brandOfMcp, hostOfMcp } from '../domain/mcpList';
import type { Me } from '../domain/me';
import { pluginAddressNote, pluginAddressProblem, SIGN_IN_OR_KEY } from '../domain/pluginMessages';
import { oneLine } from '../domain/plugins';
import { mcpConnectionsService } from '../services/mcpConnections';
import { goToSignIn } from '../services/mcpSignInAddress';
import { ActAsForm } from './ActAs';
import { BrandTile } from './BrandTile';
import { Words } from './McpConnections';
import { ToolChips } from './McpTools';
import { NoticeCard } from './NoticeCard';
import { useActAs } from './useActAs';
import { useHeldEscape } from './useHeldEscape';
import { useLeaving } from './useLeaving';
import { useStillOpen } from './useStillOpen';
import './NewFactoryDialog.css';
import './McpConnections.css';
import './Mcps.css';

/**
 * What the dialog is for: a server to add, its owner chosen in the dialog or, from a factory's
 * page, fixed to that factory, its form started with what a plugin says of it (`start`) or from a
 * well-known service (`service`, its id in `MCP_CATALOGUE`); or a connection to edit, whose name and
 * owner stay.
 */
export type McpDialogMode =
  | { kind: 'add'; owner?: Owner; start?: McpStart; service?: string }
  | { kind: 'edit'; connection: McpConnection };

/** The fields, in the order the dialog shows them, for the keyboard to go to the first refused. */
const FIELD_ORDER = [
  'displayName',
  'name',
  'url',
  'apiKey',
  'clientId',
  'clientSecret',
  'scope',
  'header',
] as const;
type Field = (typeof FIELD_ORDER)[number];
/** Those a server that is known already shows as one line. */
const FOLDED_FIELDS: readonly Field[] = ['displayName', 'name', 'url'];

/** Longer than the longest address the API takes: an address is never cut. */
const ADDRESS_SHOWN_MAX = 4096;

/** The choices of a grant, none first: a workspace connection is granted to no factory unasked. */
const GRANT_CHOICES: ReadonlyArray<{ access: McpAccess | null; label: string }> = [
  { access: null, label: 'None' },
  { access: 'read', label: 'Read' },
  { access: 'write', label: 'Read and write' },
];

/** A new form, started from a well-known service when one was chosen for it. */
function startedFrom(draft: McpDraft, service: McpCatalogueEntry | undefined): McpDraft {
  return service === undefined ? draft : draftFromCatalogue(draft, service);
}

/**
 * Add or edit an MCP connection (CON-228), a native modal dialog drawn as New factory is: the name
 * pages show and the name files use (suggested from the first until the person types one), the
 * address, who agents act as, the owner (the workspace, or a factory the person sees), and who may
 * use it: for a workspace connection each factory None, Read or Read and write, none by default; for
 * a factory's own, Read or Read and write, Read by default.
 *
 * Who agents act as is one question (`ActAsForm`), asked of the server as the address is typed: a
 * service account, by a key or a client ID and secret, or the person, by signing in. Nothing is
 * chosen for the person where both can be used. A secret is write-only: it is never shown, and the
 * form forgets it once sent. Before the person leaves to sign in it says whose account which server
 * will use, by host, then adds the connection and sends the browser to the service's sign-in page,
 * which the API refuses unless it is the one said.
 *
 * A short list of well-known services (`MCP_CATALOGUE`, the page's own, not the API's public plugin
 * catalog) fills the form, but for a plugin's server: its address is the plugin's, and the server is
 * asked only while the address keeps the plugin's rules. A plugin's or a well-known service's name,
 * address and owner show as one line (`Known`) until the person changes them, so the rest fits. An
 * edit sends only what changed (`changesOf`), so the API probes the server again only when its
 * address, header or key did, then sets the grants when they changed. Once saved, the dialog shows
 * the tools the relay read, or the health that says why it could not, with what to do about it where
 * the page can (`onEnterAgain`). `onSaved` reads the page's list again.
 */
export function McpConnectionDialog({
  me,
  workspace,
  mode,
  factories,
  relayConfigured,
  place,
  onSaved,
  onEnterAgain,
  onClose,
}: {
  me: Pick<Me['user'], 'name' | 'image'>;
  workspace: { id: string };
  mode: McpDialogMode;
  /** The factories the person sees, to own and be granted it; null when they could not be read. */
  factories: readonly FactoryName[] | null;
  /** Whether the server has a relay to read tools with; unknown on a factory's page. */
  relayConfigured?: boolean;
  /** Where the dialog is, which decides the fix its health sentence offers. */
  place: McpHealthPlace;
  onSaved: () => Promise<unknown>;
  /** Closes the dialog on what the connection just saved waits for, where the page can do it. */
  onEnterAgain?: (connection: McpConnection) => void;
  onClose: () => void;
}) {
  const id = useId();
  const stillOpen = useStillOpen();
  const dialog = useRef<HTMLDialogElement>(null);
  const editing = mode.kind === 'edit';
  const start = mode.kind === 'add' ? mode.start : undefined;
  const service =
    mode.kind === 'add' ? MCP_CATALOGUE.find(({ id: each }) => each === mode.service) : undefined;
  const ownerFixed = mode.kind === 'edit' || mode.owner !== undefined;
  // The connection as the API last answered it, which an edit compares the form with.
  const [current, setCurrent] = useState<McpConnection | null>(
    mode.kind === 'edit' ? mode.connection : null,
  );
  const [draft, setDraft] = useState<McpDraft>(() =>
    mode.kind === 'edit'
      ? draftOf(mode.connection)
      : startedFrom(newMcpDraft(mode.owner ?? { kind: 'workspace' }, start), service),
  );
  const [nameTyped, setNameTyped] = useState(
    editing || (draft.name !== '' && service === undefined),
  );
  const [tried, setTried] = useState(false);
  // Why what the form was opened on is no more: nothing is sent from it until it is shown again.
  const [crossed, setCrossed] = useState<string | null>(null);
  // Why it could not be shown again.
  const [unread, setUnread] = useState<string | null>(null);
  // What the API said is wrong, until something changes.
  const [refused, setRefused] = useState<McpProblems>({});
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState<McpConnection | null>(null);
  // Why a connection just added could not start its sign-in: it is listed, to sign in later.
  const [signInError, setSignInError] = useState<string | null>(null);
  const [region, setRegion] = useState<Record<string, string>>({});
  // Whether a server whose name and address are known already, a plugin's or a well-known one's,
  // shows them as one line (`Known`) until the person changes them.
  const [folded, setFolded] = useState(
    (start !== undefined || service !== undefined) && fillInWords(draft.url) === null,
  );
  // Whether the person picked a service here: its line takes the keyboard from the logo that went.
  const [picked, setPicked] = useState(false);
  // The field the keyboard goes to once the form is enabled again after a refusal.
  const [focusRequest, setFocusRequest] = useState<{ field: Field | 'actAs' } | null>(null);
  const displayNameInput = useRef<HTMLInputElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const urlInput = useRef<HTMLInputElement>(null);
  const keyInput = useRef<HTMLInputElement>(null);
  const headerInput = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const submitButton = useRef<HTMLButtonElement>(null);

  // Who agents act as is asked of the server once typing settles on a whole address: only for a new
  // connection, only in an owner's or admin's dialog (the API refuses anyone else). An address filled
  // in from a plugin's that breaks its rules is asked nothing: the ask connects to the host it names.
  const template = start?.template ?? null;
  const asks =
    !editing && asksForSignIn(draft.url) && pluginAddressProblem(template, draft.url) === null;
  const acts = useActAs({
    workspaceId: workspace.id,
    url: asks ? draft.url : null,
    // An address already known is whole: it waits for no typing to settle.
    settleMs: folded ? 0 : 600,
    onOffer: (offer) => {
      if (offer.kind !== 'offered' && offer.kind !== 'not-offered') return;
      setDraft((last) => withKeyOption(last, offer.apiKey));
    },
  });
  const inputs: Record<Field, RefObject<HTMLInputElement | null>> = {
    displayName: displayNameInput,
    name: nameInput,
    url: urlInput,
    ...acts.inputs,
    ...(editing ? { apiKey: keyInput } : {}),
    header: headerInput,
  };

  // A modal dialog, so the page behind it is inert; it opens on the person's own click, so the
  // keyboard starts in it. A layout effect, whose cleanup runs while the dialog is still in the
  // page: closing it there hands the keyboard back to what opened it (Edit, Add), where a passive
  // effect's cleanup would close it only once React had taken it out, and leave the keyboard on
  // the page's body.
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    // Folded, the keyboard starts on the dialog's first button instead.
    return openMcpDialog(element, displayNameInput.current);
  }, []);

  const focusField = useEffectEvent((field: Field | 'actAs') => {
    if (field !== 'actAs') inputs[field].current?.focus();
    else form.current?.querySelector<HTMLInputElement>('.act-as-card input')?.focus();
  });
  useEffect(() => {
    if (focusRequest !== null) focusField(focusRequest.field);
  }, [focusRequest]);

  // Off while it is sent, the button loses the keyboard: what came to nothing gives it back.
  const wasPending = useRef(false);
  useEffect(() => {
    const lost = document.activeElement === null || document.activeElement === document.body;
    if (wasPending.current && !pending && lost) submitButton.current?.focus();
    wasPending.current = pending;
  }, [pending]);

  // What a new connection is added with: the secrets of the way chosen, and no other's.
  const { actAs, method, offer } = acts;
  const toAdd: McpDraft =
    actAs === null
      ? draft
      : withAuth(
          {
            ...draft,
            ...acts.secrets,
            tokenHost: acts.token?.tokenHost ?? '',
            acceptsOtherSite: acts.trusts,
          },
          authOf(actAs, method),
          start,
        );

  /**
   * What is wrong before sending: the form's own rules, that no one was chosen to act as, and for a
   * plugin's server, an address held to the plugin's, each part it leaves filled in as its place
   * allows (`pluginAddressProblem`).
   */
  function formProblems(): McpProblems {
    const problems = { ...mcpFormProblems(editing ? draft : toAdd, editing, current?.url) };
    if (!editing && actAs === null) {
      delete problems.apiKey;
      delete problems.header;
      problems.auth = CHOOSE_ACT_AS;
    }
    if (start === undefined || problems.url !== undefined) return problems;
    const address = pluginAddressProblem(start.template, draft.url);
    return address === null ? problems : { ...problems, url: address };
  }
  const messages: McpProblems = { ...(tried ? formProblems() : {}), ...refused };

  // Off for a sign-in page that never opened, or that the person came back from: what was added stays.
  const left = useRef<McpConnection | null>(null);
  const leaves = useLeaving(() => {
    setPending(false);
    setSignInError(ADDED_NOT_SIGNED_IN);
    setSaved(left.current);
  });
  useHeldEscape(pending);

  function change(next: McpDraft) {
    setDraft(next);
    setRefused({});
  }

  /** Takes the keyboard to the first field that is wrong. */
  function goTo(problems: McpProblems) {
    const field = FIELD_ORDER.find((name) => problems[name] !== undefined);
    // What is wrong in what is folded away has to be seen.
    if (FOLDED_FIELDS.some((name) => problems[name] !== undefined)) setFolded(false);
    if (field !== undefined) setFocusRequest({ field });
    else if (problems.auth !== undefined) setFocusRequest({ field: 'actAs' });
  }

  function refuse(problems: McpProblems) {
    setRefused(problems);
    goTo(problems);
  }

  async function add() {
    // No secret goes to another site without the person's word for it.
    if (!acts.maySend) {
      setPending(false);
      return;
    }
    const to = actAs === 'person' && offer.kind === 'offered' ? offer : null;
    const answer = await mcpConnectionsService.add(workspace, toAdd);
    if (answer.kind === 'added' && to !== null) {
      void onSaved();
      // Added: now the sign-in, which leaves the page. One that cannot start leaves the connection
      // listed, to choose who agents act as later, and so does a dialog closed meanwhile.
      if (!stillOpen()) return;
      const started = await mcpConnectionsService.startSignIn(
        workspace,
        answer.connection.connectionId,
        { ...to, credentialVersion: answer.connection.credentialVersion },
      );
      if (!stillOpen()) return;
      if (started.kind === 'started' && goToSignIn(started.url)) {
        left.current = answer.connection;
        leaves();
        return;
      }
      setPending(false);
      setSignInError(
        signInStartWords(started.kind === 'started' ? { kind: 'unsafe-address' } : started),
      );
      setSaved(answer.connection);
      return;
    }
    setPending(false);
    if (answer.kind === 'added') {
      // The secrets are sent: nothing on the page keeps them.
      acts.forget();
      setSaved(answer.connection);
      void onSaved();
      return;
    }
    if (answer.kind === 'invalid') refuse(answer.messages);
    else if (answer.kind === 'name-taken') refuse({ name: messagesForMcpAnswer(answer) });
    else {
      refuse({
        form: credentialsWords(answer, {
          url: draft.url,
          method,
          tokenHost: acts.token?.tokenHost ?? null,
        }),
      });
      if (forgetsSecrets(answer)) acts.forget();
      // What was shown of the server no longer holds: it is asked again.
      if (
        answer.kind === 'token-host-moved' ||
        answer.kind === 'other-site' ||
        answer.kind === 'no-client-secret'
      ) {
        acts.askAgain();
      }
    }
  }

  async function edit(connection: McpConnection) {
    let latest = connection;
    const changes = changesOf(latest, draft);
    if (Object.keys(changes).length > 0) {
      const answer = await mcpConnectionsService.edit(
        workspace,
        latest.connectionId,
        changes,
        latest,
      );
      if (answer.kind !== 'edited') {
        setPending(false);
        // Nothing typed for it goes to an address the person was not shown.
        if (forgetsSecrets(answer)) setDraft((last) => ({ ...last, apiKey: '' }));
        if (answer.kind === 'connection-changed') setCrossed(EDIT_CROSSED);
        else if (answer.kind === 'address-changed') setCrossed(EDIT_MOVED);
        else {
          refuse(
            answer.kind === 'invalid' ? answer.messages : { form: messagesForMcpAnswer(answer) },
          );
        }
        return;
      }
      latest = answer.connection;
      setDraft((last) => ({ ...last, apiKey: '' }));
      setCurrent(latest);
      void onSaved();
    }
    if (grantsChanged(latest.grants, draft.grants)) {
      const answer = await mcpConnectionsService.setGrants(
        workspace,
        latest.connectionId,
        draft.grants,
      );
      if (answer.kind !== 'granted') {
        setPending(false);
        const message = messagesForMcpAnswer(answer);
        refuse({ form: latest === connection ? message : grantsNotSaved(message) });
        return;
      }
      latest = answer.connection;
      setCurrent(latest);
      void onSaved();
    }
    setPending(false);
    setSaved(latest);
  }

  /** Opens the form again on the connection as it is now, nothing typed kept. */
  async function showAgain(connectionId: string) {
    setPending(true);
    setUnread(null);
    const answer = await mcpConnectionsService.load(workspace);
    setPending(false);
    const fresh =
      answer.kind === 'loaded'
        ? answer.connections.connections.find((each) => each.connectionId === connectionId)
        : undefined;
    if (fresh === undefined) {
      // Why nothing was saved stays said, with why it is not shown again.
      setUnread(
        answer.kind === 'loaded' ? messagesForMcpAnswer({ kind: 'not-found' }) : SHOW_AGAIN_FAILED,
      );
      return;
    }
    setCurrent(fresh);
    setDraft(draftOf(fresh));
    setTried(false);
    setRefused({});
    setCrossed(null);
    void onSaved();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || crossed !== null || !acts.maySend) return;
    setTried(true);
    setRefused({});
    const problems = formProblems();
    if (Object.keys(problems).length > 0) {
      goTo(problems);
      return;
    }
    setPending(true);
    if (current === null) await add();
    else await edit(current);
  }

  const described = (...ids: Array<string | false>) => ids.filter(Boolean).join(' ') || undefined;
  const fieldProps = (field: Field) => ({
    id: `${id}-${field}`,
    'aria-invalid': messages[field] ? true : undefined,
    'aria-describedby': described(
      `${id}-${field}-hint`,
      !!messages[field] && `${id}-${field}-error`,
    ),
  });
  const fieldError = (field: Field) =>
    messages[field] && (
      <p id={`${id}-${field}-error`} className="error">
        <Words text={messages[field]} />
      </p>
    );

  const title = saved
    ? `${editing ? 'Saved' : 'Added'} ${saved.displayName}`
    : mode.kind === 'edit'
      ? `Edit ${current?.displayName ?? mode.connection.displayName}`
      : start !== undefined
        ? `Connect ${start.draft.displayName}`
        : folded
          ? `Connect ${draft.displayName}`
          : 'Add an MCP';
  // The service the form was started from, while it still carries its name.
  const chosen = MCP_CATALOGUE.find((entry) => entry.name === draft.displayName);
  // Nothing is typed while it is sent, nor into a form that no longer holds.
  const off = pending || crossed !== null;
  // The regions its address takes, and the one chosen.
  const regions: Regions | null =
    start !== undefined || chosen?.regions === undefined
      ? null
      : {
          all: chosen.regions,
          chosen: region[chosen.id] ?? chosen.regions[0] ?? '',
          disabled: off,
          onChoose: (value) => {
            setRegion((last) => ({ ...last, [chosen.id]: value }));
            change({ ...draft, url: draftFromCatalogue(draft, chosen, value).url });
          },
        };
  // Whose server it is, as the address typed says; a logo only where its host is the vendor's.
  const brand = brandOfMcp(draft.url);
  const host = hostOfMcp(draft.url);
  // What is worth saying of the address: parts to fill in, or that it is no longer the plugin's.
  const addressNote =
    fillInWords(draft.url) ??
    (start === undefined ? null : pluginAddressNote(start.template, draft.url)) ??
    (editing ? URL_HINT : null);
  const choice = headerChoiceOf(draft);
  // The key's own field, in an edit: a new connection's is where who agents act as is chosen.
  const keyed = editing && draft.auth === 'api_key';
  const ownerName = (owner: Owner) =>
    owner.kind === 'workspace'
      ? 'The workspace'
      : (factories?.find((factory) => factory.id === owner.factoryId)?.name ?? 'A factory');

  return (
    <dialog
      ref={dialog}
      className="factory-dialog mcp-dialog"
      aria-labelledby={`${id}-title`}
      onCancel={(event) => {
        // Escape closes this dialog alone, never what is under it, and never mid-save.
        event.preventDefault();
        event.stopPropagation();
        if (!pending) onClose();
      }}
      // Escape mid-save is held (`useHeldEscape`). Should the browser close it all the same, the page's
      // state follows the dialog: a save still running finishes and its `onSaved` still reads the
      // list; nothing opens again. The close the effect's own cleanup queued arrives with the dialog
      // open again, and is not one.
      onClose={(event) => {
        if (mcpDialogClosed(event.currentTarget)) onClose();
      }}
    >
      <div className="factory-dialog-head">
        {(editing || start !== undefined || brand !== null) && (
          <span key={brand?.id} className="mcp-dialog-tile">
            <BrandTile brand={brand} name={draft.displayName} size={36} />
          </span>
        )}
        <div className="mcp-dialog-text">
          <h2 id={`${id}-title`} className="factory-dialog-title">
            {title}
          </h2>
          {folded && start === undefined && chosen !== undefined ? (
            <p className="mcp-dialog-line">{chosen.what}</p>
          ) : (
            (editing || start !== undefined) &&
            host !== null && <p className="mcp-dialog-line">{host}</p>
          )}
        </div>
        <button
          type="button"
          className="factory-dialog-close"
          aria-label="Close"
          disabled={pending}
          onClick={onClose}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      {saved ? (
        <Saved
          connection={saved}
          relayConfigured={relayConfigured}
          place={place}
          signInError={signInError}
          onEnterAgain={onEnterAgain}
          onDone={onClose}
        />
      ) : (
        <>
          {/* A server known already says what it is at the top. */}
          {!editing && !folded && <p className="factory-dialog-intro">{MCP_DIALOG_INTRO}</p>}
          {start?.notes
            // How the server is signed in to is said once, under its address, by the server itself.
            .filter((note) => note !== SIGN_IN_OR_KEY)
            .map((note) => (
              <p key={note} className="mcp-dialog-note">
                <Info size={14} aria-hidden="true" />
                <span>
                  <Words text={note} />
                </span>
              </p>
            ))}
          <form ref={form} className="form" noValidate onSubmit={(event) => void submit(event)}>
            {!editing && start === undefined && !folded && (
              <fieldset className="field" disabled={off} aria-describedby={`${id}-catalogue-hint`}>
                <legend className="label">Start from</legend>
                <div className="mcp-services">
                  {MCP_CATALOGUE.map((entry) => (
                    <button
                      key={entry.id}
                      type="button"
                      className="mcp-service"
                      aria-pressed={chosen?.id === entry.id}
                      onClick={() => {
                        setNameTyped(false);
                        setFolded(true);
                        setPicked(true);
                        // The one already chosen has the same address: its answer is let go of
                        // with what was made of it, so it is asked for again.
                        acts.reset();
                        change(draftFromCatalogue(draft, entry, region[entry.id]));
                      }}
                    >
                      <BrandTile
                        brand={brandOfMcp(addressOfService(entry))}
                        name={entry.name}
                        size={32}
                      />
                      <span>{entry.name}</span>
                    </button>
                  ))}
                </div>
                <p id={`${id}-catalogue-hint`} className="hint" role="status">
                  {chosen === undefined
                    ? 'Or type a server’s address below.'
                    : `${chosen.what}. ${chosen.line}`}
                </p>
                {regions !== null && (
                  <div className="field">
                    <label className="label" htmlFor={`${id}-region`}>
                      Region
                    </label>
                    <RegionSelect id={`${id}-region`} {...regions} />
                  </div>
                )}
              </fieldset>
            )}
            {folded ? (
              <Known
                draft={draft}
                owner={ownerWords(draft.owner, ownerName(draft.owner))}
                disabled={off}
                takesKeyboard={picked}
                regions={regions}
                onChange={() => {
                  setFolded(false);
                  setFocusRequest({ field: 'displayName' });
                }}
              />
            ) : (
              <>
                <div className="mcp-pair">
                  <div className="field">
                    <label className="label" htmlFor={`${id}-displayName`}>
                      Name
                    </label>
                    <input
                      ref={displayNameInput}
                      {...fieldProps('displayName')}
                      name="mcp-connection-label"
                      className="input"
                      value={draft.displayName}
                      placeholder="Linear"
                      autoComplete="off"
                      disabled={off}
                      onChange={(event) => {
                        const displayName = event.target.value;
                        change({
                          ...draft,
                          displayName,
                          name: nameTyped ? draft.name : suggestMcpName(displayName),
                        });
                      }}
                    />
                    <p id={`${id}-displayName-hint`} className="hint">
                      {DISPLAY_NAME_HINT}
                    </p>
                    {fieldError('displayName')}
                  </div>
                  <div className="field">
                    <label className="label" htmlFor={`${id}-name`}>
                      Name in files
                    </label>
                    <input
                      ref={nameInput}
                      {...fieldProps('name')}
                      className="input mcp-mono"
                      value={draft.name}
                      placeholder="linear"
                      autoComplete="off"
                      spellCheck={false}
                      readOnly={editing}
                      disabled={off}
                      onChange={(event) => {
                        setNameTyped(event.target.value !== '');
                        change({ ...draft, name: event.target.value });
                      }}
                    />
                    <p id={`${id}-name-hint`} className="hint">
                      <Words text={NAME_HINT} />
                    </p>
                    {fieldError('name')}
                  </div>
                </div>

                <div className="field">
                  <label className="label" htmlFor={`${id}-url`}>
                    Address
                  </label>
                  <input
                    ref={urlInput}
                    {...fieldProps('url')}
                    className="input mcp-mono"
                    type="url"
                    value={draft.url}
                    placeholder="https://mcp.example.com/mcp"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={off}
                    onChange={(event) => change({ ...draft, url: event.target.value })}
                  />
                  <div id={`${id}-url-hint`} className="mcp-address-hint">
                    {addressNote !== null && (
                      <p className="hint">
                        <Words text={addressNote} />
                        {editing && ` ${movedWords(draft.auth)}`}
                      </p>
                    )}
                  </div>
                  {fieldError('url')}
                </div>
              </>
            )}

            {keyed && (
              <>
                <div className="field">
                  <label className="label" htmlFor={`${id}-apiKey`}>
                    API key
                  </label>
                  <input
                    ref={keyInput}
                    {...fieldProps('apiKey')}
                    name="mcp-secret"
                    className="input mcp-mono"
                    type="password"
                    value={draft.apiKey}
                    // `off` is ignored on a password field: this is a new secret, never a login.
                    autoComplete="new-password"
                    data-1p-ignore
                    data-lpignore="true"
                    data-bwignore
                    spellCheck={false}
                    disabled={off}
                    onChange={(event) => change({ ...draft, apiKey: event.target.value })}
                  />
                  <p id={`${id}-apiKey-hint`} className="hint">
                    {keyEditHint(draft.url !== current?.url)}
                  </p>
                  {fieldError('apiKey')}
                </div>

                <fieldset className="field" disabled={off}>
                  <legend className="label">How the key is sent</legend>
                  <div className="mcp-choice">
                    <label>
                      <input
                        type="radio"
                        name={`${id}-header-choice`}
                        checked={choice === 'bearer'}
                        onChange={() => change(withHeaderChoice(draft, 'bearer'))}
                      />
                      <code className="mcp-code">{HEADER_BEARER_LABEL}</code>
                    </label>
                    <label>
                      <input
                        type="radio"
                        name={`${id}-header-choice`}
                        checked={choice === 'other'}
                        onChange={() => change(withHeaderChoice(draft, 'other'))}
                      />
                      {HEADER_OTHER_LABEL}
                    </label>
                  </div>
                  {choice === 'other' && (
                    <div className="field mcp-subfield">
                      <label className="label" htmlFor={`${id}-header`}>
                        Header name
                      </label>
                      <input
                        ref={headerInput}
                        {...fieldProps('header')}
                        className="input mcp-mono"
                        value={draft.header}
                        placeholder="x-api-key"
                        autoComplete="off"
                        spellCheck={false}
                        onChange={(event) => change({ ...draft, header: event.target.value })}
                      />
                      <p id={`${id}-header-hint`} className="hint">
                        <Words text={headerNameHint(draft.scheme)} />
                      </p>
                    </div>
                  )}
                  {fieldError('header')}
                </fieldset>
              </>
            )}

            {!editing && (
              <ActAsForm
                me={me}
                url={draft.url}
                state={{
                  ...acts,
                  type: (secrets) => {
                    acts.type(secrets);
                    setRefused({});
                  },
                  trust: (trusts) => {
                    acts.trust(trusts);
                    setRefused({});
                  },
                }}
                problems={messages}
                header={{
                  held: draft,
                  error: messages.header,
                  input: headerInput,
                  onChange: ({ header, scheme }) => change({ ...draft, header, scheme }),
                }}
                keyHint={start?.keyHint ?? null}
                disabled={off}
                onChoose={() => setRefused({})}
              />
            )}
            {messages.auth && (
              <p className="error" role="alert">
                {messages.auth}
              </p>
            )}

            {folded ? null : ownerFixed ? (
              <div className="field">
                <span className="label">Owner</span>
                <p className="mcp-owner">{ownerName(draft.owner)}</p>
              </div>
            ) : (
              <div className="field">
                <label className="label" htmlFor={`${id}-owner`}>
                  Owner
                </label>
                <select
                  id={`${id}-owner`}
                  className="input select"
                  value={draft.owner.kind === 'workspace' ? '' : draft.owner.factoryId}
                  aria-describedby={`${id}-owner-hint`}
                  disabled={off}
                  onChange={(event) =>
                    change(
                      withOwner(
                        draft,
                        event.target.value === ''
                          ? { kind: 'workspace' }
                          : { kind: 'factory', factoryId: event.target.value },
                      ),
                    )
                  }
                >
                  <option value="">The workspace</option>
                  {(factories ?? []).map((factory) => (
                    <option key={factory.id} value={factory.id}>
                      {factory.name}
                    </option>
                  ))}
                </select>
                <p id={`${id}-owner-hint`} className="hint">
                  {factories === null ? FACTORIES_UNREAD : OWNER_HINT}
                </p>
              </div>
            )}

            {draft.owner.kind === 'factory' ? (
              <OwnAccess
                factoryId={draft.owner.factoryId}
                draft={draft}
                disabled={off}
                onChange={change}
              />
            ) : (
              <Grants factories={factories} draft={draft} disabled={off} onChange={change} />
            )}

            {crossed !== null && current !== null && (
              <NoticeCard tone="bad" title={NOTHING_CHANGED} role="alert">
                <p>{crossed}</p>
                <p>
                  {unread !== null && `${unread} `}
                  <button
                    type="button"
                    className="mcp-link"
                    disabled={pending}
                    onClick={() => void showAgain(current.connectionId)}
                  >
                    {SHOW_AGAIN}
                  </button>
                </p>
              </NoticeCard>
            )}
            {messages.form && (
              <p className="error" role="alert">
                <Words text={messages.form} />
              </p>
            )}

            <div className="actions">
              <button type="button" className="button" disabled={pending} onClick={onClose}>
                Cancel
              </button>
              <button
                ref={submitButton}
                type="submit"
                className="button primary"
                disabled={
                  pending ||
                  crossed !== null ||
                  !acts.maySend ||
                  (current !== null && !editChanges(current, draft))
                }
              >
                {pending
                  ? editing
                    ? 'Saving…'
                    : actAs === 'person'
                      ? 'Opening the sign-in…'
                      : 'Connecting…'
                  : editing
                    ? 'Save'
                    : submitWords({ actAs, method, url: draft.url, adding: true })}
              </button>
            </div>
          </form>
        </>
      )}
    </dialog>
  );
}

/** The regions an address takes, and the one chosen. */
type Regions = {
  all: readonly string[];
  chosen: string;
  disabled: boolean;
  onChoose: (region: string) => void;
};

function RegionSelect({
  all,
  chosen,
  disabled,
  onChoose,
  ...named
}: Regions & { id?: string; 'aria-label'?: string }) {
  return (
    <select
      {...named}
      className="input select"
      value={chosen}
      disabled={disabled}
      onChange={(event) => onChoose(event.target.value)}
    >
      {all.map((each) => (
        <option key={each} value={each}>
          {each}
        </option>
      ))}
    </select>
  );
}

/**
 * A server whose name and address are known already: its address, whole, then what it is called and
 * who owns it, on one line, with Change, which shows their fields.
 */
function Known({
  draft,
  owner,
  disabled,
  takesKeyboard,
  regions,
  onChange,
}: {
  draft: McpDraft;
  owner: string;
  disabled: boolean;
  /** What the person pressed to get here is gone: the keyboard goes to Change. */
  takesKeyboard: boolean;
  /** The regions its address takes, chosen here. */
  regions: Regions | null;
  onChange: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (takesKeyboard) button.current?.focus();
  }, [takesKeyboard]);
  return (
    <div className="mcp-known">
      <div className="mcp-known-text">
        <code className="mcp-known-address">{oneLine(draft.url, ADDRESS_SHOWN_MAX)}</code>
        <p className="hint">
          {oneLine(draft.displayName, 60)} · <code className="mcp-code">{draft.name}</code> in files
          · {owner}
        </p>
      </div>
      {regions !== null && <RegionSelect aria-label="Region" {...regions} />}
      <button
        ref={button}
        type="button"
        className="mcp-link"
        aria-label={CHANGE_KNOWN_LABEL}
        disabled={disabled}
        onClick={onChange}
      >
        {CHANGE_KNOWN}
      </button>
    </div>
  );
}

/** A factory's own connection: Read, or Read and write, for that factory. */
function OwnAccess({
  factoryId,
  draft,
  disabled,
  onChange,
}: {
  factoryId: string;
  draft: McpDraft;
  disabled: boolean;
  onChange: (next: McpDraft) => void;
}) {
  const id = useId();
  const access = accessOf(draft.grants, factoryId) ?? 'read';
  return (
    <fieldset className="field" disabled={disabled} aria-describedby={`${id}-hint`}>
      <legend className="label">Access</legend>
      <div className="mcp-choice">
        {(['read', 'write'] as const).map((choice) => (
          <label key={choice}>
            <input
              type="radio"
              name={`${id}-access`}
              checked={access === choice}
              onChange={() => onChange(withAccess(draft, factoryId, choice))}
            />
            {choice === 'read' ? 'Read' : 'Read and write'}
          </label>
        ))}
      </div>
      <p id={`${id}-hint`} className="hint">
        {OWN_ACCESS_HINT}
      </p>
    </fieldset>
  );
}

/** A workspace connection's grants: each factory the person sees, None, Read or Read and write. */
function Grants({
  factories,
  draft,
  disabled,
  onChange,
}: {
  factories: readonly FactoryName[] | null;
  draft: McpDraft;
  disabled: boolean;
  onChange: (next: McpDraft) => void;
}) {
  const id = useId();
  return (
    <fieldset className="field" disabled={disabled} aria-describedby={`${id}-hint`}>
      <legend className="label">Factories that may use it</legend>
      <p id={`${id}-hint`} className="hint">
        {factories === null
          ? FACTORIES_UNREAD
          : factories.length === 0
            ? NO_FACTORIES_TO_GRANT
            : GRANTS_HINT}
      </p>
      {factories !== null && factories.length > 0 && (
        <ul className="mcp-grants">
          {factories.map((factory) => {
            const access = accessOf(draft.grants, factory.id);
            return (
              <li key={factory.id}>
                <fieldset className="mcp-grant">
                  <legend className="mcp-grant-name">{factory.name}</legend>
                  <div className="mcp-segments">
                    {GRANT_CHOICES.map((choice) => (
                      <label
                        key={choice.label}
                        data-checked={access === choice.access || undefined}
                      >
                        <input
                          type="radio"
                          name={`${id}-grant-${factory.id}`}
                          checked={access === choice.access}
                          onChange={() => onChange(withAccess(draft, factory.id, choice.access))}
                        />
                        {choice.label}
                      </label>
                    ))}
                  </div>
                </fieldset>
              </li>
            );
          })}
        </ul>
      )}
    </fieldset>
  );
}

/**
 * What the dialog shows once saved: the tools the relay read, which are read-only and which
 * change things; or the health that says why it could not read them, with why Check is off on a
 * server with no relay.
 */
function Saved({
  connection,
  relayConfigured,
  place,
  signInError,
  onEnterAgain,
  onDone,
}: {
  connection: McpConnection;
  relayConfigured?: boolean;
  place: McpHealthPlace;
  /** Why a connection just added could not start its sign-in, or null. */
  signInError: string | null;
  onEnterAgain?: (connection: McpConnection) => void;
  onDone: () => void;
}) {
  const { health, tools } = connection;
  const listed = health === 'ok' && tools !== null;
  const need = needOf(connection);
  return (
    <div className="mcp-saved">
      {signInError !== null && (
        <p className="error" role="alert">
          <Words text={signInError} />
        </p>
      )}
      {listed ? (
        <>
          <p className="act-as-said" role="status">
            <Check size={14} aria-hidden="true" />
            {actsNowWords(connection.auth)}
          </p>
          <p>{toolsReadWords(tools.names)}</p>
          {tools.names.length > 0 && <ToolChips names={tools.names} />}
        </>
      ) : (
        <p className="mcp-health" data-health={health} role="status">
          {health !== 'unchecked' && <TriangleAlert size={14} aria-hidden="true" />}
          {connectionHealthWords(connection, place)}
        </p>
      )}
      {!listed && health === 'unchecked' && relayConfigured === false && (
        <p className="hint">{NO_RELAY_FOR_CHECK}</p>
      )}
      {connection.owner.kind === 'workspace' && connection.grants.length === 0 && (
        <p className="hint">{NOT_GRANTED_HINT}</p>
      )}
      <div className="actions">
        {need !== null && onEnterAgain !== undefined && (
          <button type="button" className="button" onClick={() => onEnterAgain(connection)}>
            {needLabel(need, connection)}
          </button>
        )}
        <button type="button" className="button primary" onClick={onDone} autoFocus>
          Done
        </button>
      </div>
    </div>
  );
}
