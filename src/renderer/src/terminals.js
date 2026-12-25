const terminals = new Map();

export function placePane(panes, pane, { beside, replaces }) {
  const old = panes.findIndex((p) => p.paneId === replaces);
  if (old !== -1) return panes.with(old, pane);
  const at = panes.findIndex((p) => p.paneId === beside);
  return at === -1 ? [...panes, pane] : panes.toSpliced(at + 1, 0, pane);
}

export function registerTerminal(paneId, term) {
  terminals.set(paneId, { term, mark: null });
  return () => terminals.delete(paneId);
}

function lookup(paneId) {
  const entry = terminals.get(paneId);
  if (!entry) throw new Error('This terminal is no longer on screen.');
  return entry;
}

const settled = (term) => new Promise((resolve) => { term.write('', resolve); });

export function bufferLines(buffer, start = 0) {
  const lines = [];
  for (let y = start; y < buffer.length; y++) {
    const line = buffer.getLine(y);
    const next = buffer.getLine(y + 1);
    const text = line.translateToString(!next?.isWrapped);
    if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines;
}

export async function readTerminal({ paneId, lines, onlyNew }) {
  const { term, mark } = lookup(paneId);
  await settled(term);
  const start = onlyNew && mark ? Math.max(mark.line, 0) : 0;
  const all = bufferLines(term.buffer.active, start);
  return (lines ? all.slice(-lines) : all).join('\n');
}

export async function markTerminal({ paneId }) {
  const entry = lookup(paneId);
  await settled(entry.term);
  entry.mark?.dispose();
  entry.mark = entry.term.registerMarker(entry.term.buffer.active.cursorX ? 1 : 0);
}
