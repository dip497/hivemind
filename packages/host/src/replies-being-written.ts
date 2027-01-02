/**
 * What agents here are writing now, for whoever follows their conversations (spec/agents.md
 * "Conversation"): each message told a piece at a time by the agent's hook or extension
 * (`agent.writing`), kept until the agent's session file says it whole. The file is what was said;
 * this is only what it will say.
 */
import type { ConversationEntry, ReplyBeingWritten, ReplyPiece } from "@hivemind/workspace-api/agents";

/** The most of one message kept: what comes after is read from the session file. */
const MOST_CHARS = 256 * 1024;
/** The most messages kept for one tile, and the most pieces of one that came ahead of their turn. */
const MOST_MESSAGES = 8;
const MOST_AHEAD = 64;
const MOST_READ = 32;
/** How long after its turn ended a message may still wait for its session file. */
export const FILE_WAIT_MS = 2500;

interface Message extends ReplyBeingWritten {
  /** Pieces that came before the one they follow: each hook is a connection of its own. */
  ahead: Map<number, string>;
  /** When its first piece came, ms since the epoch: what its file said well before is another's. */
  since: number;
}

interface Tile {
  messages: Message[];
  /** Messages the session file has whole, whose last pieces may still come. */
  finished: string[];
  /** What the session file just said of no message known here: its pieces may come after it. */
  early: Array<{ text: string; at: number }>;
  /** The entries read already: each follower reads the file on its own. */
  read: string[];
  ending?: ReturnType<typeof setTimeout>;
}

/** What a follower is told: the next piece of a message, or that nothing is being written now. */
type Told = (piece: ReplyPiece | null) => void;

/** One piece as an agent's hook said it, or null when it is not one. */
function pieceOf(said: unknown): ReplyPiece | null {
  const p = (said ?? {}) as Record<string, unknown>;
  if (typeof p.message !== "string" || !p.message || p.message.length > 200) return null;
  if (typeof p.part !== "number" || !Number.isSafeInteger(p.part) || p.part < 0 || typeof p.text !== "string") return null;
  return { message: p.message, part: p.part, text: p.text };
}

export class RepliesBeingWritten {
  private tiles = new Map<string, Tile>();
  private followers = new Map<string, Set<Told>>();

  /** The agent of `tile` wrote a piece, as its hook says it. */
  wrote(tile: string, said: unknown): void {
    const piece = pieceOf(said);
    if (!piece) return;
    let t = this.tiles.get(tile);
    if (!t) this.tiles.set(tile, (t = { messages: [], finished: [], early: [], read: [] }));
    if (t.finished.includes(piece.message)) return;
    let m = t.messages.find((x) => x.message === piece.message);
    if (!m) {
      t.messages.push((m = { message: piece.message, parts: 0, text: "", ahead: new Map(), since: Date.now() }));
      if (t.messages.length > MOST_MESSAGES) t.messages.shift();
    }
    if (piece.part < m.parts || m.ahead.size >= MOST_AHEAD) return;
    m.ahead.set(piece.part, piece.text);
    for (let text = m.ahead.get(m.parts); text !== undefined; text = m.ahead.get(m.parts)) {
      if (m.text.length + text.length > MOST_CHARS) return;
      m.ahead.delete(m.parts);
      m.text += text;
      const written = m.text.trim();
      if (written && t.early.some((e) => Date.now() - e.at < FILE_WAIT_MS && e.text.startsWith(written))) {
        this.finish(t, t.messages.indexOf(m) + 1);
        return;
      }
      this.tell(tile, { message: m.message, part: m.parts++, text });
    }
  }

  /** What the agent of `tile` is writing now, oldest first. */
  now(tile: string): ReplyBeingWritten[] {
    return (this.tiles.get(tile)?.messages ?? []).filter((m) => m.parts > 0).map(({ message, parts, text }) => ({ message, parts, text }));
  }

  /** The session file of `tile` says `entries` now: a message one of them holds is written, and so
   *  is each before it. One stopped part way is in the file as far as it came. */
  inFile(tile: string, entries: ConversationEntry[]): void {
    let t = this.tiles.get(tile);
    if (!t) this.tiles.set(tile, (t = { messages: [], finished: [], early: [], read: [] }));
    for (const e of entries) {
      if (e.who !== "agent" || !("text" in e) || t.read.includes(e.id)) continue;
      t.read = [...t.read, e.id].slice(-MOST_READ);
      const whole = e.text.trim();
      const at = t.messages.findIndex((m) => m.text.trim() && e.at > m.since - FILE_WAIT_MS && whole.startsWith(m.text.trim()));
      if (at >= 0) this.finish(t, at + 1);
      else if (Date.now() - e.at < FILE_WAIT_MS) t.early = [...t.early, { text: whole, at: e.at }].slice(-MOST_MESSAGES);
    }
  }

  /** A turn of the agent of `tile` began, or a session: what it wrote before is over. */
  began(tile: string): void {
    const t = this.tiles.get(tile);
    if (!t) return;
    clearTimeout(t.ending);
    const had = t.messages.length > 0;
    this.finish(t, t.messages.length);
    if (had) this.tell(tile, null);
  }

  /** Its turn ended: what its session file does not say soon, it never will. */
  ended(tile: string): void {
    const t = this.tiles.get(tile);
    if (!t?.messages.length) return;
    clearTimeout(t.ending);
    t.ending = setTimeout(() => this.began(tile), FILE_WAIT_MS);
    t.ending.unref?.();
  }

  /** The tile is closed. */
  forget(tile: string): void {
    clearTimeout(this.tiles.get(tile)?.ending);
    this.tiles.delete(tile);
  }

  /** Tell `told` each piece the agent of `tile` writes from now, until stopped with what it returns. */
  follow(tile: string, told: Told): () => void {
    let all = this.followers.get(tile);
    if (!all) this.followers.set(tile, (all = new Set()));
    all.add(told);
    return () => {
      all.delete(told);
      if (!all.size && this.followers.get(tile) === all) this.followers.delete(tile);
    };
  }

  private finish(t: Tile, count: number): void {
    t.finished = [...t.finished, ...t.messages.splice(0, count).map((m) => m.message)].slice(-MOST_MESSAGES);
  }

  private tell(tile: string, piece: ReplyPiece | null): void {
    for (const told of [...(this.followers.get(tile) ?? [])]) told(piece);
  }
}
