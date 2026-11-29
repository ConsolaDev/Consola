import { Check, Copy } from 'lucide-react';
import { useId, useState } from 'react';
import { splitAddresses } from '../domain/members';
import type { InviteOutcome, WorkspaceRole } from '../domain/members';
import { EMAIL_NOT_SENT, messageForInviteOutcome, roleName } from '../domain/memberMessages';
import type { Team } from '../domain/teams';
import type { MyWorkspace } from '../domain/workspace';
import { copyText } from '../services/clipboard';
import { membersService } from '../services/members';

/** A link, in a field that selects on focus, with a Copy button that says when it copied. */
export function LinkCopy({ link }: { link: string }) {
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  return (
    <div className="members-link">
      <input
        className="input members-link-input"
        readOnly
        value={link}
        aria-label="Invite link"
        onFocus={(event) => event.currentTarget.select()}
      />
      <button
        type="button"
        className="settings-button"
        onClick={() => void copyText(link).then((ok) => setCopied(ok ? 'yes' : 'no'))}
      >
        {copied === 'yes' ? (
          <Check size={16} aria-hidden="true" />
        ) : (
          <Copy size={16} aria-hidden="true" />
        )}
        {copied === 'yes' ? 'Copied' : 'Copy'}
      </button>
      {copied === 'no' && (
        <span className="members-error" role="alert">
          Your browser would not copy it. Select the link and copy it yourself.
        </span>
      )}
    </div>
  );
}

type Result = { email: string; outcome: InviteOutcome };

/**
 * Invite people, in place at the top of the page: addresses (one or many), the role they join
 * as, and the teams they join (the first team always). Each address is one invite; the form then
 * lists what each came to, with its link, and says when an email did not go. `onSent` has the
 * page load the list again.
 */
export function InviteForm({
  workspace,
  inviteRoles,
  teams,
  onSent,
  onClose,
}: {
  workspace: MyWorkspace;
  inviteRoles: WorkspaceRole[];
  teams: Team[];
  onSent: () => Promise<void>;
  onClose: () => void;
}) {
  const id = useId();
  const [text, setText] = useState('');
  const [role, setRole] = useState<WorkspaceRole>(
    inviteRoles.includes('member') ? 'member' : (inviteRoles[0] ?? 'member'),
  );
  const [chosen, setChosen] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [results, setResults] = useState<Result[]>([]);
  const [problem, setProblem] = useState<string | null>(null);

  const teamIds = teams.filter((team) => team.first || chosen.includes(team.id)).map((t) => t.id);

  async function send(event: React.FormEvent) {
    event.preventDefault();
    const addresses = splitAddresses(text);
    if (addresses.length === 0) {
      setProblem('Type at least one email address.');
      return;
    }
    setPending(true);
    setProblem(null);
    const sent: Result[] = [];
    for (const email of addresses) {
      const outcome = await membersService.invite({ id: workspace.id }, { email, role, teamIds });
      sent.push({ email, outcome });
      // A refusal that is about the person, not the address, ends the run: the rest would say the same.
      if (
        ['switched', 'signed-out', 'unavailable', 'not-allowed', 'limit'].includes(outcome.kind)
      ) {
        break;
      }
    }
    setResults(sent);
    // What did not go through stays in the field, to fix and send again.
    setText(
      sent
        .filter((r) => r.outcome.kind !== 'invited')
        .map((r) => r.email)
        .concat(addresses.slice(sent.length))
        .join('\n'),
    );
    setPending(false);
    if (sent.some((r) => r.outcome.kind === 'invited' || r.outcome.kind === 'already-invited')) {
      await onSent();
    }
  }

  return (
    <form className="members-card members-form" onSubmit={(event) => void send(event)} noValidate>
      <div className="members-field">
        <label className="settings-option-label" htmlFor={`${id}-emails`}>
          Email addresses
        </label>
        <textarea
          id={`${id}-emails`}
          className="input members-emails"
          rows={3}
          value={text}
          placeholder="name@company.com, another@company.com"
          disabled={pending}
          onChange={(event) => setText(event.target.value)}
          autoComplete="off"
          // The form opens on the person's own click, so the field takes the keyboard.
          autoFocus
        />
        <p className="settings-option-description">Separate addresses with commas or new lines.</p>
      </div>

      <div className="members-field">
        <label className="settings-option-label" htmlFor={`${id}-role`}>
          Role
        </label>
        <select
          id={`${id}-role`}
          className="input select members-role-select"
          value={role}
          disabled={pending}
          onChange={(event) => setRole(event.target.value as WorkspaceRole)}
        >
          {inviteRoles.map((option) => (
            <option key={option} value={option}>
              {roleName(option)}
            </option>
          ))}
        </select>
      </div>

      {teams.length > 0 && (
        <fieldset className="members-field members-teams">
          <legend className="settings-option-label">Teams</legend>
          {teams.map((team) => (
            <label key={team.id} className="members-check">
              <input
                type="checkbox"
                checked={team.first || chosen.includes(team.id)}
                disabled={pending || team.first}
                onChange={(event) =>
                  setChosen((now) =>
                    event.target.checked ? [...now, team.id] : now.filter((x) => x !== team.id),
                  )
                }
              />
              <span>{team.name}</span>
              {team.first && <span className="settings-chip">First team</span>}
            </label>
          ))}
        </fieldset>
      )}

      {problem && (
        <p className="members-error" role="alert">
          {problem}
        </p>
      )}

      <div className="members-buttons">
        <button type="button" className="settings-button" disabled={pending} onClick={onClose}>
          {results.length > 0 ? 'Done' : 'Cancel'}
        </button>
        <button type="submit" className="settings-button accent" disabled={pending}>
          {pending ? 'Sending…' : 'Send invites'}
        </button>
      </div>

      {results.length > 0 && (
        <ul className="members-results" aria-live="polite">
          {results.map(({ email, outcome }) => {
            const failure = messageForInviteOutcome(outcome);
            return (
              <li key={email} className="members-result">
                <span className="members-result-email">{email}</span>
                {outcome.kind === 'invited' ? (
                  <>
                    <span className="members-result-note">
                      {outcome.email === 'sent' ? 'Invited. Email sent.' : EMAIL_NOT_SENT}
                    </span>
                    <LinkCopy link={outcome.link} />
                  </>
                ) : (
                  <span className="members-error" role="alert">
                    {failure}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </form>
  );
}
