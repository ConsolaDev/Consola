/**
 * Consola's sandbox link card (42.49, CON-217), drawn in the place of the `consola_sandbox_link`
 * tool's row. The row is the agent's to write, so the card takes nothing from it but the port: the
 * link's address, who may open it, when it ends and whether it has are what the embedding app read
 * from its own server (`ConversationSandboxLinks`), and the one choice it offers, sharing the link
 * with the workspace, is the person's, made here and sent by the app, never by the agent.
 */
import type { OrchestrationV2TurnItem } from '@consola/conversation';
import { Button } from '@radix-ui/themes';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

import { unavailable } from '../composer/unavailable.ts';
import { ItemHeader, ItemRow } from '../items/parts.tsx';
import { openHrefAllowed } from './sandboxLinks.ts';
import type {
  ConversationSandboxLinks,
  SandboxLinkFacts,
  SandboxLinkScope,
} from './sandboxLinks.ts';

type DynamicToolItem = Extract<OrchestrationV2TurnItem, { readonly type: 'dynamic_tool' }>;

/**
 * How long the share question's yes stays disabled once drawn, as an app's question's does
 * (`ASK_ARMING_MS`): a press already under way when the question opened does not answer it.
 */
export const SANDBOX_LINK_ARMING_MS = 700;

/** The most of a link's address the card draws: an address, never a page of text. */
const ADDRESS_MAX = 2048;

const SCOPE_WORDS: Record<SandboxLinkScope, string> = {
  person: 'Only you can open it.',
  workspace: 'Anyone in your workspace can open it.',
};

/** When the sandbox ends at the latest, in the page's own words for a date and a time. */
function endsByText(endsBy: number): string | null {
  const at = new Date(endsBy * 1000);
  if (!Number.isFinite(at.getTime())) return null;
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(at);
}

/** What refused a change of who may open the link, in words. */
function failureText(failure: unknown): string {
  const message = failure instanceof Error ? failure.message.trim() : '';
  return message === '' ? 'Who can open it did not change, and no reason was given.' : message;
}

/** Whether the row is still on its way: its link may not be read yet. */
const stillRunning = (status: DynamicToolItem['status']): boolean =>
  status === 'pending' || status === 'running' || status === 'waiting';

export function SandboxLinkCard({
  item,
  port,
  links,
}: {
  readonly item: DynamicToolItem;
  readonly port: number;
  readonly links: ConversationSandboxLinks;
}) {
  const facts = links.links?.find((link) => link.port === port);
  return (
    <ItemRow kind={item.type} status={item.status} tone="work">
      <div className="cui-sandbox-link" data-sandbox-link={port}>
        <ItemHeader label={`Sandbox link · port ${port}`} status={item.status} />
        {facts === undefined ? (
          <div className="cui-item-detail" data-sandbox-link-state="none">
            {links.links === undefined || stillRunning(item.status)
              ? `Waiting for port ${port}'s link…`
              : `No link has been made for port ${port}.`}
          </div>
        ) : (
          <LinkFacts facts={facts} links={links} />
        )}
      </div>
    </ItemRow>
  );
}

function LinkFacts({
  facts,
  links,
}: {
  readonly facts: SandboxLinkFacts;
  readonly links: ConversationSandboxLinks;
}) {
  const running = facts.state === 'open';
  const href = running ? links.openHref(facts.port) : null;
  const endsBy = endsByText(facts.endsBy);
  return (
    <>
      <div className="cui-sandbox-link-address" data-sandbox-link-address="">
        {facts.url.slice(0, ADDRESS_MAX)}
      </div>
      <div className="cui-item-detail" data-sandbox-link-scope={facts.scope}>
        {SCOPE_WORDS[facts.scope]}
      </div>
      <div className="cui-item-detail" data-sandbox-link-state={facts.state}>
        {running
          ? endsBy === null
            ? 'It ends when this session ends.'
            : `It ends when this session ends, by ${endsBy} at the latest.`
          : 'It ended with its session.'}
      </div>
      {running ? (
        <div className="cui-sandbox-link-actions">
          {href !== null && openHrefAllowed(href) ? (
            <a
              className="cui-sandbox-link-open"
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              data-sandbox-link-open=""
            >
              Open
            </a>
          ) : null}
          {facts.canShare ? <ShareChoice facts={facts} links={links} /> : null}
        </div>
      ) : null}
    </>
  );
}

/**
 * Who may open the link, the person's choice: sharing it wider asks first, in place, and its yes is
 * armed only after `SANDBOX_LINK_ARMING_MS`, then takes only a press that began on it (or the keyboard);
 * narrowing it back to the person asks nothing. One change at a time.
 */
function ShareChoice({
  facts,
  links,
}: {
  readonly facts: SandboxLinkFacts;
  readonly links: ConversationSandboxLinks;
}) {
  const [asking, setAsking] = useState(false);
  const [onItsWay, setOnItsWay] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const control = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  /**
   * Whether the keyboard follows the question as it opens or closes: set by the press that opens or
   * closes it, so the keyboard goes to Cancel as the question opens (never to its yes) and back to
   * the control as it closes, and is never taken otherwise.
   */
  const keyboardFollows = useRef(false);

  useLayoutEffect(() => {
    if (!keyboardFollows.current) return;
    keyboardFollows.current = false;
    (asking ? cancel.current : control.current)?.focus();
  }, [asking]);

  const change = (scope: SandboxLinkScope) => {
    if (onItsWay) return;
    setOnItsWay(true);
    setRefusal(null);
    links.setScope(facts.port, scope).then(
      () => {
        setOnItsWay(false);
        keyboardFollows.current = true;
        setAsking(false);
      },
      (failure: unknown) => {
        setOnItsWay(false);
        setRefusal(failureText(failure));
      },
    );
  };

  return (
    <div className="cui-sandbox-link-share">
      {asking ? (
        <ShareQuestion
          port={facts.port}
          onItsWay={onItsWay}
          cancelRef={cancel}
          onShare={() => change('workspace')}
          onCancel={() => {
            if (onItsWay) return;
            keyboardFollows.current = true;
            setRefusal(null);
            setAsking(false);
          }}
        />
      ) : facts.scope === 'person' ? (
        <Button
          ref={control}
          size="1"
          variant="soft"
          data-sandbox-link-share=""
          {...unavailable(onItsWay)}
          onClick={() => {
            if (onItsWay) return;
            keyboardFollows.current = true;
            setRefusal(null);
            setAsking(true);
          }}
        >
          Share with your workspace
        </Button>
      ) : (
        <Button
          ref={control}
          size="1"
          variant="soft"
          color="gray"
          data-sandbox-link-narrow=""
          {...unavailable(onItsWay)}
          onClick={() => change('person')}
        >
          Only me
        </Button>
      )}
      {refusal === null ? null : (
        <div className="cui-sandbox-link-error" role="alert">
          {refusal}
        </div>
      )}
    </div>
  );
}

function ShareQuestion({
  port,
  onItsWay,
  cancelRef,
  onShare,
  onCancel,
}: {
  readonly port: number;
  readonly onItsWay: boolean;
  readonly cancelRef: RefObject<HTMLButtonElement | null>;
  readonly onShare: () => void;
  readonly onCancel: () => void;
}) {
  const [armed, setArmed] = useState(false);
  const pressedOnShare = useRef(false);
  useEffect(() => {
    const timer = setTimeout(() => setArmed(true), SANDBOX_LINK_ARMING_MS);
    return () => clearTimeout(timer);
  }, []);
  const sentence = `Everyone in your workspace will be able to open port ${port}'s link until this session ends.`;
  return (
    <fieldset
      className="cui-sandbox-link-question"
      aria-label="Share this link with your workspace?"
      data-sandbox-link-question=""
    >
      <div>{sentence}</div>
      <div className="cui-sandbox-link-actions">
        <Button
          size="1"
          data-sandbox-link-confirm=""
          data-armed={armed ? '' : undefined}
          {...unavailable(!armed || onItsWay)}
          onPointerDown={() => {
            pressedOnShare.current = armed;
          }}
          onClick={(event) => {
            // A press counts only once armed, and only when it began on this button armed; a click
            // from the keyboard has no press (`detail` 0).
            const fromKeyboard = event.detail === 0;
            if (!armed || onItsWay || (!fromKeyboard && !pressedOnShare.current)) return;
            onShare();
          }}
        >
          Share
        </Button>
        <Button
          ref={cancelRef}
          size="1"
          variant="soft"
          color="gray"
          data-sandbox-link-cancel=""
          {...unavailable(onItsWay)}
          onClick={onCancel}
        >
          Cancel
        </Button>
      </div>
    </fieldset>
  );
}
