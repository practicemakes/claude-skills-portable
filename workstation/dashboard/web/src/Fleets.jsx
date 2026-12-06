// One chip per fleet: an orchestrator and the peers it leads. Picking one
// narrows the list to it, so you choose when to switch between epics instead
// of the queues interleaving them; "loose" is every session no orchestrator
// leads. The other fleets only count what waits on you, never break in: on
// 10-23 nw-orch's fleet and orchestrate-rmm-321's shared Needs you, and the
// new one's ask was passed over 11 times while you worked the other.
// [ and ] step through the chips, all → fleets → loose.
export const LOOSE = 'loose';
// An epic's fleet keeps its chip when a successor takes over; a board queue's
// orchestrator has no ticket, so it goes by its name.
export const fleetKey = (lead) => lead.ticket || lead.assignment || lead.name;
/** @param {import('../../types').Row} r @param {Map<string, import('../../types').Row>} rowOf */
export const fleetOfRow = (r, rowOf) => {
  const l = r.orchestrator ? r : r.lead && rowOf.get(r.lead.pane);
  return l ? fleetKey(l) : LOOSE;
};

// A fleet's color, on its chip and as a square before each of its rows, so a
// peer out in Needs you or Ready reads as its fleet's without reading its ↳ lead
// (10-26: acme-425 and acme-550 sat apart from arch-board-orch-3's fold). Kept
// off the status colors. A fleet hashes to its color, and the oldest keeps it
// when two land on one, so a color doesn't move while its fleet runs.
const FLEET_COLORS = ['#14b8a6', '#e8559a', '#f08a24', '#7cb518', '#a0522d'];
/** @param {{ key: string }[]} fleets */
export const fleetColors = (fleets) => {
  const out = new Map();
  const taken = new Set();
  for (const f of fleets) {
    if (f.key === LOOSE) continue;
    let i = [...f.key].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0) % FLEET_COLORS.length;
    for (let n = 0; n < FLEET_COLORS.length && taken.has(i); n++) i = (i + 1) % FLEET_COLORS.length;
    taken.add(i);
    out.set(f.key, FLEET_COLORS[i]);
  }
  return out;
};
/** @param {{ color?: string, name?: string }} props */
export const FleetMark = ({ color, name = undefined }) => (color ? <span className="fleet-mark" style={{ background: color }} title={name ? `fleet ${name}` : undefined} /> : null);

/** @param {{ fleets: { key: string, name: string, asking: number, ready: number }[], focus: string | null, setFocus: (k: string | null) => void, colors: Map<string, string> }} props */
export default function Fleets({ fleets, focus, setFocus, colors }) {
  if (fleets.length < 2) return null;
  return (
    <nav id="fleets">
      <button className={`chip clear${focus ? '' : ' on'}`} data-track="filter fleet all" onClick={() => setFocus(null)} title="every fleet, and the sessions none leads">all</button>
      {fleets.map((f) => (
        <span key={f.key} className={`chip${focus === f.key ? ' on' : ''}`}>
          <button className="name" data-track="filter fleet" onClick={() => setFocus(focus === f.key ? null : f.key)}
            title={f.key === LOOSE ? 'only the sessions no orchestrator leads' : `only ${f.name} and its peers`}><FleetMark color={colors.get(f.key)} />{f.name}</button>
          {f.asking > 0 && <b className="n" style={{ color: 'var(--blocked)' }} title="need you">{f.asking}</b>}
          {f.ready > 0 && <b className="n" style={{ color: 'var(--done)' }} title="ready for review">{f.ready}</b>}
        </span>
      ))}
    </nav>
  );
}

// The chip after (or before) the one on, wrapping through "all".
export const stepFleet = (fleets, focus, by) => {
  const keys = [null, ...fleets.map((f) => f.key)];
  return keys[(keys.indexOf(focus) + by + keys.length) % keys.length];
};
