import AsyncButton from './AsyncButton.jsx';

// The claude-skills clone this runs from, when upstream has commits it lacks.
// Nothing shows while it is current: updates are rare, and the header is busy.
/** @param {{ skills: import('../../types').State['skills'], post: (a: string, p: any) => Promise<any>, setMsg: (m: string) => void, setErr: (m: string) => void }} props */
export default function Update({ skills, post, setMsg, setErr }) {
  if (!skills || !skills.behind) return null;
  if (skills.updating) return <span className="hint">updating claude-skills…</span>;
  const n = skills.behind;
  const blocked = skills.dirty ? 'uncommitted changes in the clone; commit or stash them first'
    : skills.ahead ? 'your commits and upstream’s have diverged; rebase by hand' : '';
  const run = async () => {
    try {
      const out = await post('update', {});
      setMsg(`updating claude-skills; Walter restarts itself if the update touched it. Log: ${out.log}`);
    } catch (e) { setErr(`update failed: ${e.message}`); }
  };
  return (
    <AsyncButton className="decide" disabled={!!blocked} pendingLabel="updating…" onClick={run}
      title={blocked || `upstream has ${n} new commit${n === 1 ? '' : 's'}:\n${skills.subjects.join('\n')}`}>
      update claude-skills ({n})
    </AsyncButton>
  );
}
