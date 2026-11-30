import type { ProviderApprovalDecision } from '@consola/conversation';
import * as Schema from 'effect/Schema';

/**
 * How an MCP server's elicitation (a form it asks the person to fill, or a URL to open) is
 * answered from the person's decision on its approval card. MCP's own shapes, so every harness
 * whose CLI forwards an elicitation (Codex's app-server, the Claude Agent SDK) answers it the
 * same way. Pure: no I/O.
 */

/** An elicitation's answer: MCP's `ElicitResult`, as Codex's app-server and Claude take it. */
export interface McpElicitationResponse {
  readonly _meta?: Schema.Json;
  readonly action: 'accept' | 'decline' | 'cancel';
  readonly content?: Schema.Json;
}

export const NullableMcpElicitationString = Schema.NullOr(Schema.String);

export const McpElicitationFormField = Schema.Struct({
  type: Schema.optionalKey(NullableMcpElicitationString),
  title: Schema.optionalKey(NullableMcpElicitationString),
  description: Schema.optionalKey(NullableMcpElicitationString),
  default: Schema.optionalKey(Schema.Json),
  enum: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  enumNames: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  oneOf: Schema.optionalKey(
    Schema.NullOr(
      Schema.Array(
        Schema.Struct({
          const: Schema.String,
          title: Schema.optionalKey(NullableMcpElicitationString),
        }),
      ),
    ),
  ),
});
export const McpElicitationForm = Schema.Struct({
  properties: Schema.optionalKey(Schema.Record(Schema.String, McpElicitationFormField)),
  required: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
});
export const isMcpElicitationForm = Schema.is(McpElicitationForm);

export type McpElicitationPersistenceDecision = Extract<
  ProviderApprovalDecision,
  'acceptForSession' | 'acceptAlways'
>;

export function mcpElicitationPersistenceDecision(
  value: string,
): McpElicitationPersistenceDecision | null {
  const normalized = value.toLowerCase();
  if (normalized.includes('session')) return 'acceptForSession';
  if (
    normalized.includes('always') ||
    normalized.includes('permanent') ||
    normalized.includes('forever') ||
    normalized.includes('persistent')
  ) {
    return 'acceptAlways';
  }
  return null;
}

// Claude hands over the same MCP request with its own envelope; these are the
// only fields the response is built from.
export type McpElicitationResponseInput = {
  readonly mode: string;
  readonly requestedSchema?: unknown;
};

export function mcpElicitationFormFields(payload: McpElicitationResponseInput) {
  if (payload.mode === 'url' || !isMcpElicitationForm(payload.requestedSchema)) {
    return undefined;
  }
  return payload.requestedSchema;
}

export function mcpElicitationFieldOptions(field: typeof McpElicitationFormField.Type) {
  if (field.oneOf) {
    return field.oneOf.map((option) => ({ value: option.const, label: option.title }));
  }
  return (field.enum ?? []).map((value, index) => ({
    value,
    label: field.enumNames?.[index],
  }));
}

export function isMcpElicitationPersistenceField(
  key: string,
  field: typeof McpElicitationFormField.Type,
): boolean {
  return (
    mcpElicitationPersistenceDecision(key) !== null ||
    key.toLowerCase() === 'persist' ||
    mcpElicitationPersistenceDecision(field.title ?? '') !== null ||
    mcpElicitationPersistenceDecision(field.description ?? '') !== null
  );
}

export function toMcpElicitationResponse(
  payload: McpElicitationResponseInput,
  decision: ProviderApprovalDecision,
): McpElicitationResponse {
  if (decision === 'decline' || decision === 'cancel') {
    return { action: decision };
  }

  // Consola cannot answer these itself. `decline` reads as the user's refusal, and Codex's browser
  // plugin saves it as a thread-wide site denial; `cancel` leaves no saved decision.
  if (payload.mode === 'url') {
    return { action: 'cancel' };
  }

  const persist =
    decision === 'acceptForSession'
      ? 'session'
      : decision === 'acceptAlways'
        ? 'always'
        : undefined;
  const form = mcpElicitationFormFields(payload);
  const content: Record<string, Schema.Json> = {};

  for (const [key, field] of Object.entries(form?.properties ?? {})) {
    const options = mcpElicitationFieldOptions(field);
    const chosenOption = options.find((option) =>
      persist
        ? mcpElicitationPersistenceDecision(option.value) === decision
        : /^(?:once|accept|approve|allow)(?:[_\s-]*(?:once(?:[_\s-]*only)?|this[_\s-]*time))?$/i.test(
            option.value.trim(),
          ) && mcpElicitationPersistenceDecision(option.value) === null,
    );
    if (chosenOption) {
      content[key] = chosenOption.value;
    } else if (field.type === 'boolean' && isMcpElicitationPersistenceField(key, field)) {
      content[key] = decision === 'acceptAlways';
    } else if (field.default !== undefined && field.default !== null) {
      content[key] = field.default;
    }
  }

  if (form?.required?.some((key) => !Object.hasOwn(content, key))) {
    return { action: 'cancel' };
  }

  return {
    action: 'accept',
    ...(persist ? { _meta: { persist } } : {}),
    ...(form ? { content } : {}),
  };
}
