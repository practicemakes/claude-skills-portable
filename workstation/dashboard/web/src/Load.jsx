import { useState } from 'react';

// The machine's load beside the usage bars: the 1-minute load average against
// the cores, memory pressure once it isn't normal, and bin/heavy's queue: how
// many heavy jobs run and how many wait. The title lists each job. Hot when
// load passes 1.5× the cores or memory pressure warns; urgent when pressure is
// critical, the point at which heavy starts no new job.
const PRESSURE = { 2: 'mem warn', 4: 'mem critical' };
const LABEL = { device: 'device', jvm: 'jvm', js: 'js' };

const mins = (now, t) => `${Math.max(0, Math.round((now - t * 1000) / 60000))}m`;
const where = (j) => (j.cwd || '').split('/').pop() || '?';

/** @param {{ heavy: import('../../types').Heavy | undefined, now: number }} props */
export default function Load({ heavy, now }) {
  const [open, setOpen] = useState(false);
  if (!heavy) return null;
  const { load, cores, pressure, classes } = heavy;
  const jobs = ['device', 'jvm', 'js'];
  const running = jobs.reduce((n, c) => n + classes[c].held.length, 0);
  const waiting = jobs.reduce((n, c) => n + classes[c].waiting.length, 0);
  const level = pressure >= 4 ? 'urgent' : pressure >= 2 || load > cores * 1.5 ? 'hot' : '';
  const lines = [
    `load ${load.toFixed(1)} on ${cores} cores (1-minute average)`,
    `memory pressure: ${PRESSURE[pressure] || 'normal'}`,
    `heavy jobs, ${classes.total.held.length}/${classes.total.slots} total slots:`,
    ...jobs.flatMap((c) => [
      `  ${LABEL[c]} ${classes[c].held.length}/${classes[c].slots}${classes[c].waiting.length ? `, ${classes[c].waiting.length} waiting` : ''}`,
      ...classes[c].held.map((j) => `    ▶ ${where(j)}: ${j.cmd} (${mins(now, j.since)})`),
      ...classes[c].waiting.map((j) => `    … ${where(j)}: ${j.cmd} (${mins(now, j.since)})`),
    ]),
    'bin/heavy queues builds, tests and device checks across sessions; `heavy status` in a shell',
  ];
  // A phone has no hover, so a tap opens the same lines under the header
  // (11-19: the phone showed "heavy 1" with no way to see whose job it was).
  return (
    <>
      <button type="button" className={`load ${level}`} title={lines.join('\n')} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="usage-label">load</span> {load.toFixed(0)}/{cores}
        {PRESSURE[pressure] && <> · {PRESSURE[pressure]}</>}
        {running > 0 && <> · {running} building</>}
        {waiting > 0 && <> · {waiting} queued</>}
      </button>
      {open && <pre className="load-detail" onClick={() => setOpen(false)}>{lines.join('\n')}</pre>}
    </>
  );
}
