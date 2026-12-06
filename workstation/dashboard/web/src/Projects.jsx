// One chip per project, in template order. Clicking a name filters the page to
// the selected projects (none selected = all). Sessions start from + session:
// the chip's + went once orchestrators took to spawning their own.
export default function Projects({ spaces, selected, setSelected }) {
  const toggle = (label) => {
    const next = new Set(selected);
    next.has(label) ? next.delete(label) : next.add(label);
    setSelected(next);
  };
  return (
    <nav id="projects">
      {selected.size > 0 && <button className="chip clear" onClick={() => setSelected(new Set())}>all</button>}
      {(spaces || []).map((s) => (
        <span key={s.label} className={`chip${selected.has(s.label) ? ' on' : ''}${s.open ? '' : ' closed'}`}>
          <button className="name" data-track="filter project" onClick={() => toggle(s.label)} title="show only selected projects">{s.label}</button>
          <span className="n" title="running sessions">{s.sessions}</span>
        </span>
      ))}
    </nav>
  );
}
