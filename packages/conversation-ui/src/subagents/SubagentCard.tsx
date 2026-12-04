/** A subagent's hover card: what its row has no room for. Text alone, and all of it bounded. */
import { useConversationView } from '../context.ts';
import { subagentLine, subagentModel } from './agents.ts';
import type { SubagentFacts } from './agents.ts';
import { useSubagents } from './context.ts';
import { SubagentAvatar } from './SubagentAvatar.tsx';
import { SubagentElapsed } from './SubagentElapsed.tsx';

export function SubagentCard({ agent }: { readonly agent: SubagentFacts }) {
  const { workspaceRoot } = useConversationView();
  const { live, providers } = useSubagents();
  const { step, record, title, status, state, word } = agent;
  const { driver, providerInstanceId } = step.item;
  const model = subagentModel(record, providers);
  const name = providers.find((each) => each.instanceId === providerInstanceId)?.displayName;
  const { text } = subagentLine(agent, workspaceRoot);
  return (
    <>
      <div className="cui-agent-card-head">
        <SubagentAvatar driver={driver} live={live} name={name} status={status} />
        <span className="cui-agent-card-title">{title}</span>
      </div>
      <dl className="cui-agent-card-facts">
        {model === null ? null : (
          <div>
            <dt>Model</dt>
            <dd>
              <span className="cui-agent-card-model">{model.model}</span>
              {model.effort === null ? null : (
                <span className="cui-agent-card-effort">{model.effort}</span>
              )}
            </dd>
          </div>
        )}
        <div>
          <dt>Status</dt>
          <dd>
            <span className="cui-agent-card-word" data-state={state}>
              {word}
            </span>
            <SubagentElapsed agent={agent} live={live} />
          </dd>
        </div>
      </dl>
      {text === '' ? null : <p className="cui-agent-card-text">{text}</p>}
    </>
  );
}
