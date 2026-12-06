// What in a session's text is a command for you to run, and what of it to run.
// Shared by the markdown's copy buttons and a question's Commands strip.

// `! cmd` too: Claude Code's prompt runs it as shell, so it pastes like a slash command.
export const COMMAND = /^(?:\/[\w:-]+(?:\s|$)|! \S)/;
export const PATH = /^(?:~|\.{0,2})\/[^\s/]+\/\S*$/;
// A shell command to run yourself (`gcloud pubsub topics publish …`, `cd … && node …`):
// a known tool first, or any word followed by a flag, a pipe or &&. A word or two
// in backticks (`git`, `--apply`) stays plain.
const TOOLS = 'bash|sh|zsh|gcloud|gh|git|node|yarn|npm|npx|pnpm|bun|cd|curl|psql|kubectl|docker|brew|python3?|ssh|scp|cat|ls|export|firebase|herdr|launchctl|make|\\./gradlew|gradle|taskpolicy|tail|grep|rg|open|claude|aws|terraform|killall|kill|rm|mv|cp|mkdir|sudo|env|echo';
const LEAD = `^(?:[A-Z_][A-Z0-9_]*=\\S+\\s+)*(?:${TOOLS})\\s+\\S`;
export const SHELL = new RegExp(`^(?:[A-Z_][A-Z0-9_]*=\\S+\\s+)*(?:(?:${TOOLS})\\s+\\S|[\\w./-]+\\s.*(?:\\s--?\\w|\\s\\|\\s|\\s&&\\s))`);

// What a shell is handed: `! cmd` is the reply box's form of `cmd`.
export const toRun = (text) => text.replace(/^! /, '');
// Inline code worth a ▶: a shell command, or `! cmd`. A slash command is the reply box's.
export const runnable = (text) => SHELL.test(text) || /^! \S/.test(text);
// A fenced block worth a ▶: unlabelled or labelled as shell, and its first line a command.
const SHELL_LANG = /^(?:|sh|bash|zsh|shell|console)$/;
export const runnableBlock = (lang, text) => SHELL_LANG.test(lang || '') && runnable(text.trimStart().split('\n')[0]);

// Every command in some markdown, in order and once each: fenced blocks whole,
// then inline code. What a question names is usually inline (`gh auth login`);
// a preview's, a block.
export function commandsIn(...texts) {
  const out = [];
  const add = (c) => { if (c && !out.includes(c)) out.push(c); };
  for (const text of texts) {
    if (!text) continue;
    const rest = text.replace(/```([\w-]*)[^\n]*\n([\s\S]*?)```/g, (_, lang, body) => {
      const b = body.replace(/\n$/, '');
      if (runnableBlock(lang, b)) add(b);
      return ' ';
    });
    const prose = rest.replace(/`([^`\n]+)`/g, (_, c) => { if (runnable(c.trim())) add(c.trim()); return ' '; });
    for (const [c] of prose.matchAll(BARE_SCRIPT)) add(c);
  }
  return out;
}

// A script run named in prose, unquoted: "did you run the prod count (bash
// /tmp/ACME-905-uid-count/run.sh)?" had no strip to run it from (11-17). Only
// a shell then a path to a .sh, so a sentence that merely mentions bash stays prose.
const BARE_SCRIPT = /(?<![\w/.-])(?:bash|sh|zsh) (?:~|\.{0,2})\/[\w./-]+\.sh\b/g;

// The script runs a finished reply hands you, for its to-run strip. A session
// that wrote "Run in a companion shell: bash /tmp/<slug>/run.sh" and ended its
// turn, with no question to carry the strip, left nothing to ▶ (orch-acme-882,
// 11-18). Script runs only: any other command a reply mentions stays in the text.
export const scriptsIn = (text) => commandsIn(refence(text)).filter((c) => /^(?:bash|sh|zsh) \S+\.sh$/.test(c));

// The screen's copy of a reply (row.tail, read while a question is open) has lost
// its fences: Claude Code draws a code block as bare lines, so a companion-run's
// `bash /tmp/<slug>/run.sh` came out as prose with no copy or ▶ (RMM-294, 11-07).
// A paragraph whose every line is a command was a block; fence it again. Stricter
// than SHELL: wrapped prose rejoins into one line, and "Landlords … --live sends"
// passes SHELL's any-word-then-a-flag, so a line must open on a known tool and
// not end like a sentence.
const BARE = new RegExp(LEAD);
const bareCommand = (l) => BARE.test(l) && !/[.:,;?!]$/.test(l);
export function refence(text) {
  if (!text) return text;
  return text.split(/(\n[ \t]*\n)/).map((para) => {
    const ls = para.split('\n').map((l) => l.trim()).filter(Boolean);
    return ls.length && !/^```/.test(ls[0]) && ls.every(bareCommand) ? `\`\`\`\n${ls.join('\n')}\n\`\`\`` : para;
  }).join('');
}
