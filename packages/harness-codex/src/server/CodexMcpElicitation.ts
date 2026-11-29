import type { ProviderApprovalOption } from '@consola/conversation';
import {
  isMcpElicitationPersistenceField,
  mcpElicitationFieldOptions,
  mcpElicitationFormFields,
  mcpElicitationPersistenceDecision,
  NullableMcpElicitationString,
  toMcpElicitationResponse,
} from '@consola/harness-core/shared/mcpElicitation';
import type { McpElicitationPersistenceDecision } from '@consola/harness-core/shared/mcpElicitation';
import * as Schema from 'effect/Schema';
import type * as EffectCodexSchema from '@consola/codex-protocol/schema';

// The answer is every harness's (harness-core); Codex's card reads its options from it.
export { toMcpElicitationResponse };

const McpElicitationMetadata = Schema.Struct({
  app: Schema.optionalKey(NullableMcpElicitationString),
  app_name: Schema.optionalKey(NullableMcpElicitationString),
  appName: Schema.optionalKey(NullableMcpElicitationString),
  connector_name: Schema.optionalKey(NullableMcpElicitationString),
  connectorName: Schema.optionalKey(NullableMcpElicitationString),
  allowPersistentApproval: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  persist: Schema.optionalKey(
    Schema.NullOr(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
  ),
  target: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        app: Schema.optionalKey(NullableMcpElicitationString),
        name: Schema.optionalKey(NullableMcpElicitationString),
      }),
    ),
  ),
  tool_params: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        app: Schema.optionalKey(NullableMcpElicitationString),
        app_name: Schema.optionalKey(NullableMcpElicitationString),
      }),
    ),
  ),
});
const isMcpElicitationMetadata = Schema.is(McpElicitationMetadata);

export function describeMcpElicitation(
  payload: EffectCodexSchema.McpServerElicitationRequestParams,
): { readonly appName: string; readonly options: ReadonlyArray<ProviderApprovalOption> } {
  const metadata = isMcpElicitationMetadata(payload._meta) ? payload._meta : undefined;
  const appName =
    metadata?.app_name ??
    metadata?.appName ??
    metadata?.app ??
    metadata?.target?.app ??
    metadata?.target?.name ??
    metadata?.tool_params?.app_name ??
    metadata?.tool_params?.app ??
    payload.message.match(/^Allow ChatGPT to use (.+?)\?$/i)?.[1] ??
    metadata?.connector_name ??
    metadata?.connectorName ??
    payload.serverName;
  const persistenceOptions = new Map<McpElicitationPersistenceDecision, string>();
  const persist = metadata?.persist;
  for (const value of typeof persist === 'string' ? [persist] : (persist ?? [])) {
    const decision = mcpElicitationPersistenceDecision(value);
    if (decision) persistenceOptions.set(decision, '');
  }
  if (metadata?.allowPersistentApproval) {
    persistenceOptions.set('acceptAlways', '');
  }

  const form = mcpElicitationFormFields(payload);
  for (const [key, field] of Object.entries(form?.properties ?? {})) {
    for (const option of mcpElicitationFieldOptions(field)) {
      const decision = mcpElicitationPersistenceDecision(option.value);
      if (decision) persistenceOptions.set(decision, option.label ?? '');
    }
    if (field.type === 'boolean' && isMcpElicitationPersistenceField(key, field)) {
      persistenceOptions.set('acceptAlways', field.title ?? '');
    }
  }

  return {
    appName,
    options: [
      { decision: 'cancel', label: 'Cancel' },
      { decision: 'decline', label: 'Decline' },
      ...(persistenceOptions.has('acceptForSession') &&
      toMcpElicitationResponse(payload, 'acceptForSession').action === 'accept'
        ? [
            {
              decision: 'acceptForSession' as const,
              label: persistenceOptions.get('acceptForSession') || 'Always allow this session',
            },
          ]
        : []),
      ...(persistenceOptions.has('acceptAlways') &&
      toMcpElicitationResponse(payload, 'acceptAlways').action === 'accept'
        ? [
            {
              decision: 'acceptAlways' as const,
              label: persistenceOptions.get('acceptAlways') || 'Always allow',
            },
          ]
        : []),
      { decision: 'accept', label: 'Approve' },
    ],
  };
}
