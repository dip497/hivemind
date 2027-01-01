/**
 * Makes the file paths a terminal prints links: `src/x.ts:12:4`, `README.md`, `Update(a/b.ts)`,
 * `"My Docs/a.md"`, `~/notes.md`, `file://…`. Ctrl+click (⌘ on a Mac) opens one. (http(s) addresses
 * are WebLinksAddon's.) On this computer a path is a link only when something is there, so what a
 * name may hold (spaces, brackets) is settled by the disk and not guessed from the text. Where the
 * disk cannot be asked, a path is what has a "/" and plain characters.
 */
import type { Terminal, ILinkProvider, ILink, IDisposable, IBufferCellPosition } from "@xterm/xterm";
import type { FoundFile } from "../../shared/ipc";
import { readPath, withoutTail } from "../../shared/file-path";
import { IS_MAC } from "./shortcut";

/** A terminal's links are followed with Ctrl+click (⌘ on a Mac): a plain click focuses it or starts a selection. */
export const followsLink = (e: MouseEvent): boolean => (IS_MAC ? e.metaKey : e.ctrlKey);

/** What a link says while the pointer is on it, on the terminal's element `el`. */
export function linkHint(el: () => HTMLElement | undefined): { hover(): void; leave(): void } {
  const hint = `${IS_MAC ? "⌘" : "Ctrl"}+click to follow`;
  return {
    hover: () => { const at = el(); if (at) at.title = hint; },
    leave: () => { const at = el(); if (at) at.title = ""; },
  };
}

/** Part of a line that may be a path: `text` is `line.slice(from, from + text.length)`. */
export interface Printed { from: number; text: string }

const PLAIN_PATH = /(?:file:\/\/)?[\w.+@~/-]*\/[\w.+@~/-]+(?::\d+(?::\d+)?)?/g;
const MOST_ASKED = 200;
const MOST_WORDS = 5;

/** The paths in `line` by their looks alone. */
export function plainPaths(line: string): Printed[] {
  return [...line.matchAll(PLAIN_PATH)]
    .filter((m) => !(m[0].includes("://") && !m[0].startsWith("file://")) && line[m.index - 1] !== ":")
    .map((m) => ({ from: m.index, text: m[0] }));
}

/** Everything in `line` that may name a file, for the disk to settle. */
export function possiblePaths(line: string): Printed[] {
  const out: Printed[] = [];
  const add = (from: number, to: number) => {
    const text = withoutTail(line.slice(from, to));
    if (/[/.]/.test(text) && /[^/.\s]/.test(text)) out.push({ from, text });
  };
  for (const q of line.matchAll(/(["'`])((?:(?!\1).)+)\1/g)) add(q.index + 1, q.index + 1 + q[2]!.length);
  const words = [...line.matchAll(/[^\s"'`<>|]+/g)].map((m) => ({ from: m.index, text: m[0] }));
  words.forEach((w, i) => {
    if (/^[^/]*[a-z]:\/\//i.test(w.text) && !/file:\/\//i.test(w.text)) return;
    // `Update(a.ts)`, `file=a.ts`, `[a.ts]`: a path may start after any of these.
    const starts = [0, ...[...w.text.matchAll(/[([{=:,]/g)].map((m) => m.index + 1)];
    for (const s of starts) {
      add(w.from + s, w.from + w.text.length);
      if (!w.text.slice(s).includes("/")) continue;
      for (const next of words.slice(i + 1, i + MOST_WORDS)) add(w.from + s, next.from + next.text.length);
    }
  });
  return out.slice(0, MOST_ASKED);
}

/** The ones that are there, the longest first where they overlap. A bare word is a link only when it
 *  names a file: `docs` in a sentence is not the folder. */
export function foundPaths(asked: Printed[], found: (FoundFile | null)[]): Array<Printed & { found: FoundFile }> {
  const out: Array<Printed & { found: FoundFile }> = [];
  const there = asked.flatMap((p, i) => {
    const f = found[i];
    return f && (f.kind === "file" || p.text.includes("/")) ? [{ ...p, found: f }] : [];
  }).sort((a, b) => b.text.length - a.text.length);
  for (const p of there) {
    if (!out.some((o) => p.from < o.from + o.text.length && o.from < p.from + p.text.length)) out.push(p);
  }
  return out;
}

/** The line row `y` is part of, its wrapped rows joined, and the cell of each of its characters. */
function wholeLine(term: Terminal, y: number): { text: string; cells: IBufferCellPosition[] } {
  const buffer = term.buffer.active;
  let first = y - 1;
  while (first > 0 && buffer.getLine(first)?.isWrapped) first--;
  let text = "";
  const cells: IBufferCellPosition[] = [];
  for (let row = first; row === first || buffer.getLine(row)?.isWrapped; row++) {
    const line = buffer.getLine(row);
    if (!line) break;
    for (let x = 0; x < line.length; x++) {
      const cell = line.getCell(x);
      // The second half of a wide character.
      if (!cell || cell.getWidth() === 0) continue;
      const chars = cell.getChars() || " ";
      text += chars;
      for (let i = 0; i < chars.length; i++) cells.push({ x: x + 1, y: row + 1 });
    }
  }
  return { text, cells };
}

/** Register the file-path links. `find` asks the disk, and is null where it cannot be asked. */
export function registerFileLinks(
  term: Terminal,
  find: () => ((paths: string[]) => Promise<(FoundFile | null)[]>) | null,
  open: (text: string, found?: FoundFile) => void,
): IDisposable {
  const links = async (y: number): Promise<ILink[]> => {
    const { text, cells } = wholeLine(term, y);
    const ask = find();
    let paths: Array<Printed & { found?: FoundFile }>;
    if (ask) {
      const asked = possiblePaths(text);
      paths = asked.length ? foundPaths(asked, await ask(asked.map((p) => readPath(p.text).path))) : [];
    } else paths = plainPaths(text);
    return paths.map((p) => ({
      text: p.text,
      range: { start: cells[p.from]!, end: cells[p.from + p.text.length - 1]! },
      ...linkHint(() => term.element),
      activate: (e) => { if (followsLink(e)) open(p.text, p.found); },
    }));
  };
  // Only the newest question is answered: an older one's row may have changed since.
  let newest = 0;
  const provider: ILinkProvider = {
    provideLinks: (y, callback) => {
      const mine = ++newest;
      const answer = (l: ILink[]) => { if (mine === newest) callback(l.length ? l : undefined); };
      void links(y).then(answer, () => answer([]));
    },
  };
  const registered = term.registerLinkProvider(provider);
  const redrawn = askAgainWhenRedrawn(term);
  return { dispose: () => { redrawn.dispose(); registered.dispose(); } };
}

/** xterm keeps what it found on the row under the pointer until the pointer leaves that row, though
 *  a full-screen program such as Claude Code prints new text there: a path on it was no link. Once
 *  the row is drawn again, the next move over it asks again. */
function askAgainWhenRedrawn(term: Terminal): IDisposable {
  return term.onRender(({ start, end }) => {
    const links = (term as unknown as { _core?: { linkifier?: { _activeLine: number; _lastBufferCell?: IBufferCellPosition } } })._core?.linkifier;
    if (!links) return;
    const row = links._activeLine - 1 - term.buffer.active.viewportY;
    if (row < start || row > end) return;
    links._activeLine = -1;
    links._lastBufferCell = undefined;
  });
}
