import { createContext, useContext, useEffect, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { fileUrl } from './api.js';
import { copyText, selecting } from './copy.js';
import { COMMAND, PATH, SHELL, runnable, runnableBlock, toRun } from './commands.js';

// A markdown path a session names (a plan, a handoff, a repo's README or
// docs/…) opens in the doc pane, in the session's place, as the Docs list
// would; App provides the opener. A relative path is from DocBase: the
// session's directory, or the folder of the doc being read and then its
// project's (a plan cites repo paths like docs/…); the first that reads opens.
// The server reads only what is inside a directory a session works in.
export const DocLink = createContext(/** @type {((id: string | string[]) => void) | null} */ (null));
export const DocBase = createContext(/** @type {string | string[] | null} */ (null));
const DOC_PATH = /(?:~|\/Users\/[^/\s]+)\/\.claude\/((?:plans\/(?:[\w.-]+\/)?[\w.-]+|handoffs\/[\w.-]+\/[\w.-]+)\.md)/;
// Any .md path, with a :line after it dropped.
const MD_PATH = /((?:~\/|\.{1,2}\/|\/)?(?:[\w.@-]+\/)*[\w@-][\w.@-]*\.md)(?::\d+)?/;
// Not one already a link's text or target, nor the middle of a longer path or URL.
const MD_PATHS = new RegExp(`(?<![\\w\`/[.:~@-]|\\]\\()${MD_PATH.source}(?![\`\\w/(\\]])`, 'g');
// An svg, png, pdf or html path: opened as itself, in a tab.
const FILE_PATH = /((?:~\/|\.{1,2}\/|\/)?(?:[\w.@-]+\/)*[\w@-][\w.@-]*\.(?:svg|png|pdf|html?))(?::\d+)?/i;
const FILE_PATHS = new RegExp(`(?<![\\w\`/[.:~@-]|\\]\\()${FILE_PATH.source}(?![\`\\w/(\\]])`, 'gi');
// Bare paths become links; fenced code is left alone, inline code is handled below.
// A file:// URL is the path on this Mac, not on the phone reading it: its path.
const linkDocs = (text) => text.split(/(^```[\s\S]*?^```)/m)
  .map((part, i) => (i % 2 ? part : part.replace(/(?<!\]\()file:\/\/(?=\/)/g, '').replace(MD_PATHS, (m, p) => `[${m}](#doc=${p})`)
    .replace(FILE_PATHS, (m, p) => `[${m}](#file=${p})`))).join('');
const safeDecode = (s) => { try { return decodeURI(s); } catch { return s; } };
// What /api/doc takes: a plan or handoff's id, else a path from ~ or /.
function docId(p, base) {
  const claude = p.match(new RegExp(`^${DOC_PATH.source}$`));
  if (claude) return claude[1];
  if (p.startsWith('/') || p.startsWith('~/')) return p;
  return base ? `${base.replace(/\/+$/, '')}/${p}` : null;
}
function DocAnchor({ path: p, children }) {
  const open = useContext(DocLink);
  const ids = [...new Set([].concat(useContext(DocBase) ?? null).map((b) => docId(p, b)).filter(Boolean))];
  if (!open || !ids.length) return <>{children}</>;
  return <a href={`#doc=${ids[0]}`} className="doc-link" title="open in Walter"
    onClick={(e) => { e.preventDefault(); open(ids.length > 1 ? ids : ids[0]); }}>{children}</a>;
}

// The same for an svg, png, pdf or html file: it opens in the doc pane too,
// and its href, for a ⌘-click or a long press, is the file itself.
function FileAnchor({ path: p, children }) {
  const open = useContext(DocLink);
  const ids = [...new Set([].concat(useContext(DocBase) ?? null).map((b) => docId(p, b)).filter(Boolean))];
  if (!ids.length) return <>{children}</>;
  return <a href={fileUrl(ids)} className="doc-link" title="open in Walter" target="_blank" rel="noreferrer"
    onClick={(e) => { if (!open || e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); open(ids.map((i) => `file:${i}`)); }}>{children}</a>;
}

// A command a session suggests (`/handoffs continue <slug>`, `! gh auth login`, `gcloud …`), a path it names
// (`~/IdeaProjects/northwind-wt/RMM-255`) or a code block copies in one
// click; selecting still copies anything else.
// `kind` (command, path, shell, block) goes to clicks.jsonl with the click.
export function CopyButton({ text, kind }) {
  const [done, setDone] = useState(false);
  useEffect(() => { if (!done) return undefined; const id = setTimeout(() => setDone(false), 1500); return () => clearTimeout(id); }, [done]);
  return <button className="copy" data-track="copy" data-kind={kind} title={done ? 'copied' : `copy ${text.length > 60 ? 'this' : text}`}
    onClick={(e) => { e.stopPropagation(); copyText(text).then(() => setDone(true), () => {}); }}>{done ? '✓' : '⧉'}</button>;
}
const hastText = (n) => (n.type === 'text' ? n.value : (n.children || []).map(hastText).join(''));

// The row's shell, when it has one: ▶ beside a shell command or block puts it
// there, typed but not run, for you to read and press Enter. Row provides it.
export const ShellRun = createContext(/** @type {((text: string) => void) | null} */ (null));
export function RunButton({ text }) {
  const run = useContext(ShellRun);
  if (!run) return null;
  return <button className="copy run" data-track="run in shell" title={`into the shell, not run yet: ${text.length > 60 ? 'Enter there runs it' : text}`}
    onClick={(e) => { e.stopPropagation(); run(toRun(text)); }}>▶</button>;
}

// One set for every render: made inside md, each poll's render would be a new
// component type, and React would rebuild the code blocks, dropping a selection.
const MD_COMPONENTS = {
  a: ({ node, href: link, ...props }) => {
    const href = link?.startsWith('file:///') ? link.slice(7) : link;
    // A link to a .md file, not a web page: a doc's own links to its neighbours;
    // to an svg, png, pdf or html file, the file itself.
    const p = href?.startsWith('#doc=') ? href.slice(5) : !/^[a-z][\w+.-]*:|^#/i.test(href || '') && safeDecode(href || '').match(new RegExp(`^${MD_PATH.source}(?:#.*)?$`))?.[1];
    if (p) return <DocAnchor path={p}>{props.children}</DocAnchor>;
    const f = href?.startsWith('#file=') ? href.slice(6) : !/^[a-z][\w+.-]*:|^#/i.test(href || '') && safeDecode(href || '').match(new RegExp(`^${FILE_PATH.source}(?:#.*)?$`, 'i'))?.[1];
    return f ? <FileAnchor path={f}>{props.children}</FileAnchor> : <a href={href} {...props} target="_blank" rel="noreferrer" />;
  },
  // A fenced block's text ends in a newline and inline code's never does: a
  // block holding just a command already has pre's copy button, so not two.
  code: ({ node, className, children, ...props }) => {
    const inline = !className && typeof children === 'string' && !children.endsWith('\n');
    const m = inline && children.match(new RegExp(`^${MD_PATH.source}$`));
    if (m) return <DocAnchor path={m[1]}><code {...props}>{children}</code></DocAnchor>;
    const f = inline && children.match(new RegExp(`^${FILE_PATH.source}$`, 'i'));
    if (f) return <FileAnchor path={f[1]}><code {...props}>{children}</code></FileAnchor>;
    if (inline && (COMMAND.test(children) || PATH.test(children) || SHELL.test(children))) return <><code {...props}>{children}</code><CopyButton text={children} kind={COMMAND.test(children) ? 'command' : PATH.test(children) ? 'path' : 'shell'} />{runnable(children) && <RunButton text={children} />}</>;
    return <code className={className} {...props}>{children}</code>;
  },
  pre: ({ node, ...props }) => {
    const text = hastText(node).replace(/\n$/, '');
    const code = /** @type {any} */ (node?.children?.find((c) => c.tagName === 'code'));
    const lang = String([].concat(code?.properties?.className || []).find((c) => String(c).startsWith('language-')) || '').slice(9);
    return <div className="pre-copy"><pre {...props} /><span className="pre-buttons">{runnableBlock(lang, text) && <RunButton text={text} />}<CopyButton text={text} kind="block" /></span></div>;
  },
};

// Every table reads on a phone as a card per row: each cell carries its
// column's header, which the phone stylesheet prints before it. Wider screens
// see the table as written. Three columns squeezed a ticket key to two letters
// a line beside a long summary (10-19), and two kept a long cell cramped too.
const tableCards = () => (tree) => {
  const walk = (n) => {
    if (n.tagName !== 'table') return (n.children || []).forEach(walk);
    const rows = [];
    const collect = (x) => (x.tagName === 'tr' ? rows.push(x) : (x.children || []).forEach(collect));
    collect(n);
    const head = (rows[0]?.children || []).filter((c) => c.tagName === 'th').map(hastText);
    if (!head.length) return;
    n.properties = { ...n.properties, className: ['cards'] };
    for (const tr of rows.slice(1)) {
      tr.children.filter((c) => c.tagName === 'td').forEach((td, i) => { td.properties = { ...td.properties, dataLabel: head[i] || '' }; });
    }
  };
  walk(tree);
};

// Claude writes markdown, as the pane renders it. Raw HTML in it stays text
// (react-markdown's default), and links open away from the dashboard.
export const md = (text) => (
  <div className="text md">
    <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={[tableCards]} components={MD_COMPONENTS}>{linkDocs(text)}</Markdown>
  </div>
);
