import type { ConversationRecordStore } from '../../application/ports.js';

/**
 * A session's record as the route answers it, for a test to compare: where it stands, and for a
 * sealed one its facts and the record, parsed back from the text the store keeps. Never for
 * anything but a test: the route itself never parses the record.
 */
export async function answeredRecord(
  records: ConversationRecordStore,
  workspaceId: string,
  sessionId: string,
) {
  const held = await records.recordOf(workspaceId, sessionId);
  if (held.state !== 'sealed') return held;
  const { held: _held, ...facts } = held;
  const text = await records.recordTextOf(workspaceId, sessionId);
  return { ...facts, record: text === null ? null : (JSON.parse(text) as Record<string, unknown>) };
}
