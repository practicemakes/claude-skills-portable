import { useEffect, useState } from 'react';
import { ago } from './format.js';

// Reboot insurance. Before a restart: the board is snapshotted every minute,
// and a click saves it now. After: an earlier boot's snapshot turns this into
// Restore, which resumes each session in its own pane or space.
export default function Reboot({ reboot, now, post, setMsg, setErr }) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!armed) return undefined;
    const id = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(id);
  }, [armed]);
  if (!reboot) return null;
  const pending = reboot.restorable;

  const save = async () => {
    setBusy(true);
    try {
      const out = await post('snapshot', {});
      setMsg(`snapshot: ${out.saved} resumable sessions saved for after a reboot`);
    } catch (e) { setErr(`snapshot failed: ${e.message}`); }
    setBusy(false);
  };
  const restore = async () => {
    if (!armed) return setArmed(true);
    setArmed(false); setBusy(true);
    setMsg(`resuming ${pending.sessions} sessions, one at a time (~5s each)…`);
    try {
      const out = await post('restore', {});
      const fails = out.failed.map((f) => `${f.name || f.session} (${f.error}; cd ${f.cwd} && claude --resume ${f.session})`).join(', ');
      setMsg(`restored ${out.restored.length}${fails ? `; failed: ${fails}` : ''}. Seeded blank sessions can go with Stop blank.`);
      setErr('');
    } catch (e) { setErr(`restore failed: ${e.message}`); }
    setBusy(false);
  };

  if (pending) {
    return (
      <button className={`primary${armed ? ' armed' : ''}`} onClick={restore} disabled={busy}
        title={`resume the ${pending.sessions} sessions snapshotted ${ago(pending.at * 1000, now)} ago, before the last reboot`}>
        {busy ? 'Restoring…' : armed ? `Confirm restore ${pending.sessions}` : `Restore ${pending.sessions} sessions`}
      </button>
    );
  }
  return (
    // It saves itself every minute, so it reads as status; still clickable.
    <button className="quiet" onClick={save} disabled={busy}
      title="resumable sessions are snapshotted every minute; after a reboot this offers to restore them. Click to save now.">
      {busy ? 'Saving…' : `snapshot ${reboot.saved} · ${ago(reboot.checkedAt, now)}`}
    </button>
  );
}
