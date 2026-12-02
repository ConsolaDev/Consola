import { Check, Info, LoaderCircle, TriangleAlert, X } from 'lucide-react';
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode, RefObject } from 'react';
import type { McpHealthPlace } from '../domain/mcpConnectionMessages';
import {
  accountUseWords,
  ACTS_AS_YOU,
  ASKING_SIGN_IN,
  CHANGE_KNOWN,
  CHANGE_KNOWN_LABEL,
  connectionHealthWords,
  DISPLAY_NAME_HINT,
  FACTORIES_UNREAD,
  GRANTS_HINT,
  grantsNotSaved,
  HEADER_BEARER_LABEL,
  HEADER_OTHER_LABEL,
  headerNameHint,
  noSignInWords,
  otherSiteWarning,
  signInOffered,
  signInWithLabel,
  signInStartWords,
  signInUnknownWords,
  KEY_ADD_HINT,
  KEY_EDIT_HINT,
  MCP_DIALOG_INTRO,
  messagesForMcpAnswer,
  NAME_HINT,
  NO_FACTORIES_TO_GRANT,
  NO_RELAY_FOR_CHECK,
  NOT_ASKED_SIGN_IN,
  NOT_GRANTED_HINT,
  OWN_ACCESS_HINT,
  OWNER_HINT,
  ownerWords,
  toolsReadWords,
  URL_HINT,
  USE_API_KEY,
  USE_SIGN_IN,
} from '../domain/mcpConnectionMessages';
import { MCP_CATALOGUE, draftFromCatalogue } from '../domain/mcpCatalogue';
import type { McpCatalogueEntry } from '../domain/mcpCatalogue';
import {
  accessOf,
  asksForSignIn,
  offerFor,
  offerOf,
  changesOf,
  draftOf,
  editChanges,
  fillInWords,
  grantsChanged,
  headerChoiceOf,
  mayAskAgain,
  mcpDialogClosed,
  mcpFormProblems,
  newMcpDraft,
  openMcpDialog,
  suggestMcpName,
  withAccess,
  withAuth,
  withHeaderChoice,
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
  SignInOffer,
} from '../domain/mcpConnections';
import { addressOfService, brandOfMcp, hostOfMcp } from '../domain/mcpList';
import {
  pluginAddressNote,
  pluginAddressProblem,
  SIGN_IN_OR_KEY,
  TRY_AGAIN,
} from '../domain/pluginMessages';
import { oneLine } from '../domain/plugins';
import { mcpConnectionsService } from '../services/mcpConnections';
import { goToSignIn } from '../services/mcpSignInAddress';
import { BrandTile } from './BrandTile';
import { Words } from './McpConnections';
import { ToolChips } from './McpTools';
import { NoticeCard } from './NoticeCard';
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
const FIELD_ORDER = ['displayName', 'name', 'url', 'apiKey', 'header'] as const;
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
 * address, the API key and the header it goes in, the owner (the workspace, or a factory the
 * person sees), and who may use it: for a workspace connection each factory None, Read or Read and
 * write, none by default; for a factory's own, Read or Read and write, Read by default.
 *
 * The key is write-only: it is never shown, an edit's empty field keeps it, and the form forgets
 * it once sent. A new connection signs in where it can (CON-270): as the address is typed the page
 * asks the API whether the server offers a sign-in Consola can use (`SignInStatus`), and no key is
 * asked for until it answered. Where it does, "Sign in with Notion" is the main button, and an API
 * key a quiet choice beside it; before the person leaves for the service it says
 * whose account which server will use, by host (`accountUseWords`), and warns when the two are not
 * one site (`otherSiteWarning`), then adds the connection and sends the browser to the service's
 * sign-in page, which the API refuses unless it is the one said. A short list of well-known
 * services (`MCP_CATALOGUE`, the page's own, not the API's public plugin catalog) fills the form,
 * but for a plugin's server: its address is the plugin's. There the server's sign-in is offered the
 * same way, only for an address that keeps the plugin's rules, and chosen first too, whether or not
 * the plugin names a key. A plugin's or a well-known service's name, address and owner show as one
 * line (`Known`) until the person changes them, so the rest fits. An edit sends only what changed (`changesOf`), so the API probes the
 * server again only when its address, header or key did, then sets the grants when they changed. Once saved,
 * the dialog shows the tools the relay read, which are read-only and which change things, or the
 * health that says why it could not read them. `onSaved` reads the page's list again.
 */
export function McpConnectionDialog({
  workspace,
  mode,
  factories,
  relayConfigured,
  place,
  onSaved,
  onClose,
}: {
  workspace: { id: string };
  mode: McpDialogMode;
  /** The factories the person sees, to own and be granted it; null when they could not be read. */
  factories: readonly FactoryName[] | null;
  /** Whether the server has a relay to read tools with; unknown on a factory's page. */
  relayConfigured?: boolean;
  /** Where the dialog is, which decides the fix its health sentence offers. */
  place: McpHealthPlace;
  onSaved: () => Promise<void>;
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
  const [messages, setMessages] = useState<McpProblems>({});
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState<McpConnection | null>(null);
  // Why a connection just added could not start its sign-in: it is listed, to sign in later.
  const [signInError, setSignInError] = useState<string | null>(null);
  // Whether the address offers a sign-in, as the API answered for the address typed.
  const [asked, setAsked] = useState<SignInOffer>({ kind: 'unasked' });
  // Whether the person chose how it connects; until then a sign-in offered is chosen for them.
  const [authChosen, setAuthChosen] = useState(editing);
  // Counts the person's asks again, of the address there is (`ask`).
  const [askAgain, setAskAgain] = useState(0);
  const [region, setRegion] = useState<Record<string, string>>({});
  // Whether a server whose name and address are known already, a plugin's or a well-known one's,
  // shows them as one line (`Known`) until the person changes them.
  const [folded, setFolded] = useState(
    (start !== undefined || service !== undefined) && fillInWords(draft.url) === null,
  );
  // Whether the person picked a service here: its line takes the keyboard from the logo that went.
  const [picked, setPicked] = useState(false);
  // The field the keyboard goes to once the form is enabled again after a refusal.
  const [focusRequest, setFocusRequest] = useState<{ field: Field } | null>(null);
  const displayNameInput = useRef<HTMLInputElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const urlInput = useRef<HTMLInputElement>(null);
  const keyInput = useRef<HTMLInputElement>(null);
  const headerInput = useRef<HTMLInputElement>(null);
  const inputs: Record<Field, RefObject<HTMLInputElement | null>> = {
    displayName: displayNameInput,
    name: nameInput,
    url: urlInput,
    apiKey: keyInput,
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

  // Asks whether the address offers a sign-in, once typing settles on a whole address: only a new
  // connection, only an owner's or admin's dialog (the API refuses anyone else), one ask at a time.
  // An address filled in from a plugin's that breaks its rules is asked nothing: the ask connects
  // to the host it names.
  const offer = offerFor(asked, draft.url);
  const chooseOffered = useEffectEvent((answer: SignInOffer) => {
    setAsked(answer);
    // A server with no sign-in, or that could not be asked, leaves the key as the one way, whatever
    // was chosen for another address.
    if (answer.kind !== 'offered') setDraft((last) => withAuth(last, 'api_key', start));
    else if (!authChosen) setDraft((last) => withAuth(last, 'oauth'));
  });
  // An address already known is whole: it waits for no typing to settle.
  const settles = useEffectEvent(() => (folded ? 0 : 600));
  const workspaceId = workspace.id;
  const template = start?.template ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `askAgain` asks the same address again.
  useEffect(() => {
    if (editing || !asksForSignIn(draft.url)) return;
    if (pluginAddressProblem(template, draft.url) !== null) return;
    const url = draft.url;
    let current = true;
    const timer = setTimeout(() => {
      setAsked({ kind: 'asking', url });
      void mcpConnectionsService.signInOptions({ id: workspaceId }, url).then((answer) => {
        if (!current) return;
        chooseOffered(offerOf(url, answer));
      });
    }, settles());
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [draft.url, editing, template, workspaceId, askAgain]);

  const focusField = useEffectEvent((field: Field) => inputs[field].current?.focus());
  useEffect(() => {
    if (focusRequest !== null) focusField(focusRequest.field);
  }, [focusRequest]);

  // How the server is signed in to is not known yet, and the person chose no way: no key is asked.
  const waiting = !editing && !authChosen && (offer.kind === 'unasked' || offer.kind === 'asking');

  /**
   * What is wrong before sending: the form's own rules, and for a plugin's server, an address held
   * to the plugin's, each part it leaves filled in as its place allows (`pluginAddressProblem`).
   */
  function formProblems(next: McpDraft): McpProblems {
    const problems = { ...mcpFormProblems(next, editing) };
    // A key not asked for yet is not missing: the server is asked first how it is signed in to.
    if (waiting) delete problems.apiKey;
    if (start === undefined || problems.url !== undefined) return problems;
    const address = pluginAddressProblem(start.template, next.url);
    return address === null ? problems : { ...problems, url: address };
  }

  function change(next: McpDraft) {
    setDraft(next);
    if (tried) setMessages(formProblems(next));
  }

  /** Shows what is wrong, and takes the keyboard to the first field it is about. */
  function refuse(next: McpProblems) {
    setMessages(next);
    const field = FIELD_ORDER.find((name) => next[name] !== undefined);
    // What is wrong in what is folded away has to be seen.
    if (FOLDED_FIELDS.some((name) => next[name] !== undefined)) setFolded(false);
    if (field) setFocusRequest({ field });
  }

  /** Forgets how the server is signed in to, and asks it again, even at the same address. */
  function ask() {
    setAsked({ kind: 'unasked' });
    setAskAgain((count) => count + 1);
  }

  /** The key is sent: nothing on the page keeps it. */
  const forgetKey = () => setDraft((last) => ({ ...last, apiKey: '' }));

  async function add() {
    const to = draft.auth === 'oauth' && offer.kind === 'offered' ? offer : null;
    const answer = await mcpConnectionsService.add(workspace, draft);
    if (answer.kind === 'added' && to !== null) {
      void onSaved();
      // Added: now the sign-in, which leaves the page. One that cannot start leaves the connection
      // listed, with Sign in on it, and so does a dialog closed meanwhile.
      if (!stillOpen()) return;
      const started = await mcpConnectionsService.startSignIn(
        workspace,
        answer.connection.connectionId,
        to,
      );
      if (!stillOpen()) return;
      if (started.kind === 'started' && goToSignIn(started.url)) return;
      setPending(false);
      setSignInError(
        signInStartWords(started.kind === 'started' ? { kind: 'unsafe-address' } : started),
      );
      setSaved(answer.connection);
      return;
    }
    setPending(false);
    if (answer.kind === 'added') {
      forgetKey();
      setSaved(answer.connection);
      void onSaved();
      return;
    }
    refuse(
      answer.kind === 'invalid'
        ? answer.messages
        : answer.kind === 'name-taken'
          ? { name: messagesForMcpAnswer(answer) }
          : { form: messagesForMcpAnswer(answer) },
    );
  }

  async function edit(connection: McpConnection) {
    let latest = connection;
    const changes = changesOf(latest, draft);
    if (Object.keys(changes).length > 0) {
      const answer = await mcpConnectionsService.edit(workspace, latest.connectionId, changes);
      if (answer.kind !== 'edited') {
        setPending(false);
        refuse(
          answer.kind === 'invalid' ? answer.messages : { form: messagesForMcpAnswer(answer) },
        );
        return;
      }
      latest = answer.connection;
      forgetKey();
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

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || unsaid) return;
    setTried(true);
    const problems = formProblems(draft);
    if (Object.keys(problems).length > 0) {
      refuse(problems);
      return;
    }
    // Nothing is sent before the server said how it is signed in to: no key was asked for yet.
    if (waiting) return;
    setMessages({});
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
      ? `Edit ${mode.connection.displayName}`
      : start !== undefined
        ? `Connect ${start.draft.displayName}`
        : folded
          ? `Connect ${draft.displayName}`
          : 'Add an MCP';
  // The service the form was started from, while it still carries its name.
  const chosen = MCP_CATALOGUE.find((entry) => entry.name === draft.displayName);
  // Whose server it is, as the address typed says; a logo only where its host is the vendor's.
  const brand = brandOfMcp(draft.url);
  const host = hostOfMcp(draft.url);
  // What is worth saying of the address: parts to fill in, or that it is no longer the plugin's.
  const addressNote =
    fillInWords(draft.url) ??
    (start === undefined ? null : pluginAddressNote(start.template, draft.url)) ??
    (editing ? URL_HINT : null);
  const signInStatus = !editing && <SignInStatus offer={offer} onAskAgain={ask} />;
  const choice = headerChoiceOf(draft);
  // A sign-in waits until the person can read whose account which server will use, and a key until
  // the server has said whether it takes a sign-in.
  const unsaid =
    !editing &&
    (waiting ? offer.kind === 'asking' : draft.auth === 'oauth' && offer.kind !== 'offered');
  const signsIn = !editing && draft.auth === 'oauth' && offer.kind === 'offered';
  // The key's form is shown, so the other way in is the sign-in.
  const keyed = draft.auth === 'api_key' && !waiting;
  const otherSite = offer.kind === 'offered' ? otherSiteWarning(offer) : null;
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
      // Chrome honours a prevented `cancel` once per user action, so a second Escape mid-save
      // closes the element anyway: the page's state follows the dialog. A save still running
      // finishes and its `onSaved` still reads the list; nothing opens again. The close the
      // effect's own cleanup queued arrives with the dialog open again, and is not one.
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
          {(editing || start !== undefined) && host !== null && (
            <p className="mcp-dialog-line">{host}</p>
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
          onDone={onClose}
        />
      ) : (
        <>
          {/* A service's own line says what it is for. */}
          {!editing && !(folded && start === undefined) && (
            <p className="factory-dialog-intro">{MCP_DIALOG_INTRO}</p>
          )}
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
          <form className="form" noValidate onSubmit={(event) => void submit(event)}>
            {!editing && start === undefined && (
              <fieldset
                className="field"
                disabled={pending}
                aria-describedby={`${id}-catalogue-hint`}
              >
                <legend className={folded ? 'sr-only' : 'label'}>
                  {folded ? (chosen?.name ?? 'Service') : 'Start from'}
                </legend>
                {!folded && (
                  <div className="mcp-services">
                    {MCP_CATALOGUE.map((entry) => (
                      <button
                        key={entry.id}
                        type="button"
                        className="mcp-service"
                        aria-pressed={chosen?.id === entry.id}
                        onClick={() => {
                          setNameTyped(false);
                          setAuthChosen(false);
                          setFolded(true);
                          setPicked(true);
                          // The one already chosen has the same address: its answer is let go of
                          // with what was made of it, so it is asked for again.
                          ask();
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
                )}
                <p id={`${id}-catalogue-hint`} className="hint" role="status">
                  {chosen === undefined
                    ? 'Or type a server’s address below.'
                    : `${chosen.what}. ${chosen.line}`}
                </p>
                {chosen?.regions !== undefined && (
                  <div className="field">
                    <label className="label" htmlFor={`${id}-region`}>
                      Region
                    </label>
                    <select
                      id={`${id}-region`}
                      className="input select"
                      value={region[chosen.id] ?? chosen.regions[0] ?? ''}
                      onChange={(event) => {
                        const value = event.target.value;
                        setRegion((last) => ({ ...last, [chosen.id]: value }));
                        change({ ...draft, url: draftFromCatalogue(draft, chosen, value).url });
                      }}
                    >
                      {chosen.regions.map((each) => (
                        <option key={each} value={each}>
                          {each}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </fieldset>
            )}
            {folded ? (
              <Known
                draft={draft}
                owner={ownerWords(draft.owner, ownerName(draft.owner))}
                disabled={pending}
                takesKeyboard={picked}
                onChange={() => {
                  setFolded(false);
                  setFocusRequest({ field: 'displayName' });
                }}
              >
                {signInStatus}
              </Known>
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
                      disabled={pending}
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
                      disabled={pending}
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
                    disabled={pending}
                    onChange={(event) => change({ ...draft, url: event.target.value })}
                  />
                  <div id={`${id}-url-hint`} className="mcp-address-hint">
                    {addressNote !== null && (
                      <p className="hint">
                        <Words text={addressNote} />
                        {editing &&
                          draft.auth === 'oauth' &&
                          ' Changing it forgets its sign-in: sign in again after.'}
                      </p>
                    )}
                    {signInStatus}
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
                    disabled={pending}
                    onChange={(event) => change({ ...draft, apiKey: event.target.value })}
                  />
                  <p id={`${id}-apiKey-hint`} className="hint">
                    {start?.keyHint != null && (
                      <>
                        <Words text={start.keyHint} />{' '}
                      </>
                    )}
                    {editing ? KEY_EDIT_HINT : KEY_ADD_HINT}
                  </p>
                  {fieldError('apiKey')}
                </div>

                <fieldset className="field" disabled={pending}>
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
                  disabled={pending}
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
                disabled={pending}
                onChange={change}
              />
            ) : (
              <Grants factories={factories} draft={draft} disabled={pending} onChange={change} />
            )}

            {signsIn && (
              <div role="note">
                <NoticeCard tone="caution" title={ACTS_AS_YOU}>
                  <p>{accountUseWords(offer)}</p>
                  {otherSite !== null && (
                    <p className="mcp-warning">
                      <TriangleAlert size={14} aria-hidden="true" />
                      {otherSite}
                    </p>
                  )}
                </NoticeCard>
              </div>
            )}

            {messages.form && (
              <p className="error" role="alert">
                <Words text={messages.form} />
              </p>
            )}

            <div className="actions">
              {!editing && (offer.kind === 'offered' || (waiting && offer.kind === 'asking')) && (
                <button
                  type="button"
                  className="mcp-link mcp-other-way"
                  disabled={pending}
                  onClick={() => {
                    setAuthChosen(true);
                    change(keyed ? withAuth(draft, 'oauth') : withAuth(draft, 'api_key', start));
                  }}
                >
                  {keyed ? USE_SIGN_IN : USE_API_KEY}
                </button>
              )}
              <button type="button" className="button" disabled={pending} onClick={onClose}>
                Cancel
              </button>
              <button
                type="submit"
                className="button primary"
                disabled={pending || unsaid || (current !== null && !editChanges(current, draft))}
              >
                {pending
                  ? editing
                    ? 'Saving…'
                    : signsIn
                      ? 'Opening the sign-in…'
                      : 'Connecting…'
                  : editing
                    ? 'Save'
                    : signsIn
                      ? signInWithLabel(draft.url)
                      : 'Connect'}
              </button>
            </div>
          </form>
        </>
      )}
    </dialog>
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
  onChange,
  children,
}: {
  draft: McpDraft;
  owner: string;
  disabled: boolean;
  /** What the person pressed to get here is gone: the keyboard goes to Change. */
  takesKeyboard: boolean;
  onChange: () => void;
  /** How the server is signed in to. */
  children: ReactNode;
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
        {children}
      </div>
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

/**
 * How the server is signed in to, on one line whose room it keeps: not asked, being asked, offered,
 * not offered or not asked, each with why, and Try again where asking again could end otherwise.
 */
function SignInStatus({ offer, onAskAgain }: { offer: SignInOffer; onAskAgain: () => void }) {
  return (
    <div className="mcp-sign-in" data-kind={offer.kind} role="status">
      {offer.kind === 'unasked' ? (
        NOT_ASKED_SIGN_IN
      ) : offer.kind === 'asking' ? (
        <>
          <LoaderCircle className="mcps-spin" size={14} aria-hidden="true" />
          {ASKING_SIGN_IN}
        </>
      ) : offer.kind === 'offered' ? (
        <>
          <Check className="mcps-drawn" size={14} aria-hidden="true" />
          {signInOffered(offer.signInHost)}
        </>
      ) : (
        <span>
          {offer.kind === 'not-offered' ? (
            noSignInWords(offer.reason)
          ) : (
            <Words text={signInUnknownWords(offer.why)} />
          )}
          {mayAskAgain(offer) && (
            <>
              {' '}
              <button type="button" className="mcp-link" onClick={onAskAgain}>
                {TRY_AGAIN}
              </button>
            </>
          )}
        </span>
      )}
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
  onDone,
}: {
  connection: McpConnection;
  relayConfigured?: boolean;
  place: McpHealthPlace;
  /** Why a connection just added could not start its sign-in, or null. */
  signInError: string | null;
  onDone: () => void;
}) {
  const { health, tools } = connection;
  const listed = health === 'ok' && tools !== null;
  return (
    <div className="mcp-saved">
      {signInError !== null && (
        <p className="error" role="alert">
          <Words text={signInError} />
        </p>
      )}
      {listed ? (
        <>
          <p role="status">{toolsReadWords(tools.names)}</p>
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
        <button type="button" className="button primary" onClick={onDone} autoFocus>
          Done
        </button>
      </div>
    </div>
  );
}
