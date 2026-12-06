async function call(url, init) {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || res.status);
  return body;
}

export const getState = () => call('/api/state');

export const post = (action, payload) => call(`/api/${action}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
});

export const getJira = (refresh) => call(`/api/jira${refresh ? '?refresh' : ''}`);

export const getDocs = () => call('/api/docs');

export const getDiff = (pane) => call(`/api/diff?pane=${encodeURIComponent(pane)}`);

export const getDoc =(id) => call(`/api/doc?id=${encodeURIComponent(id)}`);

// An svg, png, pdf or html file's URL, from candidate paths (the first that is one).
/** @param {string[]} paths */
export const fileUrl = (paths) => `/api/file?${paths.map((p) => `path=${encodeURIComponent(p)}`).join('&')}`;
/** @param {string[]} paths */
export const getFile = (paths) => call(`${fileUrl(paths)}&info`);

/** @param {string} pane @param {{ before?: number, from?: number, agent?: string }} [opts] */
export const getTranscript = (pane, { before, from, agent } = {}) => call(`/api/transcript?pane=${encodeURIComponent(pane)}${
  before != null ? `&before=${before}` : ''}${from != null ? `&from=${from}` : ''}${agent ? `&agent=${encodeURIComponent(agent)}` : ''}`);

export const getMcp = (pane) => call(`/api/mcp?pane=${encodeURIComponent(pane)}`);

export const getScreen = (pane) => call(`/api/screen?pane=${encodeURIComponent(pane)}`);

// A text file or PDF goes by its extension: a browser types .md and .log as nothing.
const TEXT_TYPES = { md: 'text/markdown', txt: 'text/plain', json: 'application/json', log: 'text/x-log', pdf: 'application/pdf' };
export const attachType = (file) => (file.type.startsWith('image/') ? file.type : TEXT_TYPES[(file.name.match(/\.(\w+)$/) || [])[1]?.toLowerCase()]);

// Raw bytes, typed by the file: the server saves it and answers with its path.
// Its name goes along, so the saved copy keeps it.
export const uploadFile = (file) => call(`/api/image?name=${encodeURIComponent(file.name)}`, { method: 'POST', headers: { 'Content-Type': attachType(file) }, body: file });
