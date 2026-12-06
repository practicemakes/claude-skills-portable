import { Fragment } from 'react';
import Icon from './icons.jsx';
import { GROUPS, TURNS_RED, TURNS_WARM_CTX, TURNS_YELLOW } from './format.js';

// The legend: what each mark on screen means, for the ones a glance can't
// read. Opened from the header's ?, in the side pane like a doc, so a phone
// gets it too — where a mark's hover title never shows. Each sample is drawn
// with the class the real mark uses, so it looks the same here as there.
// Numbers a client module owns are imported; the rest name where they live.
export const HELP = 'walter:help';

const k = (n) => `${n / 1000}k`;
const S = ({ c, children }) => <span className={c}>{children}</span>;

/** @type {[string, [any, string][]][]} */
const SECTIONS = [
  ['Groups', GROUPS.map((g) => [<S c={`g-${g.status}`}>{g.label}</S>, {
    blocked: 'asking you something: a question, a permission, a plan, or an orchestrator\'s reply asking for your go-ahead. Answer in the open session.',
    merged: 'its PR merged with nothing else open or still out: done with. Stop merged stops them all, 5s after the click; until then it is Undo.',
    working: 'running a turn. A reply sent now queues behind it.',
    agents: 'finished a turn with subagents or background work still out, or an orchestrator whose peers are still working, or a peer whose reply hands its next step to its lead; it wakes when they report.',
    done: 'finished a turn and waiting on your review or reply; one you have opened since, here or by its pane in Herdr, goes to the foot, without a dot. Park what you are setting aside.',
    unknown: 'Herdr can\'t tell what it\'s doing.',
    blank: 'never sent a prompt; Stop blank closes them all.',
  }[g.status]])],
  ['A session\'s row', [
    [<><S c="ctx green">42k</S> <S c="ctx yellow">110k</S> <S c="ctx red">160k</S></>,
      'context, coloured as the statusline colours it: yellow from 100k, red from 150k (on a 200K-window model, 60% and 85%). Red offers Hand off.'],
    [<S c="ctx yellow">31⟳</S>,
      `turns, as the statusline's ⟳ counts them. Yellow from ${TURNS_YELLOW} once context is past ${k(TURNS_WARM_CTX)}; red from ${TURNS_RED} once context is yellow. Turns × context is the cost.`],
    [<S c="model off">S5.5</S>, 'the model of its last turn, when its family isn\'t the default in the header. The open session always shows it, dim when it\'s the default.'],
    [<S c="badge urgent">cache 8m</S>, 'the prompt cache expires soon (1h after the last reply). Shown in the last 10 minutes, past 100k context, where a cold restart costs most.'],
    [<S c="badge cold">cold</S>, 'the cache expired; the next turn re-reads the whole context at full price.'],
    [<S c="badge agents">2 agents</S>, 'subagents still out. The session isn\'t really done until they report back.'],
    [<S c="badge agents">bg</S>, 'a background shell or Monitor still out; a done-looking session will wake when it ends.'],
    [<><S c="badge named clear">clear</S> <S c="badge named wait">waiting</S></>, 'an orchestrator\'s last reply names this session: as finished and clearable, or as one it\'s still waiting on.'],
    [<S c="peer">8e</S>, 'its peer tag, the suffix orchestrators name it by, so their replies can be read against the list.'],
    [<><S c="badge ci pass">CI ✓</S> <S c="badge ci fail">CI ✗</S> <S c="badge ci pending">CI …</S></>, 'CI on the PR beside it. A second PR shows its own; past two, +N.'],
    [<S c="badge merged">merged</S>, 'its PR merged and nothing else is open or still out: Stop is safe. These gather in Merged.'],
    [<><S c="badge conflicts">conflicts</S> <S c="badge cold">draft</S></>, 'GitHub won\'t merge the PR as it stands, so there\'s no Merge button.'],
    [<span>12m</span>, 'how long it has been in its current state.'],
    [<span className="unseen" />, 'finished since you last opened it here or moved to its pane in Herdr. Ready for review\'s header counts these as new.'],
  ]],
  ['Header', [
    ['N blocked · N done', 'the sessions that need you; the tab\'s title says the same.'],
    ['session / week bars', 'usage of the 5-hour and weekly windows. The mark is how far through the window the clock is: use past it is spending ahead of pace. A plan with no 5-hour limit shows the week alone. A phone keeps the bars but shows a reset time only for a bar that presses (near the cap, or the session\'s last 30m / the week\'s last day) or the week alone.'],
    ['default opus[1m]', 'the model new sessions start on, from ~/.claude/settings.json. A row on another family is tagged.'],
    ['project  3/6  − +', 'running sessions against the project\'s cap. − stops its longest-idle session, keeping the pane as a slot; + starts one more. A name filters the list.'],
    ['all  nw-orch 2 1  loose', 'one chip per fleet, an orchestrator and its peers; a name narrows the list to it, [ and ] step through. The numbers are what waits on you there (asking, ready): another fleet only counts, never breaks in. Shown once an orchestrator runs.'],
    ['order held · N pending', 'rows keep their places while the pointer moves in the list; N changes land once it rests 2s or leaves.'],
  ]],
  ['An open session', [
    ['History · Screen · Diff', 'the conversation; the pane as it looks now (a blocked session opens here); the branch\'s changes, where a click on a line leaves a comment.'],
    [<button tabIndex={-1}>1. Option</button>, 'a question\'s options: a click sends its digit. "Type something" opens a box for your own answer instead.'],
    [<S c="suggest-sample">↳ run the tests</S>, 'Claude Code\'s suggested next reply. Desktop: the reply box\'s placeholder, Tab takes it. Phone: tap the chip.'],
    ['↩ · Esc · ! · images', 'in the reply box: ↩ sends and ⇧↩ is a new line (More → ⌘↩ sends switches to ⌘↩ only; a phone\'s return is always a new line), Esc cancels a working turn and puts the prompt that started it back in the box (otherwise it leaves the box, and Esc outside a field is Back: a doc closes, then a phone or tablet returns to the list; on an iPad\'s Magic Keyboard, remap Caps Lock to Escape), a leading ! runs a shell command, and images or .md, .txt, .json and .log files can be pasted, or dropped anywhere in the window.'],
    ['queued · not seen yet', 'a reply sent mid-turn waits in Claude Code\'s queue; one not yet in the transcript can be put back.'],
    ['✎', 'rename the session.'],
    ['⧉', 'copy the message.'],
  ]],
  ['Phone icons', [
    [<Icon name="send" />, 'send the reply.'],
    [<Icon name="image" />, 'attach an image.'],
    [<Icon name="shell" />, 'a shell in the session\'s directory, for logins and prompts it needs you to run. A dot: one is running.'],
    [<Icon name="cancel" />, 'interrupt the running turn (Esc); the conversation stays.'],
    [<Icon name="clear" />, 'Clear (under ⋯): /clear, fresh context in the same process. Click twice.'],
    [<Icon name="restart" />, 'Restart: exit and start Claude again in the pane, for fresh context, reconnected MCP servers, new skills and hooks.'],
    [<Icon name="stop" />, 'Stop: exit Claude and close the pane, 5s after the click; until then the button is Undo. It stays resumable under Stopped. Merge waits the same 5s.'],
    ['⋯', 'more: permission mode, Hand off, /commands, keys for a question; on an orchestrator, Hand off fleet and Stop fleet end it with its peers, once none is busy.'],
  ]],
];

export default function Help({ onClose }) {
  return (
    <div className="doc-pane help">
      <div className="viewer-head"><span className="path">How to read Walter</span><button onClick={onClose}>close</button></div>
      <p className="dim">Pick a session on the left to open it. What's here is what a glance at the marks can't tell you; every button also says what it does when hovered.</p>
      {SECTIONS.map(([title, items]) => (
        <Fragment key={title}>
          <h3>{title}</h3>
          <dl>{items.map(([mark, text], i) => <Fragment key={i}><dt>{mark}</dt><dd>{text}</dd></Fragment>)}</dl>
        </Fragment>
      ))}
    </div>
  );
}
