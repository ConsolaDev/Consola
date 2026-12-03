import {
  ArrowUpRight,
  Check,
  IdCardLanyard,
  KeyRound,
  LockKeyhole,
  TriangleAlert,
  UserRoundX,
} from 'lucide-react';
import { useId, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { methodsOf } from '../domain/mcpActAs';
import type { ActAs, SecretProblems, Secrets, Way } from '../domain/mcpActAs';
import type { ServiceAccountGuide } from '../domain/mcpCatalogue';
import {
  accountUseWords,
  ACT_AS_QUESTION,
  ACTS_AS_YOU,
  API_KEY_LABEL,
  ASKING_WAYS,
  BOTH_WAYS,
  CLIENT_ID_LABEL,
  CLIENT_SECRET_LABEL,
  clientSecretOffWords,
  HEADER_BEARER_LABEL,
  HEADER_OTHER_LABEL,
  headerNameHint,
  howSentWords,
  HOW_TO_GET,
  howToGetOf,
  KEY_ACTS_AS,
  METHOD_LEGEND,
  METHOD_WORDS,
  otherSiteWarning,
  otherTokenSiteWarning,
  recommendsWords,
  SCOPES_HINT,
  SCOPES_LABEL,
  serverNameOf,
  SERVICE_ACCOUNT,
  SERVICE_ACCOUNT_LINE,
  SERVICE_ACCOUNT_TAG,
  SIGN_IN_AFTER_ADDRESS,
  SIGN_IN_NOT_KNOWN,
  signInOffWords,
  signInUnknownWords,
  trustWords,
  whereSecretGoes,
  YOU,
  YOU_LINE,
} from '../domain/mcpConnectionMessages';
import type { ActsAsIdentity } from '../domain/mcpConnectionMessages';
import { headerChoiceOf, mayAskAgain, withHeaderChoice } from '../domain/mcpConnections';
import type { KeyHeader, SignInOffer } from '../domain/mcpConnections';
import { hostOfMcp, serviceOf } from '../domain/mcpList';
import type { Me } from '../domain/me';
import { TRY_AGAIN } from '../domain/pluginMessages';
import { Avatar } from './Avatar';
import { Words } from './McpConnections';
import { NoticeCard } from './NoticeCard';
import type { ActAsState } from './useActAs';
import './ActAs.css';

/** Someone agents may act as, drawn the same in the question and in a connection's drawer. */
export function ActAsFace({
  kind,
  person,
  size = 28,
}: {
  kind: ActsAsIdentity['kind'];
  /** The person, where it is one the page knows. */
  person?: Pick<Me['user'], 'name' | 'image'>;
  size?: number;
}) {
  if (kind === 'person' && person !== undefined) return <Avatar user={person} size={size} />;
  const Icon = kind === 'key' ? KeyRound : kind === 'service_account' ? IdCardLanyard : UserRoundX;
  return (
    <span className="act-as-face" data-kind={kind} style={{ width: size, height: size }}>
      <Icon size={Math.round(size * 0.58)} strokeWidth={1.75} aria-hidden="true" />
    </span>
  );
}

/** One answer of the question: a card that is a radio, off with why where it can't be used. */
function Card({
  name,
  group,
  value,
  chosen,
  way,
  line,
  face,
  quiet,
  tag,
  onChoose,
}: {
  name: string;
  group: string;
  value: ActAs;
  chosen: boolean;
  way: Way;
  /** What choosing it means, or why it is off. */
  line: string;
  face: ReactNode;
  /** Beside its name, quieter. */
  quiet?: string;
  tag?: string;
  onChoose: () => void;
}) {
  const id = useId();
  return (
    <label
      className="act-as-card"
      data-chosen={chosen || undefined}
      data-way={way.kind}
      aria-busy={way.kind === 'asking' || undefined}
    >
      <input
        type="radio"
        name={group}
        value={value}
        checked={chosen}
        disabled={way.kind !== 'yes'}
        aria-labelledby={`${id}-name`}
        aria-describedby={`${id}-line ${id}-tag`}
        onChange={onChoose}
      />
      <span className="act-as-card-head">
        {face}
        <span id={`${id}-name`} className="act-as-name">
          {name}
          {quiet !== undefined && <span className="act-as-quiet">{quiet}</span>}
        </span>
        <span className="act-as-mark" aria-hidden="true">
          {chosen && <Check size={11} strokeWidth={3} />}
        </span>
      </span>
      {way.kind === 'asking' ? (
        <span className="act-as-bones" aria-hidden="true">
          <span className="item-bone" />
          <span className="item-bone" />
        </span>
      ) : (
        <span id={`${id}-line`} className="act-as-line">
          {line}
        </span>
      )}
      {tag !== undefined && (
        <span id={`${id}-tag`} className="act-as-tag">
          {tag}
        </span>
      )}
    </label>
  );
}

/**
 * Who agents act as: a service account or the person, side by side, both always shown. The one the
 * server can't do is off, saying why; while it is asked, a card keeps its room with bones in it.
 */
function ActAsQuestion({
  me,
  signIn,
  signInOff: off,
  chosen,
  disabled,
  onChoose,
  children,
}: {
  me: Pick<Me['user'], 'name' | 'image'>;
  signIn: Way;
  /** Why the person can't sign in, where they can't. */
  signInOff: string | null;
  chosen: ActAs | null;
  disabled: boolean;
  onChoose: (actAs: ActAs) => void;
  /** Under the cards: what went wrong asking, with Try again. */
  children?: ReactNode;
}) {
  const group = useId();
  return (
    <fieldset className="field act-as" disabled={disabled}>
      <legend className="label">{ACT_AS_QUESTION}</legend>
      <div className="act-as-cards">
        <Card
          name={SERVICE_ACCOUNT}
          group={group}
          value="service_account"
          chosen={chosen === 'service_account'}
          way={{ kind: 'yes' }}
          line={SERVICE_ACCOUNT_LINE}
          face={<ActAsFace kind="service_account" />}
          tag={SERVICE_ACCOUNT_TAG}
          onChoose={() => onChoose('service_account')}
        />
        <Card
          name={YOU}
          quiet={me.name}
          group={group}
          value="person"
          chosen={chosen === 'person'}
          way={signIn}
          line={off ?? YOU_LINE}
          face={<ActAsFace kind="person" person={me} />}
          onChoose={() => onChoose('person')}
        />
      </div>
      {children}
    </fieldset>
  );
}

/**
 * What a choice asks for, unfolding under the cards. Both stay in the page so it can fold as it
 * unfolds the other; a folded one is out of the keyboard's reach and of a screen reader's.
 */
function Unfold({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div className="act-as-unfold" data-open={open || undefined} inert={!open}>
      <div>{children}</div>
    </div>
  );
}

/** A field of a service account's. A secret one is never shown, nor kept as a login. */
function SecretField({
  id,
  label,
  input,
  value,
  error,
  secret,
  describedBy,
  onChange,
}: {
  id: string;
  label: string;
  input: RefObject<HTMLInputElement | null>;
  value: string;
  error: string | undefined;
  /** What is typed is hidden. */
  secret: boolean;
  describedBy: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="field">
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <input
        ref={input}
        id={id}
        name="mcp-secret"
        className="input mcp-mono"
        type={secret ? 'password' : 'text'}
        value={value}
        aria-invalid={error !== undefined || undefined}
        aria-describedby={`${describedBy}${error === undefined ? '' : ` ${id}-error`}`}
        // `off` is ignored on a password field: this is a new secret, never a login.
        autoComplete={secret ? 'new-password' : 'off'}
        autoCapitalize="off"
        data-1p-ignore
        data-lpignore="true"
        data-bwignore
        spellCheck={false}
        onChange={(event) => onChange(event.target.value)}
      />
      {error !== undefined && (
        <p id={`${id}-error`} className="error">
          <Words text={error} />
        </p>
      )}
    </div>
  );
}

/** How a key is sent, folded away while it is the usual way. */
function KeyHeaderChoice({
  held,
  error,
  input,
  onChange,
}: {
  held: KeyHeader;
  error: string | undefined;
  input: RefObject<HTMLInputElement | null>;
  onChange: (held: KeyHeader) => void;
}) {
  const id = useId();
  const choice = headerChoiceOf(held);
  // Open where there is a header to name.
  const [open, setOpen] = useState(choice === 'other' && held.header === '');
  return (
    <details
      className="act-as-how"
      open={open || error !== undefined}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>{howSentWords(held)}</summary>
      <div className="mcp-choice">
        <label>
          <input
            type="radio"
            name={`${id}-header-choice`}
            checked={choice === 'bearer'}
            onChange={() => onChange(withHeaderChoice(held, 'bearer'))}
          />
          <code className="mcp-code">{HEADER_BEARER_LABEL}</code>
        </label>
        <label>
          <input
            type="radio"
            name={`${id}-header-choice`}
            checked={choice === 'other'}
            onChange={() => onChange(withHeaderChoice(held, 'other'))}
          />
          {HEADER_OTHER_LABEL}
        </label>
      </div>
      {choice === 'other' && (
        <div className="field">
          <label className="label" htmlFor={`${id}-header`}>
            Header name
          </label>
          <input
            ref={input}
            id={`${id}-header`}
            className="input mcp-mono"
            value={held.header}
            placeholder="x-api-key"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={error !== undefined || undefined}
            aria-describedby={`${id}-hint${error === undefined ? '' : ` ${id}-error`}`}
            onChange={(event) => onChange({ ...held, header: event.target.value })}
          />
          <p id={`${id}-hint`} className="hint">
            <Words text={headerNameHint(held.scheme)} />
          </p>
        </div>
      )}
      {error !== undefined && (
        <p id={`${id}-error`} className="error">
          <Words text={error} />
        </p>
      )}
    </details>
  );
}

/** How to get one, at a well-known service: its steps, and the service's own page. */
function HowToGet({ guide }: { guide: ServiceAccountGuide }) {
  return (
    <details className="act-as-how">
      <summary>{HOW_TO_GET}</summary>
      <ol>
        {guide.steps.map((step) => (
          <li key={step}>
            <Words text={step} />
          </li>
        ))}
      </ol>
      <a className="act-as-page" href={guide.page} target="_blank" rel="noreferrer">
        {new URL(guide.page).host}
        <ArrowUpRight size={12} aria-hidden="true" />
        <span className="sr-only">(opens in a new tab)</span>
      </a>
    </details>
  );
}

/**
 * A service account's credentials: an API key, or a client ID and secret where the server takes
 * them, the one its service recommends first, with the one host each is sent to and how to get one.
 */
function ServiceAccountFields({
  url,
  state,
  problems,
  header,
  keyHint,
  disabled,
}: {
  url: string;
  state: ActAsState;
  problems: SecretProblems;
  header: ActAsHeader;
  keyHint: string | null;
  disabled: boolean;
}) {
  const id = useId();
  const { ways, method, secrets, token, offer, inputs } = state;
  const keyed = method === 'api_key';
  const guide = howToGetOf(url, method);
  const service = serviceOf(url);
  const note = service?.serviceAccount.note ?? null;
  const said =
    ways.clientSecret.kind !== 'no'
      ? method === state.recommended && service !== null
        ? recommendsWords(service.name)
        : null
      : offer.kind === 'unknown' || offer.kind === 'unasked' || offer.kind === 'asking'
        ? clientSecretOffWords('unknown')
        : offer.clientSecret.offered
          ? null
          : clientSecretOffWords(offer.clientSecret.reason);
  const set = (field: keyof Secrets) => (value: string) =>
    state.type({ ...secrets, [field]: value });
  const host = keyed ? hostOfMcp(url) : (token?.tokenHost ?? null);
  const otherSite = keyed || token === null ? null : otherTokenSiteWarning(url, token);
  return (
    <fieldset className="act-as-service" disabled={disabled}>
      <legend className="sr-only">{METHOD_LEGEND}</legend>
      <div className="act-as-methods">
        <div className="mcp-segments">
          {methodsOf(state.recommended).map((each) => {
            const off = each === 'client_credentials' && ways.clientSecret.kind !== 'yes';
            return (
              <label
                key={each}
                data-checked={method === each || undefined}
                data-off={off || undefined}
              >
                <input
                  type="radio"
                  name={`${id}-method`}
                  checked={method === each}
                  disabled={off}
                  aria-describedby={`${id}-said`}
                  onChange={() => state.chooseMethod(each)}
                />
                {METHOD_WORDS[each]}
              </label>
            );
          })}
        </div>
        <p id={`${id}-said`} className="hint">
          {offer.kind === 'asking' ? (
            <span className="act-as-bone item-bone" aria-hidden="true" />
          ) : (
            said
          )}
        </p>
      </div>
      {keyed ? (
        <SecretField
          key="api_key"
          id={`${id}-apiKey`}
          label={API_KEY_LABEL}
          input={inputs.apiKey}
          value={secrets.apiKey}
          error={problems.apiKey}
          secret
          describedBy={`${id}-hint`}
          onChange={set('apiKey')}
        />
      ) : (
        <div className="mcp-pair" key="client_credentials">
          <SecretField
            id={`${id}-clientId`}
            label={CLIENT_ID_LABEL}
            input={inputs.clientId}
            value={secrets.clientId}
            error={problems.clientId}
            secret={false}
            describedBy={`${id}-hint`}
            onChange={set('clientId')}
          />
          <SecretField
            id={`${id}-clientSecret`}
            label={CLIENT_SECRET_LABEL}
            input={inputs.clientSecret}
            value={secrets.clientSecret}
            error={problems.clientSecret}
            secret
            describedBy={`${id}-hint`}
            onChange={set('clientSecret')}
          />
        </div>
      )}
      <div id={`${id}-hint`} className="act-as-hints">
        {keyed && keyHint !== null && (
          <p className="hint">
            <Words text={keyHint} />
          </p>
        )}
        {host !== null && (
          <p className="hint act-as-sealed">
            <LockKeyhole size={12} aria-hidden="true" />
            <span>
              {whereSecretGoes(host)}
              {keyed && ` ${KEY_ACTS_AS}`}
            </span>
          </p>
        )}
        {otherSite !== null && (
          <p className="mcp-warning">
            <TriangleAlert size={14} aria-hidden="true" />
            {otherSite}
          </p>
        )}
        {otherSite !== null && token !== null && (
          <label className="act-as-trust">
            <input
              type="checkbox"
              checked={state.trusts}
              onChange={(event) => state.trust(event.target.checked)}
            />
            <span>{trustWords(url, token.tokenHost)}</span>
          </label>
        )}
      </div>
      <div className="act-as-more">
        {keyed && note !== null && <p className="hint">{note}</p>}
        {guide !== null && <HowToGet key={method} guide={guide} />}
        {keyed ? (
          <KeyHeaderChoice
            held={header.held}
            error={header.error}
            input={header.input}
            onChange={header.onChange}
          />
        ) : (
          <details className="act-as-how" open={problems.scope !== undefined || undefined}>
            <summary>{SCOPES_LABEL}</summary>
            <SecretField
              id={`${id}-scope`}
              label={SCOPES_LABEL}
              input={inputs.scope}
              value={secrets.scope}
              error={problems.scope}
              secret={false}
              describedBy={`${id}-scope-hint`}
              onChange={set('scope')}
            />
            <p id={`${id}-scope-hint`} className="hint">
              {SCOPES_HINT}
            </p>
          </details>
        )}
      </div>
    </fieldset>
  );
}

/** How a key is sent, as the form around the question holds it. */
export type ActAsHeader = {
  held: KeyHeader;
  error: string | undefined;
  input: RefObject<HTMLInputElement | null>;
  onChange: (held: KeyHeader) => void;
};

/** Whose account which server will use, before the person leaves to sign in. */
function PersonPanel({ url, offer }: { url: string; offer: SignInOffer }) {
  if (offer.kind !== 'offered') return null;
  const otherSite = otherSiteWarning(offer);
  const note = serviceOf(url)?.signInNote ?? null;
  return (
    <div role="note">
      <NoticeCard tone="caution" title={ACTS_AS_YOU}>
        <p>{accountUseWords(offer)}</p>
        {note !== null && <p>{note}</p>}
        {otherSite !== null && (
          <p className="mcp-warning">
            <TriangleAlert size={14} aria-hidden="true" />
            {otherSite}
          </p>
        )}
      </NoticeCard>
    </div>
  );
}

/** Why You is off, or null: the server's answer, that it was not asked, or could not be. */
function signInOff(offer: SignInOffer, url: string): string | null {
  switch (offer.kind) {
    case 'unasked':
      return SIGN_IN_AFTER_ADDRESS;
    case 'not-offered':
      return signInOffWords(offer.reason, serverNameOf(url));
    case 'unknown':
      return SIGN_IN_NOT_KNOWN;
    default:
      return null;
  }
}

/**
 * The question of who agents act as, and what the answer asks for: a service account's credentials,
 * or whose account a sign-in gives them. The same in the Add dialog and in a connection's drawer.
 */
export function ActAsForm({
  me,
  url,
  state,
  problems,
  header,
  keyHint,
  disabled,
  onChoose,
}: {
  me: Pick<Me['user'], 'name' | 'image'>;
  url: string;
  state: ActAsState;
  problems: SecretProblems;
  header: ActAsHeader;
  /** What a plugin says the key is, or null. */
  keyHint: string | null;
  disabled: boolean;
  onChoose?: (actAs: ActAs) => void;
}) {
  const { offer, actAs } = state;
  const off = signInOff(offer, url);
  return (
    <div className="act-as-form">
      <ActAsQuestion
        me={me}
        signIn={offer.kind === 'unasked' ? { kind: 'no' } : state.ways.signIn}
        signInOff={off}
        chosen={actAs}
        disabled={disabled}
        onChoose={(chosen) => {
          state.choose(chosen);
          onChoose?.(chosen);
        }}
      >
        {(offer.kind === 'unknown' || mayAskAgain(offer)) && (
          <p className="hint act-as-retry">
            {offer.kind === 'unknown' && (
              <>
                <Words text={signInUnknownWords(offer.why)} />{' '}
              </>
            )}
            <button type="button" className="mcp-link" onClick={state.askAgain}>
              {TRY_AGAIN}
            </button>
          </p>
        )}
      </ActAsQuestion>
      <p className="sr-only" role="status">
        {offer.kind === 'asking' ? ASKING_WAYS : offer.kind === 'unasked' ? '' : (off ?? BOTH_WAYS)}
      </p>
      <Unfold open={actAs === 'service_account'}>
        <ServiceAccountFields
          url={url}
          state={state}
          problems={problems}
          header={header}
          keyHint={keyHint}
          disabled={disabled}
        />
      </Unfold>
      <Unfold open={actAs === 'person'}>
        <PersonPanel url={url} offer={offer} />
      </Unfold>
    </div>
  );
}
