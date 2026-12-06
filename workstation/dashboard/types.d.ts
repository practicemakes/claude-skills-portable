// The shapes server.js sends and web/src reads. The code stays JavaScript:
// these are checked through JSDoc (`import('./types').Row`) by `yarn typecheck`,
// so a field renamed on one side is an error instead of a blank on screen.

export type Status = 'working' | 'blocked' | 'done' | 'idle' | 'unknown';

export interface PendingQuestion {
  kind: 'question';
  tool: string;
  questions: {
    question: string;
    header: string;
    multiSelect: boolean;
    options: { label: string; description: string; /** Drawn beside the options, in markdown; absent on most questions. */ preview?: string }[];
  }[];
}

export interface PendingPlan {
  kind: 'plan';
  tool: string;
  detail: string;
}

export interface PendingPermission {
  kind: 'permission';
  tool: string;
  detail: string;
  description: string | null;
}

export type Pending = PendingQuestion | PendingPlan | PendingPermission;

export interface Menu {
  question: string | null;
  /** The question's start ran off the top of a short pane; `question` is only its tail. */
  clipped: boolean;
  /** Several questions at once: one tab each, then Submit. */
  tabs: { label: string; done: boolean }[];
  /** The tab bar ends in a Submit step, reached with →. */
  submit: boolean;
  /** A multi-select's in-list Next/Submit row: below option `after`, and whether the cursor is on it. */
  listSubmit: { label: string; after: number; cursor: boolean } | null;
  /** A question with previews: a digit only moves the cursor, so a pick is arrows then Enter. */
  preview: boolean;
  /** The preview box's text, as drawn: the cursor option's preview, its markdown rendered. */
  shown?: string | null;
  options: { n: number; label: string; description: string | null; cursor: boolean; /** A multi-select's box; null on a single choice. */ checked: boolean | null }[];
}

export interface PullRequest {
  number: number;
  url: string;
  repo: string;
  /** From gh, once looked up: the branch and title, which name the ticket. */
  head?: string;
  prTitle?: string;
  /** OPEN, MERGED or CLOSED. */
  prState?: string;
  /** GitHub's mergeStateStatus: CLEAN, BLOCKED, DIRTY (a conflict), UNKNOWN… */
  mergeState?: string;
  draft?: boolean;
}

export interface CacheInfo {
  expiresAt: number | null;
  cold: boolean;
  urgent: boolean;
}

/** One Claude session on the board: a row in the list, and the detail pane. */
export interface Row {
  pane: string;
  /** Herdr's agent name: a counter (cc2) or a slug the label hook or Rename gave. */
  name: string;
  space: string;
  status: Status;
  /** No turn has run yet. */
  fresh: boolean;
  /** A known session never sent a prompt: nothing to lose by ending it. */
  blank: boolean;
  focused: boolean;
  sessionId: string | null;
  /** Claude Code's own name for the session, the one peers message it by. */
  peer: string | null;
  /** Sessions this one's last reply says to clear, and those it still waits on. */
  named: { clear: PeerRef[]; waiting: PeerRef[]; held: (PeerRef & { pr: number })[] } | null;
  title: string;
  /** The name given with /rename. */
  customTitle: string | null;
  ticket: string | null;
  /** Its subagents, newest first; running until the parent hears back. */
  agents: Agent[];
  /** Server-side only, while the ticket is resolved: whether it came from the worktree. */
  worktreeTicket?: boolean;
  /** The ticket's Jira page, when it is in a space's Jira project. */
  ticketUrl: string | null;
  ctx: number | null;
  turns: number;
  /** The last turn's model as the statusline shortens it (O5.5); null before the first turn. */
  model: string | null;
  /** Its model's family differs from the default's. */
  modelOff?: boolean;
  ctxBand: 'red' | 'yellow' | 'green' | null;
  ctxToken: string | null;
  pr: PullRequest | null;
  ci: 'fail' | 'pending' | 'pass' | null;
  /** Its PR's place in its repo's merge order (mergeorder.js): only a stack or a fleet file's dependency puts it in one. */
  mergeOrder?: { at: number; of: number; after: { number: number; why: string }[]; chain: number[]; label: string } | null;
  /** Its PR's place in its repo's live lander's queue (landers.js); its Merge is then the lander's. */
  landing?: { pos: number; of: number; state: string; lander: string; pane: string } | null;
  /** A lander's (/land): the repo whose merges it holds (null until its state file names it), and how many it has queued. */
  lander?: { repo: string | null; queued: number };
  /** Its job in bin/heavy's queue: running in a slot, or waiting with `ahead` before it (heavy.js). */
  heavy?: { cls: string; state: 'running' | 'waiting'; since: number; ahead: number; cmd: string } | null;
  /** The session's other PRs still open, each with its CI. */
  morePrs: { number: number; url: string; repo: string; ci: 'fail' | 'pending' | 'pass' | null }[];
  /** Background shells and Monitors launched and not yet reported back. */
  background: { tool: string; what: string; at: string | null }[];
  cwd: string | null;
  lastText: string | null;
  /** Jira moves the last reply leaves to you; triage.jiraMoves. */
  moves?: { key: string; status: string }[];
  lastPrompt: string | null;
  /** When the last prompt reached it (typed, Walter's, a peer's), not a task-notification; ISO. */
  promptAt: string | null;
  /** promptAt, leaving out peers' SendMessages: what unparks an orchestrator. */
  directPromptAt: string | null;
  /** When its queue last moved: a reply typed mid-turn, from anywhere. */
  queueAt?: string | null;
  /** What it is waiting on; only while blocked. */
  pending: Pending | null;
  since: number;
  /** When it was last opened in Walter or its pane visited in Herdr, ms. */
  looked?: number;
  /** Ready for review, and finished after it was last opened or focused. */
  unseen?: boolean;
  /** A settled orchestrator's ask of you, from its reply (fleet.js askOf): it leads Needs you. */
  asks?: string | null;
  /** A settled orchestrator's "Later:" errand (fleet.js laterOf): it waits for its peers, then Needs you. */
  later?: string | null;
  /** A settled peer whose reply hands its next step to its lead: it waits in Waiting on agents. */
  awaitsLead?: boolean;
  /** Its PR is in a live lander's queue and not handed back: it waits on the lander, folded under its row. */
  awaitsLander?: boolean;
  /** Runs peers: one's brief names it, its prompt or name says so, or its reply names peers. */
  orchestrator?: boolean;
  /** A peer's: the live orchestrator its brief says it reports to. */
  lead?: { pane: string; name: string; session?: string };
  /** An orchestrator's with peers: how many it leads, and who of it all is too busy to end. */
  fleet?: { peers: number; busy: string[]; working: number };
  /** An orchestrator's: its peers' PRs ready to merge, for one Merge on its row. */
  peerMerges?: { number: number; name: string }[];
  /** Shown above the groups: an orchestrator, or pinned by hand; unpinned by hand wins. */
  pinned?: boolean;
  /** When you parked it: out of the groups and counts, in Parked under them, until unparked. */
  parked?: number;
  /** Sent /handoffs create by Hand off stale; stopped once its handoff file lands. */
  handingOff?: boolean;
  started: number | null;
  cache: CacheInfo;
  /** The rendered pane; only while blocked. */
  screen: string | null;
  /** The menu on that screen, as options a digit key picks; only while blocked. */
  menu: Menu | null;
  /** Claude Code's first-launch "trust this folder?" prompt, and the keys that answer Yes; only while blocked. */
  trust: { folder: string | null; keys: string[] } | null;
  /** The reply above an open question, read off the screen: the transcript gets it only once answered. */
  tail: string | null;
  /** The reply Claude Code suggests next, dim in its prompt box; only while idle or done. */
  suggestion: string | null;
  summary?: string;
  firstPrompt?: string;
  /** The brief file its first prompt points at, its head (server.js briefOf). */
  brief?: string | null;
  assignment?: string;
}

/** A bin/heavy job: its slot file's or queue ticket's JSON. `since` is in seconds. */
export interface HeavyJob { pid: number; cls: string; cmd: string; cwd: string; pane: string | null; since: number }
/** The machine's load and bin/heavy's queue (heavy.js). */
export interface Heavy {
  load: number;
  cores: number;
  /** kern.memorystatus_vm_pressure_level: 1 normal, 2 warn, 4 critical. */
  pressure: number;
  classes: Record<'device' | 'jvm' | 'js' | 'total', { slots: number; held: HeavyJob[]; waiting: HeavyJob[] }>;
}

/** GET /api/state. */
export interface State {
  heavy?: Heavy;
  at: number;
  focusedPane: string | null;
  /** settings.json's model, as written: an alias or an id. */
  defaultModel: string | null;
  rows: Row[];
  spaces: any[];
  usage: any;
  /** bin/claude-skills-update --status, plus whether an update is running. */
  skills?: { behind: number; ahead: number; dirty: number; error: string | null; subjects: string[]; updating: boolean } | null;
  reboot: any;
  /** ~/.claude/commands/*.md, as `/name` and its first prose line. */
  commands?: { name: string; note: string }[];
  slots: { pane: string; space: string; cwd: string }[];
  /** Conversations a Stop left, newest first; triage.resumable. */
  stopped?: { session: string; name: string | null; title: string; cwd: string; space: string; at: number }[];
  shells?: Shell[];
  /** Docs pinned by hand, in the order pinned; docs.info entries. */
  /** Parked sessions handed off and stopped, kept in Parked until continued, resumed or dropped; doc is the handoff's docs.info, null once gone. */
  parkedOff?: { session: string; name: string; title: string; space: string; cwd: string; handoff: string; at: number; doc: { id: string; title: string } | null }[];
  /** Hand off stale's outcomes, the last half hour's. */
  handOffNews?: { at: number; name: string; ok: boolean; note: string }[];
  pinnedDocs?: { id: string; kind: 'plan' | 'handoff' | 'doc'; project: string | null; name: string; title: string; heading: string | null; status: string | null; mtime: number }[];
}

/** A shell Walter runs for a session; it outlives the session only while it runs something. */
export interface Shell {
  key: string;
  cwd: string;
  started: number;
  attached: number;
  /** its session is gone */
  ended: boolean;
  /** the foreground command, or null at a bare prompt */
  running: string | null;
  pane: string;
  name: string;
  space: string;
}

export interface PeerRef { pane: string; name: string; peer: string }

export interface Agent {
  id: string;
  description: string | null;
  type: string | null;
  model: string | null;
  background: boolean;
  running: boolean;
  started: number;
  updated: number;
}
