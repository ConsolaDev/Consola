import { Check, LoaderCircle } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { ActAs, SecretProblems, ServiceMethod } from '../domain/mcpActAs';
import {
  accessKeptWords,
  ACTS_AS_TITLE,
  actsAsIdentity,
  actsNowWords,
  ASK_WHO,
  CHANGE_ACTS_AS,
  CHOOSE_ACT_AS,
  connectionHealthWords,
  credentialsWords,
  maySaveAnyway,
  needLabel,
  needOf,
  needWhy,
  oldCredentialWords,
  SAVE_ANYWAY,
  saveAnywayWords,
  SAVED_ANYWAY,
  SERVICE_ACCOUNT_STAYS,
  SIGN_IN,
  SHOW_AGAIN,
  SHOW_AGAIN_FAILED,
  SHOWING_AGAIN,
  SIGN_IN_FAILED,
  SIGN_IN_NOT_OPENED,
  SIGN_IN_NOT_OPENED_HINT,
  signInStartWords,
  submitWords,
  NOTHING_CHANGED,
  USE_SERVICE_ACCOUNT,
} from '../domain/mcpConnectionMessages';
import {
  actsAsNoOne,
  draftOf,
  forgetsSecrets,
  isCrossed,
  keyHeaderProblem,
  startOn,
  withKeyOption,
} from '../domain/mcpConnections';
import type { ActsAsStart, KeyHeader, McpConnection } from '../domain/mcpConnections';
import type { Me } from '../domain/me';
import { mcpConnectionsService } from '../services/mcpConnections';
import { goToSignIn } from '../services/mcpSignInAddress';
import { ActAsFace, ActAsForm } from './ActAs';
import { DrawerSection } from './DetailDrawer';
import { Words } from './McpConnections';
import { NoticeCard } from './NoticeCard';
import { useActAs } from './useActAs';
import { useLeaving } from './useLeaving';
import { useStillOpen } from './useStillOpen';
import './ActAs.css';

const SERVICE_ACCOUNT_START: ActsAsStart = { actAs: 'service_account', method: null };
const PERSON_START: ActsAsStart = { actAs: 'person', method: null };
const NO_START: ActsAsStart = { actAs: null, method: null };

/**
 * Who a connection acts as, in its drawer, and for owners and admins the way to change it: the same
 * question as a new connection's, in place (`ChangeActsAs`). One that acts as no one offers both
 * ways at once; one that waits for something offers that first.
 */
export function ActsAsSection({
  me,
  workspaceId,
  connection,
  canManage,
  held,
  quietSignIn,
  said,
  changing,
  nameOf,
  personOf,
  onAsk,
  onClose,
  onBusy,
  onSaid,
  onShow,
  onReload,
}: {
  me: Me;
  workspaceId: string;
  connection: McpConnection;
  canManage: boolean;
  /** Something else in the drawer is under way or being asked. */
  held: boolean;
  /** Signing in again would end as the last one did, so it is no main action. */
  quietSignIn: boolean;
  /** Said under it, once it changed. */
  said: string | null;
  /** The question is open, started so. */
  changing: ActsAsStart | null;
  nameOf: (factoryId: string) => string;
  personOf: (personId: string) => string | null | undefined;
  onAsk: (start: ActsAsStart) => void;
  onClose: () => void;
  /** A change is under way, which has still to say how it ended; or is over. */
  onBusy: (busy: boolean) => void;
  onSaid: (words: string) => void;
  onShow: (connection: McpConnection) => void;
  /** Reads the connection again, and answers whether what it read is shown. */
  onReload: () => Promise<boolean>;
}) {
  const identity = actsAsIdentity(connection, personOf);
  const need = needOf(connection);
  const noOne = actsAsNoOne(connection);
  // What keeps it from working, where it acts as someone: to a member, with who to ask.
  const why =
    need === null || noOne
      ? null
      : canManage
        ? needWhy(need, connection)
        : connectionHealthWords(connection, 'member');
  const person = connection.actsAs === me.user.id ? me.user : { name: identity.name, image: null };
  // Counts the questions asked: one shown again starts from nothing typed.
  const [round, setRound] = useState(0);
  const asked = useRef<HTMLDivElement>(null);
  const wasChanging = useRef(false);

  // The question takes the keyboard as it opens; answered, it goes back to the first button here.
  useEffect(() => {
    if (wasChanging.current && changing === null) {
      asked.current?.querySelector<HTMLButtonElement>('button')?.focus();
    }
    wasChanging.current = changing !== null;
  }, [changing]);

  return (
    <DrawerSection title={ACTS_AS_TITLE}>
      {changing !== null ? (
        <ChangeActsAs
          key={round}
          me={me}
          workspaceId={workspaceId}
          connection={connection}
          start={changing}
          nameOf={nameOf}
          personOf={personOf}
          onClose={onClose}
          onBusy={onBusy}
          onChanged={(changed, words) => {
            onSaid(words);
            onClose();
            onShow(changed);
          }}
          onReload={onReload}
          onAgain={async () => {
            const read = await onReload();
            if (read) setRound((last) => last + 1);
            return read;
          }}
        />
      ) : (
        <>
          <div className="act-as-now" data-waits={need !== null || undefined}>
            <ActAsFace kind={identity.kind} person={person} size={32} />
            <div className="act-as-now-text">
              <span className="act-as-now-name">{identity.name}</span>
              <span className="act-as-now-how">{why ?? identity.how}</span>
            </div>
            {canManage && (
              <div ref={asked} className="act-as-now-actions">
                {noOne && connection.auth === 'oauth' ? (
                  <>
                    <button
                      type="button"
                      className="item-button"
                      disabled={held}
                      onClick={() => onAsk(SERVICE_ACCOUNT_START)}
                    >
                      {USE_SERVICE_ACCOUNT}
                    </button>
                    <button
                      type="button"
                      className="item-button"
                      disabled={held}
                      onClick={() => onAsk(PERSON_START)}
                    >
                      {SIGN_IN}
                    </button>
                  </>
                ) : (
                  <>
                    {need !== null && (
                      <button
                        type="button"
                        className={quietSignIn ? 'item-button' : 'item-button primary'}
                        disabled={held}
                        onClick={() => onAsk(startOn(need, connection))}
                      >
                        {needLabel(need, connection)}
                      </button>
                    )}
                    <button
                      type="button"
                      className="item-button"
                      disabled={held}
                      aria-label={`${CHANGE_ACTS_AS}: who agents act as`}
                      onClick={() => onAsk(NO_START)}
                    >
                      {CHANGE_ACTS_AS}
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
          {said !== null && (
            <p className="act-as-said" role="status">
              <Check size={14} aria-hidden="true" />
              {said}
            </p>
          )}
          {noOne && !canManage && <p className="mcps-note">{ASK_WHO}</p>}
          {canManage && identity.kind === 'person' && said === null && (
            <p className="mcps-note">
              {SERVICE_ACCOUNT_STAYS}{' '}
              <button
                type="button"
                className="mcp-link"
                disabled={held}
                onClick={() => onAsk(SERVICE_ACCOUNT_START)}
              >
                {USE_SERVICE_ACCOUNT}
              </button>
            </p>
          )}
        </>
      )}
    </DrawerSection>
  );
}

/**
 * Why a change came to nothing, and whether what was typed may be kept all the same. `sentTo` is what
 * it was sent to: it is said no longer once that is another server, host or way.
 */
type Failure = {
  title: string;
  words: string;
  saveAnyway: boolean;
  sentTo?: string;
  /** The connection is not the one the question was opened on: it is asked again before more. */
  crossed?: boolean;
};

/**
 * Who a connection acts as, changed in place: the question, who keeps their access, what happens to
 * what it used, and one button. New credentials are tried first; what does not work changes nothing,
 * says why, and may be saved all the same. A sign-in leaves for the service's page, and what the
 * connection used stays until the server takes the new one. Escape answers it and goes no further; while
 * something is being tried it does nothing, so how that ended is always said.
 */
function ChangeActsAs({
  me,
  workspaceId,
  connection,
  start,
  nameOf,
  personOf,
  onClose,
  onBusy,
  onChanged,
  onReload,
  onAgain,
}: {
  me: Me;
  workspaceId: string;
  connection: McpConnection;
  start: ActsAsStart;
  nameOf: (factoryId: string) => string;
  personOf: (personId: string) => string | null | undefined;
  onClose: () => void;
  onBusy: (busy: boolean) => void;
  onChanged: (connection: McpConnection, words: string) => void;
  onReload: () => Promise<boolean>;
  /** Reads the connection again and asks the question afresh: answers false when it was not read. */
  onAgain: () => Promise<boolean>;
}) {
  // The connection as it was when the question opened, whatever is read since: what is sent is for
  // the one the person was shown, and the API refuses another address, or another's change.
  const [opened] = useState(connection);
  const { url, connectionId, credentialVersion } = opened;
  const id = useId();
  const stillOpen = useStillOpen();
  const [header, setHeader] = useState<KeyHeader>(() => {
    const { header: name, scheme } = draftOf(opened);
    return opened.auth === 'api_key' ? { header: name, scheme } : { header: '', scheme: 'bearer' };
  });
  const acts = useActAs({
    workspaceId,
    url,
    settleMs: 0,
    startOn: start,
    onOffer: (answer) => {
      if (answer.kind !== 'offered' && answer.kind !== 'not-offered') return;
      setHeader((last) => withKeyOption(last, answer.apiKey));
    },
  });
  const { actAs, method, offer, secrets, token } = acts;
  const [tried, setTried] = useState(false);
  const [pending, setPending] = useState<'change' | 'anyway' | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  // The connection being read again, and that it could not be.
  const [again, setAgain] = useState<'reading' | 'unread' | null>(null);
  const [refused, setRefused] = useState<SecretProblems & { header?: string }>({});
  const form = useRef<HTMLFormElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const submitButton = useRef<HTMLButtonElement>(null);
  const headerInput = useRef<HTMLInputElement>(null);

  // It takes the keyboard as it opens: on the question, or on its safe answer where it is already
  // answered by signing in.
  const onCancel = start.actAs === 'person';
  useEffect(() => {
    if (onCancel) cancel.current?.focus();
    else {
      const cards = form.current?.querySelectorAll<HTMLInputElement>('.act-as-card input');
      const at = [...(cards ?? [])].find((card) => card.checked) ?? cards?.[0];
      at?.focus();
    }
  }, [onCancel]);

  // Off while it tries, the button loses the keyboard: what failed gives it back.
  const wasPending = useRef(false);
  useEffect(() => {
    const lost = document.activeElement === null || document.activeElement === document.body;
    if (wasPending.current && pending === null && lost) submitButton.current?.focus();
    wasPending.current = pending !== null;
  }, [pending]);

  useLayoutEffect(() => {
    onBusy(pending !== null);
    return () => onBusy(false);
  }, [pending, onBusy]);

  // A sign-in page that never opens, or that the person came back from, leaves the question usable.
  const leaves = useLeaving((why) => {
    setPending(null);
    if (why === 'not-opened') {
      setFailure({ title: SIGN_IN_NOT_OPENED, words: SIGN_IN_NOT_OPENED_HINT, saveAnyway: false });
    }
  });

  const crossed = failure?.crossed === true;
  const own = actAs === 'service_account' ? acts.problems() : {};
  const headerWrong =
    actAs === 'service_account' && method === 'api_key' ? keyHeaderProblem(header) : null;
  const problems: SecretProblems & { header?: string } = {
    ...(tried ? own : {}),
    ...(tried && headerWrong !== null ? { header: headerWrong } : {}),
    ...refused,
  };

  function settle() {
    setRefused({});
    setFailure(null);
  }

  /** The keyboard goes to the first field that is wrong. */
  function goTo(wrong: SecretProblems & { header?: string }) {
    const { inputs } = acts;
    const first = (['apiKey', 'clientId', 'clientSecret', 'scope'] as const).find(
      (field) => wrong[field] !== undefined,
    );
    if (first !== undefined) inputs[first].current?.focus();
    else if (wrong.header !== undefined) headerInput.current?.focus();
  }

  async function signIn() {
    if (offer.kind !== 'offered') return;
    setPending('change');
    const answer = await mcpConnectionsService.startSignIn({ id: workspaceId }, connectionId, {
      ...offer,
      credentialVersion,
    });
    // A person who closed the drawer meanwhile is sent nowhere.
    if (!stillOpen()) return;
    if (answer.kind === 'started' && goToSignIn(answer.url)) {
      leaves();
      return;
    }
    setPending(null);
    setFailure({
      title: SIGN_IN_FAILED,
      words: signInStartWords(answer.kind === 'started' ? { kind: 'unsafe-address' } : answer),
      saveAnyway: false,
      crossed: isCrossed(answer),
    });
    // What was shown no longer holds: the server is asked again, and the connection read again.
    if (answer.kind === 'sign-in-moved') acts.askAgain();
    if (answer.kind === 'not-found') await onReload();
  }

  async function save(saveAnyway: boolean) {
    // No button sends a secret to another site without the person's word for it, nor from a question
    // that no longer holds.
    if (!acts.maySend || crossed) return;
    setPending(saveAnyway ? 'anyway' : 'change');
    const answer = await mcpConnectionsService.setCredentials(
      { id: workspaceId },
      connectionId,
      method === 'api_key'
        ? { auth: 'api_key', url, credentialVersion, apiKey: secrets.apiKey, ...header }
        : {
            auth: 'client_credentials',
            url,
            credentialVersion,
            tokenHost: token?.tokenHost ?? '',
            clientId: secrets.clientId,
            clientSecret: secrets.clientSecret,
            scope: secrets.scope,
            acceptsOtherSite: acts.trusts,
          },
      saveAnyway,
    );
    if (!stillOpen()) {
      // Closed meanwhile: what changed is still read again, for the list.
      if (answer.kind === 'changed') await onReload();
      return;
    }
    setPending(null);
    if (answer.kind === 'changed') {
      // The secrets are sent: nothing on the page keeps them.
      acts.forget();
      onChanged(answer.connection, saveAnyway ? SAVED_ANYWAY : actsNowWords(method));
      return;
    }
    if (answer.kind === 'invalid') {
      const { apiKey, clientId, clientSecret, scope, header: named, ...rest } = answer.messages;
      const wrong = Object.fromEntries(
        Object.entries({ apiKey, clientId, clientSecret, scope, header: named }).filter(
          ([, words]) => words !== undefined,
        ),
      );
      setRefused(wrong);
      goTo(wrong);
      const [other] = Object.values(rest);
      if (other !== undefined) {
        setFailure({ title: NOTHING_CHANGED, words: other, saveAnyway: false });
      }
      return;
    }
    // Nothing typed for it goes somewhere the person was not shown.
    if (forgetsSecrets(answer)) {
      acts.forget();
      setTried(false);
    }
    setFailure({
      title: NOTHING_CHANGED,
      crossed: isCrossed(answer),
      words: credentialsWords(answer, { url, method, tokenHost: token?.tokenHost ?? null }),
      saveAnyway: maySaveAnyway(answer, method),
      // What was tried is of what it was sent to; that it would go elsewhere is of what is next.
      ...(maySaveAnyway(answer, method) ? { sentTo: acts.sentTo } : {}),
    });
    if (
      answer.kind === 'token-host-moved' ||
      answer.kind === 'other-site' ||
      answer.kind === 'no-client-secret'
    ) {
      acts.askAgain();
    }
    if (answer.kind === 'not-found') await onReload();
  }

  async function showAgain() {
    if (again === 'reading') return;
    setAgain('reading');
    const read = await onAgain();
    // Read, the question is asked afresh in this one's place.
    if (!read && stillOpen()) setAgain('unread');
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending !== null || crossed || !acts.maySend) return;
    settle();
    setTried(true);
    if (actAs === null) {
      setFailure({ title: CHOOSE_ACT_AS, words: '', saveAnyway: false });
      form.current?.querySelector<HTMLInputElement>('.act-as-card input')?.focus();
      return;
    }
    if (actAs === 'person') return void signIn();
    const wrong = { ...own, ...(headerWrong === null ? {} : { header: headerWrong }) };
    if (Object.keys(wrong).length > 0) goTo(wrong);
    else void save(false);
  }

  const shownFailure =
    failure !== null && (failure.sentTo === undefined || failure.sentTo === acts.sentTo)
      ? failure
      : null;
  const kept = [
    accessKeptWords(opened.grants, nameOf),
    actAs === null ? null : oldCredentialWords(opened, actAs, personOf),
  ].filter((words) => words !== null);

  return (
    <form
      ref={form}
      className="act-as-change"
      noValidate
      onSubmit={submit}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        if (pending === null) onClose();
      }}
    >
      <ActAsForm
        me={me.user}
        url={url}
        state={{
          ...acts,
          type: (next) => {
            acts.type(next);
            settle();
          },
          trust: (trusts) => {
            acts.trust(trusts);
            settle();
          },
          chooseMethod: (next: ServiceMethod) => {
            acts.chooseMethod(next);
            settle();
          },
        }}
        problems={problems}
        header={{
          held: header,
          error: problems.header,
          input: headerInput,
          onChange: (next) => {
            setHeader({ header: next.header, scheme: next.scheme });
            settle();
          },
        }}
        keyHint={null}
        disabled={pending !== null || crossed}
        onChoose={(_: ActAs) => settle()}
      />
      {shownFailure !== null && (
        <NoticeCard tone="bad" title={shownFailure.title} role="alert">
          {shownFailure.words !== '' && (
            <p>
              <Words text={shownFailure.words} />
            </p>
          )}
          {shownFailure.crossed && (
            <p>
              {again === 'unread' && `${SHOW_AGAIN_FAILED} `}
              <button
                type="button"
                className="mcp-link"
                aria-disabled={again === 'reading'}
                onClick={() => void showAgain()}
              >
                {again === 'reading' ? SHOWING_AGAIN : SHOW_AGAIN}
              </button>
            </p>
          )}
          {shownFailure.saveAnyway && (
            <p>
              <button
                type="button"
                className="mcp-link"
                disabled={pending !== null || !acts.maySend}
                aria-describedby={`${id}-anyway`}
                onClick={() => void save(true)}
              >
                {pending === 'anyway' ? 'Saving…' : SAVE_ANYWAY}
              </button>
              {': '}
              <span id={`${id}-anyway`}>{saveAnywayWords(opened, method, personOf)}</span>
            </p>
          )}
        </NoticeCard>
      )}
      {kept.length > 0 && (
        <div className="act-as-kept">
          {kept.map((words) => (
            <p key={words}>{words}</p>
          ))}
        </div>
      )}
      <div className="act-as-foot">
        <button
          ref={cancel}
          type="button"
          className="item-button"
          disabled={pending !== null}
          onClick={onClose}
        >
          Cancel
        </button>
        <button
          ref={submitButton}
          type="submit"
          className="item-button primary"
          disabled={
            pending !== null ||
            crossed ||
            !acts.maySend ||
            (actAs === null && offer.kind === 'asking')
          }
        >
          {pending === 'change' && (
            <LoaderCircle className="mcps-spin" size={14} aria-hidden="true" />
          )}
          {pending === 'change'
            ? actAs === 'person'
              ? 'Opening the sign-in…'
              : 'Trying it…'
            : submitWords({ actAs, method, url, adding: false })}
        </button>
      </div>
    </form>
  );
}
