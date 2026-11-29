/**
 * Codex's `/feedback [reason]` command: t3's `parseCodexFeedbackCommand`, from `client-runtime`'s
 * `state/threadFeedback.ts`. The rest of that file sends the feedback to OpenAI through t3's
 * provider upload (`contracts`' `ProviderUploadFeedbackResult` and the atom command runtime) and
 * words its notices, which this client does not do.
 */

export function parseCodexFeedbackCommand(text: string): { readonly reason?: string } | null {
  const match = /^\/feedback(?:\s+([\s\S]*))?$/iu.exec(text.trim());
  if (!match) {
    return null;
  }
  const reason = match[1]?.trim();
  return reason ? { reason } : {};
}
