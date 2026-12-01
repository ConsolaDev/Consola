/*
 * The pieces the connection pages share: Connections' overview and its services' pages, and the
 * MCP servers page under Customize, all drawn with `ConnectionsPage.css`.
 */

/**
 * The shape of a list while it loads, so nothing jumps when it arrives: a group's heading and
 * `rows` rows of a tile beside two lines. `label` is what a screen reader hears meanwhile.
 */
export function ConnectionsLoading({
  label = 'Loading connections…',
  rows = 2,
}: {
  label?: string;
  rows?: number;
}) {
  return (
    <div className="connections-group" aria-busy="true">
      <span className="connections-bone" style={{ width: 72, height: 10 }} />
      <ul className="connections-list" aria-hidden="true">
        {Array.from({ length: rows }, (_, row) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the bones are all alike and never move.
          <li key={row} className="connections-service">
            <span className="connections-bone connections-tile" />
            <div className="connections-text bones">
              <span className="connections-bone" style={{ width: '28%', height: 11 }} />
              <span className="connections-bone" style={{ width: '64%', height: 10 }} />
            </div>
          </li>
        ))}
      </ul>
      <span className="connections-sr" role="status">
        {label}
      </span>
    </div>
  );
}
