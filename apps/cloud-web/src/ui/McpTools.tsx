import { useId, useState } from 'react';
import { READ_TOOLS, TOOLS_SHOWN, WRITE_TOOLS } from '../domain/mcpConnectionMessages';
import type { McpTools } from '../domain/mcpConnections';
import { oneLine } from '../domain/plugins';

/**
 * The tools a check read, as small chips: those the server marks read-only, then those that change
 * things, as the relay took its word. A long list shows its first, with the rest a press away.
 */
export function ToolChips({ names }: { names: McpTools['names'] }) {
  return (
    <div className="mcps-tools">
      <Chips label={READ_TOOLS} tools={names.filter((tool) => tool.readOnly)} />
      <Chips label={WRITE_TOOLS} writes tools={names.filter((tool) => !tool.readOnly)} />
    </div>
  );
}

function Chips({
  label,
  writes = false,
  tools,
}: {
  label: string;
  writes?: boolean;
  tools: McpTools['names'];
}) {
  const id = useId();
  const [all, setAll] = useState(false);
  if (tools.length === 0) return null;
  const shown = all ? tools : tools.slice(0, TOOLS_SHOWN);
  return (
    <div className="mcps-tool-group">
      <p id={id} className="mcps-tool-kind" data-writes={writes || undefined}>
        {label}
        <span className="item-group-count">{tools.length}</span>
      </p>
      <ul className="mcps-chips" aria-labelledby={id}>
        {shown.map((tool) => (
          <li key={tool.name} className="mcps-chip" title={tool.name}>
            {oneLine(tool.name, 80)}
          </li>
        ))}
      </ul>
      {shown.length < tools.length && (
        <button type="button" className="mcp-link" onClick={() => setAll(true)}>
          Show all {tools.length}
        </button>
      )}
    </div>
  );
}
