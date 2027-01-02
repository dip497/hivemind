/**
 * SessionManager — the persistence core for tmux-style terminal survival.
 *
 * Owns a set of long-lived PTY sessions keyed by a STABLE id (`repo:tileId`).
 * Each session feeds output into BOTH the connected client AND a headless xterm.js
 * instance in the screen worker (screen-worker.ts) — replay on reattach is `SerializeAddon.serialize()`
 * (a coalesced VT-escape string that reproduces the current visible screen +
 * scrollback). This is the Mosh-style "current state, not raw byte tail" model:
 * reopening a tile after hours of idle shows the LAST screen, correctly handling
 * alt-screen (vim/htop), SGR colors, cursor — not a fast-forward of the last
 * 256 KB of stream. See research/persistence-plan.md.
 *
 * The PTY is abstracted behind an injected factory so the persistence logic
 * (attach / detach-keeps-alive / replay / kill / idle-shutdown) is unit-testable
 * with a fake PTY — real `@lydell/node-pty` needs the Electron ABI and won't
 * load under `tsx --test`.
 *
 * The daemon (pty-daemon.ts) wraps this in a Unix-socket server. Persistence:
 *   - attach   → spawn if new, else replay headless-snapshot + resume live
 *   - detach   → drop the client but KEEP the process running (window closed)
 *   - kill     → terminate the process + remove snapshot (explicit × close)
 *   - idle     → when zero sessions remain, fire onEmpty after idleMs (daemon exit)
 *   - reboot   → daemon dies → on next boot, frozen snapshots are restored as
 *                "frozen sessions". On attach, daemon REPLAYS the snapshot to
 *                the client, then SPAWNS a fresh PTY with the stored spec
 *                (cwd/cmd/env). PTY itself can't survive reboot — but the
 *                user sees their last visible state + a working fresh shell.
 */
import { pasteText } from "./paste.js";
import { NothingAsleep, type SessionInfo } from "./pty-protocol.js";
import { randomUUID } from "node:crypto";
import { splitAtBoundary } from "./vt-boundary.js";
import { ScreenThread } from "./screen-thread.js";
import type { ScreenCursor } from "./screen-messages.js";

/** Whether process `pid` is still running (signal 0 only checks). */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export interface ManagedPty {
  readonly pid: number;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
  onData(cb: (data: string) => void): void;
  onExit(cb: (code: number, signal: number | undefined) => void): void;
  /** Flow control (optional — node-pty has it, test fakes may not). `pause`
   *  stops reading the child's output so it blocks on a full pty buffer;
   *  `resume` drains again. Driven by the renderer's write-queue watermarks. */
  pause?(): void;
  resume?(): void;
  /** Whether the program it started holds its terminal, and not a command that program ran
   *  (foreground.ts). Optional: undefined, or left out (test fakes), where that cannot be told. */
  holdsTerminal?(): boolean | undefined;
}

export interface SpawnSpec {
  cwd: string;
  cmd: string;
  args: string[];
  cols: number;
  rows: number;
  env?: Record<string, string>;
  /** What its terminal says it is when asked, in place of the viewer's own name. */
  terminalName?: string;
}

/** A terminal's answer to "what are you" (XTVERSION). */
const NAME_REPLY = /\x1bP>\|[^\x1b]*\x1b\\/g;

export type PtyFactory = (spec: SpawnSpec) => ManagedPty;

export interface SessionClient {
  /** `seq`: the session's output position after `data` (for resuming a viewer from where it left off). */
  onData: (data: string, seq?: number) => void;
  /** `slept`: it was put to sleep (`sleep`), not ended: an attach brings it back. */
  onExit: (code: number, signal: number | undefined, slept?: boolean) => void;
  /** The session's size changed, whoever sized it. */
  onSize?: (cols: number, rows: number) => void;
}

export interface AttachResult {
  pid: number;
  isNew: boolean;
  /** Buffered output to replay into xterm so the screen looks continuous. */
  replay: string;
  /** Output position the replay covers, within this session instance (`epoch`). */
  seq: number;
  epoch: string;
  /** The session's size after the attach. */
  cols: number;
  rows: number;
}

/** Output kept per session so a returning viewer gets only what it missed. */
const RING_CHARS = 256 * 1024;

export type { SessionInfo };

interface Session {
  id: string;
  pty: ManagedPty;
  /** The end of the last read when it stopped inside an escape sequence (vt-boundary.ts). */
  carry: string;
  /** How far the screen worker's terminal has taken in this session's output. */
  parsed: number;
  /** Paused because the screen worker is HOLD_CHARS behind: the memory a flood may take. */
  parseHeld: boolean;
  /** Output positions of screens being taken: the ring keeps what came after each until it arrives. */
  pinned: number[];
  /** Polls a paused PTY's process: one that ended is let go, or its last output is lost. */
  pauseWatch?: ReturnType<typeof setInterval>;
  /** Whether the app running here turned bracketed paste on, as the screen worker last read it. */
  bracketed: boolean;
  spec: SpawnSpec;
  /** What its starter asked for, before the agent's launch made it `spec`: what a restore
   *  launches from, with the agent's manifest as it is then. Unknown for a snapshot of before. */
  asked?: SpawnSpec;
  exited: boolean;
  /** Output and exit fan out to every viewer. */
  clients: Set<SessionClient>;
  /** In interaction order: the last entry owns the PTY size and inherits it when the owner leaves. */
  sizes: Map<SessionClient, { cols: number; rows: number }>;
  /** Paused while any viewer is (`null` = a caller that didn't say which viewer it is). */
  pausedBy: Set<SessionClient | null>;
  /** Bytes written to the term since last snapshot — drives the debounced disk
   *  write (skipped while inactive to avoid wasting fs writes on idle sessions). */
  dirty: boolean;
  /** Lines of scrollback the save on disk holds. */
  savedLines: number;
  /** Reboot-restore mode: this session was loaded from disk and the PTY behind
   *  it is FRESH. The headless term already contains the pre-reboot screen so
   *  attach replays correctly; the live shell takes over from here. */
  frozen?: boolean;
  /** Snapshot the spec came from (only set when frozen). Used by the quick-fail
   *  retry path to recompute the retry spec from the ORIGINAL stored args, not
   *  the transformed `--resume` ones. */
  frozenSpec?: SpawnSpec;
  /** Wall-clock ms when this PTY was spawned. Used by `restoreRetryMs`. */
  spawnedAt: number;
  /** Whether the manager already exhausted its one retry for this session. */
  retried?: boolean;
  /** Latest OSC 0/2 window title the process set (an agent's live "session name"),
   *  as the screen worker read it. SerializeAddon does NOT serialize the title,
   *  so a reattach's replay would otherwise lose it — we re-emit it (see
   *  `withTitle`) so the client's xterm re-fires onTitleChange on reattach. */
  lastTitle?: string;
  /** Derived from `pausedBy`; a leaving viewer's pause goes with it. */
  paused?: boolean;
  /** Set by kill: a snapshot serialized after this must not be written. */
  killed?: boolean;
  /** Set by sleep: `done` settles once its process has ended and its screen is saved. */
  sleeping?: { done: Promise<boolean>; settle: (kept: boolean) => void };
  /** Its screen when it was put to sleep, all of it and its newest RECENT_LINES: what is saved,
   *  as a program may clear its screen as it ends. */
  sleepScreen?: { replay: string; recent: string };
  /** Output emitted so far; positions only mean something within one `epoch`. */
  seq: number;
  epoch: string;
  /** Recent output as chunks ending at `end`, capped at RING_CHARS, or longer while a screen
   *  being taken needs more of it. */
  ring: { end: number; data: string }[];
  ringChars: number;
}

/** Unparsed output that pauses a session's PTY, and the level that lets it go again: met only by a
 *  flood the screen worker cannot keep up with. It bounds memory and the output a screen carries
 *  after it, which the I/O thread frames for the viewer. */
const HOLD_CHARS = 256 * 1024;
const RELEASE_CHARS = 64 * 1024;
/** How often a paused PTY's process is checked: node-pty drops an ended one's unread output 200 ms
 *  after it ends. */
const PAUSE_WATCH_MS = 50;


const DEFAULT_SCROLLBACK = 5000; // lines of replay scrollback per session
// Serializing walks every cell, so saving all of a printing session's scrollback every few seconds
// froze every terminal for up to a second. A stop, a detach and an exit still save all of it.
const SAVED_SCROLLBACK = 500;
/** The scrollback a viewer of a sleeping session is first shown, as a window opens a terminal with. */
export const RECENT_LINES = 1000;
/** A program still running this long after it was told to end for sleep is ended outright. */
const SLEEP_GRACE_MS = 15_000;

/** A session saved, not running: how to read it, and once read, what it is. */
interface Frozen {
  load: () => SessionSnapshot | undefined;
  info?: SessionInfo;
  /** Put to sleep (its snapshot says so), as far as it has been read. */
  asleep?: boolean;
}

/** An attach to a session put to sleep that does not wake it. */
export class Asleep extends Error {
  constructor(id: string) { super(`'${id}' is asleep`); }
}

/** A signal to the process and its group (its children): the pty makes it a group's leader. A
 *  pty that takes no signals (Windows') is ended outright. */
function signalGroup(p: ManagedPty, signal: "SIGHUP" | "SIGKILL"): void {
  if (process.platform !== "win32") try { process.kill(-p.pid, signal); return; } catch { /* no group, or gone */ }
  try { p.kill(signal); } catch {
    try { p.kill(); } catch { /* gone */ }
  }
}

/** The title (OSC 0) ahead of a replay, which SerializeAddon leaves out. Control chars stripped so
 *  an embedded BEL/ESC can't truncate it. */
function titled(title: string | undefined, replay: string): string {
  const t = title?.replace(/[\x00-\x1f\x7f]/g, " ").trim();
  return t ? `\x1b]0;${t}\x07${replay}` : replay;
}

export interface SessionManagerOptions {
  /** Scrollback lines kept in each session's headless xterm (replay capacity). */
  scrollback?: number;
  /** Fire onEmpty after this many ms of zero live sessions (daemon idle exit). */
  idleMs?: number;
  /** Called when the manager has been idle (no sessions) for idleMs. */
  onEmpty?: () => void;
  /** OPTIONAL — invoked by the daemon to persist a snapshot to disk. Wired
   *  externally so SessionManager stays storage-agnostic (and unit-testable).
   *  May return a Promise (async disk write); flushSnapshot/flushAll resolve
   *  only after it settles, and a rejection re-dirties the session so a later
   *  flush retries. */
  /** A session produced output (its screen may have changed). */
  onOutput?: (id: string) => void;
  /** A session's window title (OSC 0/2) changed, or was restored from its snapshot. */
  onTitle?: (id: string, title: string) => void;
  /** A session ended: its process exited, or it was killed; `asleep`, it was put to sleep and is
   *  kept, to be woken. */
  onEnd?: (id: string, asleep?: boolean) => void;
  onSnapshot?: (id: string, snapshot: SessionSnapshot) => void | Promise<void>;
  /** Reads back what `onSnapshot` saved: how a session put to sleep is restored. */
  loadSnapshot?: (id: string) => SessionSnapshot | undefined;
  /** The same, off the caller's thread: what a viewer of a sleeping session is shown. */
  readSnapshot?: (id: string) => Promise<SessionSnapshot | undefined>;
  /** OPTIONAL — invoked when a session is explicitly killed so the daemon can
   *  unlink its on-disk snapshot file. */
  onSnapshotEvict?: (id: string) => void;
  /** Trailing-debounce window for snapshot writes during active output. */
  snapshotDebounceMs?: number;
  /** OPTIONAL — transform the SpawnSpec when respawning from a frozen
   *  (reboot-restored) snapshot. Lets the daemon inject CLI flags that ask
   *  the underlying agent to resume its prior session, so a reboot replay isn't
   *  just a screen image but an actual resume of the agent's task. If unset, the original spec is used verbatim (the user
   *  sees their last screen but the agent forgets prior context). */
  transformSpecOnRestore?: (spec: SpawnSpec, id: string, ran?: SpawnSpec) => SpawnSpec;
  /** OPTIONAL — transform the SpawnSpec when spawning a BRAND-NEW session.
   *  Used to bind an agent to a session id so the snapshot remembers the binding
   *  and restore can resume exactly that session.
   *  Applied BEFORE the spec is stored on the session, so the value survives
   *  into snapshots. */
  transformSpecOnSpawn?: (spec: SpawnSpec, id: string) => SpawnSpec;
  /** OPTIONAL — if a RESTORED session (frozen → live) exits with non-zero
   *  within `restoreRetryMs`, the manager respawns it ONCE using this
   *  transform: a resume that could not find its session starts fresh under the
   *  same id — "the tile keeps working, a new conversation, a banner says so"
   *  instead of a dead tile. */
  restoreRetryTransform?: (spec: SpawnSpec) => SpawnSpec | null;
  /** Window after restore spawn during which a non-zero exit triggers
   *  retry. Default 5s — long enough for an agent to fail its resume and
   *  exit, short enough to skip retry for legitimate later exits. */
  restoreRetryMs?: number;
}

/** Persisted snapshot shape — the daemon serializes this to disk so a reboot
 *  restores the visible screen state (PTY itself is unrecoverable). */
export interface SessionSnapshot {
  id: string;
  spec: SpawnSpec;
  /** What its starter asked for, before the agent's launch (`Session.asked`). */
  asked?: SpawnSpec;
  /** Output of SerializeAddon.serialize() — a VT-escape string. */
  replay: string;
  /** Put to sleep: the screen again with only its newest RECENT_LINES of scrollback, for a viewer. */
  recentReplay?: string;
  /** Put to sleep: only an attach that wakes it restores it. */
  sleeping?: true;
  /** Last OSC window title (SerializeAddon omits it) so a reboot-restored
   *  session re-emits the agent's name ahead of its replay, same as a live
   *  reattach — the daemon is the single source of truth for the title. */
  title?: string;
  /** Wall-clock at write time. Old snapshots can be evicted by the daemon. */
  savedAt: number;
}

export class SessionManager {
  private sessions = new Map<string, Session>();
  /** Sessions restored from disk on daemon boot but not yet live. On attach, a
   *  fresh PTY is spawned with the stored spec; the headless term already
   *  carries the pre-reboot screen so the user sees their last state plus a
   *  working new shell. Evicted when attach actually happens or on explicit kill. */
  private frozen = new Map<string, Frozen>();
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private snapshotTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Saves waiting for their screen or their write, also of sessions ended since: a stop waits for them. */
  private saving = new Set<Promise<void>>();
  private readonly scrollback: number;
  private readonly idleMs: number;
  private readonly onEmpty?: () => void;
  private readonly onSnapshot?: (id: string, snap: SessionSnapshot) => void | Promise<void>;
  private readonly onSnapshotEvict?: (id: string) => void;
  private readonly loadSnapshot?: (id: string) => SessionSnapshot | undefined;
  private readonly readSnapshot?: (id: string) => Promise<SessionSnapshot | undefined>;
  private readonly snapshotDebounceMs: number;
  private readonly transformSpecOnRestore?: (spec: SpawnSpec, id: string, ran?: SpawnSpec) => SpawnSpec;
  private readonly transformSpecOnSpawn?: (spec: SpawnSpec, id: string) => SpawnSpec;
  private readonly restoreRetryTransform?: (spec: SpawnSpec) => SpawnSpec | null;
  private readonly onOutput?: (id: string) => void;
  private readonly onTitle?: (id: string, title: string) => void;
  private readonly onEnd?: (id: string, asleep?: boolean) => void;
  private readonly restoreRetryMs: number;
  private readonly screens = new ScreenThread({
    parsed: (id, epoch, at) => { const s = this.current(id, epoch); if (s) this.parsedTo(s, at); },
    paste: (id, epoch, on) => { const s = this.current(id, epoch); if (s) s.bracketed = on; },
    // Put to sleep, it keeps the title it had when its screen was saved: what it writes as it ends
    // is not its name.
    title: (id, epoch, title) => { const s = this.current(id, epoch); if (s && !s.sleepScreen) { s.lastTitle = title; this.onTitle?.(id, title); } },
    stopped: () => { for (const s of this.sessions.values()) this.release(s); },
    restarted: () => this.reopenScreens(),
  });

  constructor(
    private readonly factory: PtyFactory,
    opts: SessionManagerOptions = {},
  ) {
    this.scrollback = opts.scrollback ?? DEFAULT_SCROLLBACK;
    this.idleMs = opts.idleMs ?? 0;
    this.onEmpty = opts.onEmpty;
    this.onSnapshot = opts.onSnapshot;
    this.onSnapshotEvict = opts.onSnapshotEvict;
    this.loadSnapshot = opts.loadSnapshot;
    this.readSnapshot = opts.readSnapshot;
    this.onOutput = opts.onOutput;
    this.onEnd = opts.onEnd;
    this.onTitle = opts.onTitle;
    this.snapshotDebounceMs = opts.snapshotDebounceMs ?? 2000;
    this.transformSpecOnRestore = opts.transformSpecOnRestore;
    this.transformSpecOnSpawn = opts.transformSpecOnSpawn;
    this.restoreRetryTransform = opts.restoreRetryTransform;
    this.restoreRetryMs = opts.restoreRetryMs ?? 5000;
  }

  /** Materialized as a live session on the next `createOrAttach`. */
  restoreSnapshot(snap: SessionSnapshot): void {
    this.frozen.set(snap.id, { load: () => snap, ...(snap.sleeping ? { asleep: true } : {}) });
  }

  /** `load` runs when the tile attaches, and must be synchronous (see createOrAttach). */
  restoreLazySnapshot(id: string, load: () => SessionSnapshot | undefined): void {
    this.frozen.set(id, { load });
  }

  frozenIds(): string[] {
    return Array.from(this.frozen.keys());
  }

  /** Re-emit the session's last OSC window title ahead of the replay so the
   *  client's xterm re-fires onTitleChange on reattach. */
  private withTitle(s: Session, replay: string): string {
    return titled(s.lastTitle, replay);
  }

  /** `view`: the client only watches (M4): a running session keeps its size and its pauses.
   *  `lines`: at most that much scrollback in the replay of a running session. `wake`: a session put
   *  to sleep is restored; without it, the attach throws `Asleep`. */
  async createOrAttach(id: string, spec: SpawnSpec, client: SessionClient, view = false, lines?: number, wake = false): Promise<AttachResult> {
    const existing = this.sessions.get(id);
    // Going to sleep: it is restored from what it saves, not joined as it ends nor started beside it.
    if (existing?.sleeping) {
      await existing.sleeping.done;
      return this.createOrAttach(id, spec, client, view, lines, wake);
    }
    if (existing && !existing.exited) {
      existing.clients.add(client);
      if (!view) this.interacts(existing, client, spec.cols, spec.rows);
      this.cancelIdle();
      const snap = this.screenOrRecent(existing, await this.screenNow(existing, lines));
      // Ended or killed while its screen was taken: the viewer was told, and a reply now would say it runs.
      if (this.sessions.get(id) !== existing || existing.exited) throw new Error(`session '${id}' ended`);
      return { pid: existing.pty.pid, isNew: false, replay: this.withTitle(existing, snap.replay), seq: snap.seq, epoch: existing.epoch, cols: existing.spec.cols, rows: existing.spec.rows };
    }

    // Reboot-restore path: snapshot on disk but no live PTY → spawn a fresh
    // PTY with the stored spec, then prime the headless term with the saved
    // VT-escape replay so the client sees its last screen before the new shell
    // emits its first byte. The user's session feels continuous.
    // No await between take and spawn, or a second attach would spawn fresh.
    const kept = this.frozen.get(id);
    const frozenSnap = kept ? kept.load() : undefined;
    if (kept) {
      kept.asleep ||= !!frozenSnap?.sleeping;
      if (kept.asleep && !wake) throw new Asleep(id);
      // Started afresh, its conversation would be lost: it stays asleep until its screen reads.
      if (kept.asleep && !frozenSnap) throw new Error(`'${id}' sleeps, but what it saved cannot be read`);
    } else if (wake) {
      throw new NothingAsleep(`nothing asleep as '${id}'`);
    }
    // Spec from the snapshot wins over the caller's (cwd/cmd/env are what the
    // user had); only cols/rows from the live attach apply (window dims).
    // For RESTORE paths, also run the optional transform so the daemon can
    // add the agent's resume arguments and get a real agent-level resume, not
    // just a screen image with an amnesiac agent underneath.
    // A restore launches from what was asked, the agent's launch made afresh: its hooks and
    // paths are the ones installed now. What it ran with says only which session it was in.
    const asked = frozenSnap ? frozenSnap.asked : spec;
    let effectiveSpec: SpawnSpec = frozenSnap
      ? { ...(frozenSnap.asked ?? frozenSnap.spec), cols: spec.cols, rows: spec.rows }
      : spec;
    if (frozenSnap && this.transformSpecOnRestore) {
      effectiveSpec = this.transformSpecOnRestore(effectiveSpec, id, frozenSnap.asked ? frozenSnap.spec : undefined);
    } else if (!frozenSnap && this.transformSpecOnSpawn) {
      // Brand-new session: inject e.g. `--session-id <uuid>` BEFORE the spec
      // is stored on the session — snapshots persist this so future restores
      // can swap `--session-id` → `--resume <uuid>` for deterministic resume.
      effectiveSpec = this.transformSpecOnSpawn(effectiveSpec, id);
    }
    const p = this.factory(effectiveSpec);
    // Kept until it runs: one that cannot start now stays to be woken later.
    if (kept) this.frozen.delete(id);
    // Seed the screen with the pre-reboot one so the replays sent later carry that history forward.
    const epoch = randomUUID();
    this.screens.send({ t: "open", id, epoch, cols: effectiveSpec.cols, rows: effectiveSpec.rows, scrollback: this.scrollback, seed: frozenSnap?.replay ?? "", parsed: 0 });
    const session: Session = {
      id,
      pty: p,
      carry: "",
      parsed: 0,
      parseHeld: false,
      pinned: [],
      bracketed: false,
      spec: effectiveSpec,
      ...(asked ? { asked } : {}),
      exited: false,
      clients: new Set([client]),
      sizes: new Map([[client, { cols: effectiveSpec.cols, rows: effectiveSpec.rows }]]),
      pausedBy: new Set(),
      seq: 0,
      epoch,
      ring: [],
      ringChars: 0,
      dirty: !!frozenSnap, // restored sessions should re-persist with their new PTY's first activity
      savedLines: this.scrollback,
      frozen: !!frozenSnap,
      frozenSpec: frozenSnap ? frozenSnap.spec : undefined,
      spawnedAt: Date.now(),
      // Seed the title from the snapshot so a reboot-restored session re-emits
      // the agent name on its first attach (before the fresh agent re-sets it).
      lastTitle: frozenSnap?.title,
    };
    this.sessions.set(id, session);
    if (session.lastTitle) this.onTitle?.(id, session.lastTitle);
    p.onData((d) => {
      // Stale-pty guard: after a retry respawn, the old pty may still flush a
      // trailing chunk — it must not write to the now-retried session.
      if (session.pty !== p) return;
      this.output(session, d);
    });
    // Ignore a STALE pty's late exit: tryRestoreRetry kills this pty and swaps in a fresh one, so
    // the kill-induced exit arrives AFTER the replacement and must not delete the retried session.
    p.onExit((code, signal) => { if (session.pty === p) this.ended(session, code, signal); });
    this.cancelIdle();
    // A new PTY has printed nothing yet: the replay is the saved screen, if any.
    const snap = { replay: frozenSnap?.replay ?? "", seq: session.seq };
    // `isNew` = a fresh PTY was just spawned (vs attached to a live one). Both
    // brand-new sessions AND reboot-restored ones produce a new PTY — the only
    // !isNew path is the early-return up top for a still-live existing session.
    return { pid: p.pid, isNew: true, replay: this.withTitle(session, snap.replay), seq: snap.seq, epoch: session.epoch, cols: session.spec.cols, rows: session.spec.rows };
  }
  /** Fire the one-shot restore retry for a session whose `--resume` failed.
   *  Returns true if a retry was launched (caller should NOT proceed to the
   *  normal exit/cleanup path). Guards: not already retried, is a restored
   *  session, retry transform produces a spec. */
  private tryRestoreRetry(session: Session): boolean {
    if (session.retried || session.frozenSpec === undefined || !this.restoreRetryTransform) return false;
    // Pass the EFFECTIVE spec (the one actually spawned — carries `--resume`),
    // NOT the original frozen spec (which still has `--session-id`). The retry
    // transform swaps `--resume <uuid>` → `--session-id <uuid>`.
    const retrySpec = this.restoreRetryTransform(session.spec);
    if (!retrySpec) return false;
    session.retried = true;
    try { session.pty.kill(); } catch { /* already gone */ }
    // One-shot banner so the user sees history is gone (the Mosh-style replay
    // would otherwise show the old transcript + a blank prompt — invisible
    // amnesia).
    const banner =
      "\r\n\x1b[33m[hivemind] previous session could not be resumed — starting fresh with the same id\x1b[0m\r\n";
    this.take(session, banner);
    this.respawnInPlace(session, retrySpec);
    return true;
  }

  /** Replace a dead session's PTY with a fresh one using `retrySpec`. Keeps
   *  the same id, screen and client — the user sees a
   *  continuous tile that just spawned a different process underneath. Used
   *  by the quick-fail retry path on restored sessions whose first spawn
   *  hard-failed (a resume whose session was gone). */
  private respawnInPlace(session: Session, retrySpec: SpawnSpec): void {
    const p = this.factory(retrySpec);
    session.pty = p;
    session.paused = false; // fresh pty starts flowing
    session.pausedBy.clear();
    session.spec = retrySpec;
    session.exited = false;
    session.spawnedAt = Date.now();
    this.applyPause(session);
    p.onData((d) => {
      // Ignore output from a pty that's already been replaced by a later retry.
      if (session.pty !== p) return;
      this.output(session, d);
    });
    p.onExit((code, signal) => { if (session.pty === p) this.ended(session, code, signal); });
  }

  /** Its process ended. Put to sleep, its whole screen is saved and it waits frozen, as after a
   *  reboot; otherwise it is gone. */
  private async ended(session: Session, code: number, signal: number | undefined): Promise<boolean> {
    const id = session.id;
    if (session.carry) this.output(session, "", true); // its last bytes, whole or not
    session.exited = true;
    // A restored session that failed within restoreRetryMs could not resume what it was
    // given (the store check can miss, e.g. an agent pointed at another config dir). Retry
    // once, fresh. Observed, not guessed from its output.
    const sinceSpawn = Date.now() - session.spawnedAt;
    if (!session.sleeping && code !== 0 && sinceSpawn < this.restoreRetryMs && this.tryRestoreRetry(session)) return false;
    const slept = !!session.sleeping;
    if (!slept) {
      this.onTitle?.(id, ""); // a process that has ended is doing nothing
      for (const c of session.clients) c.onExit(code, signal);
    }
    if (slept) session.dirty = true; // its screen at sleep is saved even when nothing printed since
    const saved = this.flushSnapshot(session); // last write before drop
    if (slept) await saved;
    // What is left of its process group (a child that ignored the hangup) goes with it.
    if (slept) signalGroup(session.pty, "SIGKILL");
    const kept = slept && !session.killed && !session.dirty && !!this.loadSnapshot;
    // Asleep only once it is on disk; a save that failed is an end like any other.
    if (slept) {
      if (!kept) this.onTitle?.(id, "");
      for (const c of session.clients) c.onExit(code, signal, kept || undefined);
    }
    // A killed session is gone already, and a new one may have its id.
    if (this.sessions.get(id) === session) {
      this.sessions.delete(id);
      this.screens.send({ t: "close", id, epoch: session.epoch });
    }
    if (kept) {
      const info = this.infoOf(session);
      this.frozen.set(id, { load: () => this.loadSnapshot!(id), asleep: true, info: { ...info, state: "frozen", pid: null, viewers: 0, asleep: true } });
    }
    this.onEnd?.(id, kept); // asleep only once saved
    this.scheduleIdle();
    session.sleeping?.settle(kept);
    return kept;
  }

  /** End its process but keep its screen and spec, frozen as after a reboot: an attach restores it
   *  (`transformSpecOnRestore`). True once its screen is saved, and for one already frozen; false
   *  when it is not running or the save failed. */
  sleep(id: string): Promise<boolean> {
    const s = this.sessions.get(id);
    if (s?.sleeping) return s.sleeping.done;
    if (!s || s.exited) return s ? Promise.resolve(false) : this.markAsleep(id);
    let settle!: (kept: boolean) => void;
    s.sleeping = { done: new Promise<boolean>((r) => { settle = r; }), settle };
    const whole = this.screenNow(s, this.scrollback);
    const recent = this.screenNow(s, Math.min(RECENT_LINES, this.scrollback));
    void Promise.all([whole, recent]).then(([whole, recent]) => {
      if (s.exited) return;
      s.sleepScreen = { replay: this.screenOrRecent(s, whole).replay, recent: this.screenOrRecent(s, recent).replay };
      // Its output is read as it ends, or an agent writing as it exits waits for the SIGKILL.
      s.pausedBy.clear();
      this.applyPause(s);
      signalGroup(s.pty, "SIGHUP");
      const stubborn = setTimeout(() => { if (!s.exited) signalGroup(s.pty, "SIGKILL"); }, SLEEP_GRACE_MS);
      stubborn.unref?.();
    });
    return s.sleeping.done;
  }

  /** A session saved but not running (after a reboot) is marked asleep where it is saved. */
  private async markAsleep(id: string): Promise<boolean> {
    const kept = this.frozen.get(id);
    if (!kept) return false;
    if (kept.asleep) return true;
    const snap = kept.load();
    if (!snap || !this.onSnapshot) return false;
    try { await this.onSnapshot(id, { ...snap, sleeping: true }); } catch { return false; }
    if (this.frozen.get(id) !== kept) return false;
    kept.asleep = true;
    if (kept.info) kept.info = { ...kept.info, asleep: true };
    return true;
  }

  /** What a frozen session saved as its screen (title first), with its newest RECENT_LINES of
   *  scrollback unless `lines` asks for more (none: all of it); null when it is not frozen. */
  async savedScreen(id: string, lines?: number): Promise<string | null> {
    const kept = this.frozen.get(id);
    if (!kept || this.sessions.has(id)) return null;
    const snap = this.readSnapshot ? await this.readSnapshot(id) : kept.load();
    if (!snap || !this.frozen.has(id) || this.sessions.has(id)) return null;
    const recent = lines !== undefined && lines <= RECENT_LINES ? snap.recentReplay : undefined;
    return titled(snap.title, recent ?? snap.replay);
  }

  /** The screen now, with at most `lines` of scrollback, or null when the worker gave none. The
   *  worker takes it once it has read every chunk sent before the ask, so it covers the output up to
   *  `at`; the ring keeps what came after until it arrives. The mouse encoding goes between: the
   *  serialized screen restores the tracking mode but not the encoding (see screen-worker). */
  private async screenNow(s: Session, lines = this.scrollback): Promise<{ replay: string; seq: number } | null> {
    const at = s.seq;
    s.pinned.push(at);
    let shot: Awaited<ReturnType<ScreenThread["screen"]>>;
    try {
      shot = await this.screens.screen(s.id, s.epoch, Math.min(lines, this.scrollback));
    } finally {
      s.pinned.splice(s.pinned.indexOf(at), 1);
    }
    const tail = this.ringSince(s, at);
    if (shot.text === null || tail === null) return null;
    return { replay: shot.text + shot.modes + tail, seq: s.seq };
  }

  /** A viewer's screen when the worker gave none: the output the ring holds, said in the log. */
  private screenOrRecent(s: Session, snap: { replay: string; seq: number } | null): { replay: string; seq: number } {
    if (snap) return snap;
    console.error(`[pty-daemon] screen of ${s.id} is only its recent output`);
    return { replay: this.ringSince(s, s.seq - s.ringChars) ?? "", seq: s.seq };
  }

  /** Output after `seq`, or null when the ring no longer holds all of it. */
  private ringSince(s: Session, seq: number): string | null {
    if (seq < s.seq - s.ringChars) return null;
    let out = "";
    for (const chunk of s.ring) {
      if (chunk.end <= seq) continue;
      const begin = chunk.end - chunk.data.length;
      out += seq > begin ? chunk.data.slice(seq - begin) : chunk.data;
    }
    return out;
  }

  /** A read from the PTY, cut where a sequence ends; `flush` sends what was held back. */
  private output(session: Session, d: string, flush = false): void {
    const [ready, held] = flush ? [session.carry + d, ""] : splitAtBoundary(session.carry + d);
    session.carry = held;
    if (ready) this.take(session, ready);
  }

  /** Output the session produced: to its viewers first, then its ring and its screen. */
  private take(s: Session, d: string): void {
    this.onOutput?.(s.id);
    s.seq += d.length;
    s.ring.push({ end: s.seq, data: d });
    s.ringChars += d.length;
    const keep = s.pinned.length ? Math.min(...s.pinned) : Infinity;
    while (s.ringChars > RING_CHARS && s.ring.length > 1 && s.ring[0]!.end <= keep) s.ringChars -= s.ring.shift()!.data.length;
    for (const c of s.clients) c.onData(d, s.seq);
    this.screens.send({ t: "write", id: s.id, epoch: s.epoch, data: d, end: s.seq });
    // No worker, nothing to wait for: held then, a session would stay paused until one starts.
    if (!s.parseHeld && this.screens.running && s.seq - s.parsed > HOLD_CHARS) { s.parseHeld = true; this.applyPause(s); }
    s.dirty = true;
    this.scheduleSnapshot(s);
  }

  /** The live session `id` if it is still the instance `epoch` names. */
  private current(id: string, epoch: string): Session | undefined {
    const s = this.sessions.get(id);
    return s && s.epoch === epoch ? s : undefined;
  }

  private parsedTo(s: Session, at: number): void {
    s.parsed = at;
    if (s.seq - at <= RELEASE_CHARS) this.release(s);
  }

  private release(s: Session): void {
    if (!s.parseHeld) return;
    s.parseHeld = false;
    this.applyPause(s);
  }

  /** A new screen worker: every live session's screen is rebuilt from the output its ring holds,
   *  and its program asked to draw itself again. */
  private reopenScreens(): void {
    for (const s of this.sessions.values()) {
      if (s.exited) continue;
      const kept = this.ringSince(s, s.seq - s.ringChars) ?? "";
      if (s.seq > s.ringChars) console.error(`[pty-daemon] screen of ${s.id} rebuilt from its last ${s.ringChars} chars of output`);
      // The paste mode main keeps may have been set before what the ring still holds.
      const seed = (s.bracketed ? "\x1b[?2004h" : "") + kept;
      this.screens.send({ t: "open", id: s.id, epoch: s.epoch, cols: s.spec.cols, rows: s.spec.rows, scrollback: this.scrollback, seed, parsed: s.seq });
      s.parsed = s.seq;
      this.repaint(s.id);
    }
  }

  /** Re-attach a returning viewer with only the output it missed; null when that can't be exact
   *  (other session instance, or the gap is older than the ring) — then attach normally. */
  attachDelta(id: string, client: SessionClient, since: { seq: number; epoch: string }, cols: number, rows: number, view = false): AttachResult | null {
    const s = this.sessions.get(id);
    if (!s || s.exited || s.epoch !== since.epoch || since.seq > s.seq) return null;
    const replay = this.ringSince(s, since.seq);
    if (replay === null) return null;
    s.clients.add(client);
    if (!view) this.interacts(s, client, cols, rows);
    this.cancelIdle();
    return { pid: s.pty.pid, isNew: false, replay, seq: s.seq, epoch: s.epoch, cols: s.spec.cols, rows: s.spec.rows };
  }

  /** A viewer attaching is interacting: every pause is cleared (one that paused and then lost its
   *  link may never resume), and its size wins. */
  private interacts(s: Session, client: SessionClient, cols: number, rows: number): void {
    s.pausedBy.clear();
    this.applyPause(s);
    this.touch(s, client, { cols, rows });
    this.applySize(s, cols, rows);
  }

  /** The current screen, for a viewer that fell too far behind to be sent every byte, with at most
   *  `lines` of its scrollback. */
  async snapshot(id: string, lines?: number): Promise<{ replay: string; seq: number; epoch: string } | null> {
    const s = this.sessions.get(id);
    if (!s || s.exited) return null;
    const snap = this.screenOrRecent(s, await this.screenNow(s, lines));
    return { replay: this.withTitle(s, snap.replay), seq: snap.seq, epoch: s.epoch };
  }

  /** Typing is interacting: the typing viewer takes the size back. */
  write(id: string, data: string, client?: SessionClient, paste?: boolean): void {
    const s = this.sessions.get(id);
    if (!s) return;
    // A message, not keystrokes: hand it over the way a terminal hands over a paste, using
    // whether the app running here turned bracketed paste on.
    if (paste) data = pasteText(data, s.bracketed);
    else if (s.spec.terminalName && data.startsWith("\x1bP>|")) data = data.replace(NAME_REPLY, `\x1bP>|${s.spec.terminalName}\x1b\\`);
    const own = client && s.sizes.get(client);
    if (own) {
      this.touch(s, client!, own);
      if (own.cols !== s.spec.cols || own.rows !== s.spec.rows) this.applySize(s, own.cols, own.rows);
    }
    s.pty.write(data);
  }

  /** Record a viewer's size and make it the most recent interactor. */
  private touch(s: Session, client: SessionClient, size: { cols: number; rows: number }): void {
    s.sizes.delete(client);
    s.sizes.set(client, size);
  }

  /** Stop reading the child's output while any viewer is paused. */
  pause(id: string, client?: SessionClient): void {
    const s = this.sessions.get(id);
    if (!s || s.exited || s.sleeping) return;
    s.pausedBy.add(client ?? null);
    this.applyPause(s);
  }
  /** Undo that viewer's `pause`. */
  resume(id: string, client?: SessionClient): void {
    const s = this.sessions.get(id);
    if (!s) return;
    s.pausedBy.delete(client ?? null);
    this.applyPause(s);
  }
  private applyPause(s: Session): void {
    const paused = s.pausedBy.size > 0 || s.parseHeld;
    if (!!s.paused === paused) return;
    s.paused = paused;
    try {
      if (paused) s.pty.pause?.();
      else s.pty.resume?.();
    } catch {
      /* pty already gone */
    }
    if (paused) this.watchPaused(s);
  }

  /** A paused PTY whose process has ended is read to its end: there is nothing left to hold back,
   *  and unread, its last output (often the error that ended it) would be lost. */
  private watchPaused(s: Session): void {
    if (s.pauseWatch) return;
    const p = s.pty;
    s.pauseWatch = setInterval(() => {
      const gone = s.pty !== p || !s.paused || !alive(p.pid);
      if (!gone) return;
      clearInterval(s.pauseWatch);
      s.pauseWatch = undefined;
      if (s.pty === p && s.paused) try { p.resume?.(); } catch { /* pty already gone */ }
    }, PAUSE_WATCH_MS);
    s.pauseWatch.unref?.();
  }

  /** Resizing is interacting: that viewer's size wins. */
  /** Its program redraws all of its screen, its size unchanged, so the screen read meanwhile is
   *  never a row short: its process group is told the size changed. ConPTY has no signals: its
   *  size steps a row down and back, this screen kept at its size. */
  repaint(id: string): void {
    const s = this.sessions.get(id);
    if (!s || s.exited) return;
    if (process.platform === "win32") {
      if (s.spec.rows < 2) return;
      try {
        s.pty.resize(s.spec.cols, s.spec.rows - 1);
        s.pty.resize(s.spec.cols, s.spec.rows);
      } catch { /* resize on a dying pty */ }
      return;
    }
    for (const to of [-s.pty.pid, s.pty.pid]) {
      try {
        process.kill(to, "SIGWINCH");
        return;
      } catch { /* not a group of its own, or gone */ }
    }
  }

  resize(id: string, cols: number, rows: number, client?: SessionClient): void {
    const s = this.sessions.get(id);
    if (!s) return;
    if (client && s.clients.has(client)) this.touch(s, client, { cols, rows });
    this.applySize(s, cols, rows);
  }
  private applySize(s: Session, cols: number, rows: number): void {
    const changed = cols !== s.spec.cols || rows !== s.spec.rows;
    s.spec = { ...s.spec, cols, rows };
    try {
      s.pty.resize(cols, rows);
    } catch {
      /* resize on a dying pty — ignore */
    }
    if (changed) this.screens.send({ t: "resize", id: s.id, epoch: s.epoch, cols, rows });
    // Every viewer is told: one that only watches draws the session at its size.
    if (changed) for (const c of s.clients) c.onSize?.(cols, rows);
  }

  /** Stop streaming to a viewer but keep the process alive; no `client` drops every viewer. */
  detach(id: string, client?: SessionClient): void {
    const s = this.sessions.get(id);
    if (s) {
      if (client) {
        s.clients.delete(client);
        s.sizes.delete(client);
        s.pausedBy.delete(client);
        // A departing size owner hands the size to the most recent remaining viewer.
        const heir = Array.from(s.sizes.values()).pop();
        if (heir && (heir.cols !== s.spec.cols || heir.rows !== s.spec.rows)) this.applySize(s, heir.cols, heir.rows);
      } else {
        s.clients.clear();
        s.sizes.clear();
        s.pausedBy.clear();
      }
      if (s.clients.size === 0) s.pausedBy.clear();
      this.applyPause(s);
      this.flushSnapshot(s);
    }
    this.scheduleIdle();
  }

  /** Explicit close: terminate the process AND remove its persisted snapshot.
   *  Order matters: suppress further flush + client emission BEFORE killing
   *  the PTY, so node-pty's async `onExit` (which fires AFTER kill returns)
   *  doesn't (a) call write() on a disposed term — would throw — and (b)
   *  resurrect the just-evicted snapshot file via flushSnapshot's persist
   *  callback. Both bugs were live before this guard. */
  kill(id: string, killer?: SessionClient): void {
    const s = this.sessions.get(id);
    if (s) {
      s.dirty = false;     // makes any subsequent flushSnapshot a no-op
      s.killed = true;
      // Other viewers must learn it's gone (reported like a SIGHUP exit); the killer already knows.
      const others = Array.from(s.clients).filter((c) => c !== killer);
      s.clients.clear();   // suppresses the pty's late onExit to anyone
      for (const c of others) { try { c.onExit(0, 1); } catch { /* viewer gone */ } }
      this.cancelSnapshotTimer(id);
      try {
        s.pty.kill();
      } catch {
        /* already gone */
      }
      this.screens.send({ t: "close", id, epoch: s.epoch });
      this.sessions.delete(id);
    }
    // Also evict from frozen + on disk — kill ≠ detach.
    if (this.frozen.delete(id) || s) this.onSnapshotEvict?.(id);
    this.scheduleIdle();
  }

  killAll(): void {
    for (const id of Array.from(this.sessions.keys())) this.kill(id);
  }

  list(): string[] {
    const ids = new Set(this.sessions.keys());
    for (const id of this.frozen.keys()) ids.add(id);
    return Array.from(ids);
  }

  /** What a live session runs with: what it was asked for, as its agent's launch made it. */
  spawnedWith(id: string): SpawnSpec | undefined {
    const s = this.sessions.get(id);
    return s && !s.exited ? s.spec : undefined;
  }

  /** Live and frozen sessions, for `hive ps`. */
  /** The command a live session runs. */
  commandOf(id: string): string | undefined {
    return this.sessions.get(id)?.spec.cmd;
  }

  /** The visible rows of each live session's screen as text, its cursor, and the command it runs;
   *  while the cursor shows, whether that command holds its terminal (`own`: undefined where that
   *  cannot be told). Null when the screen worker gave no answer: unknown, not gone. */
  async viewports(ids: string[]): Promise<Map<string, { cmd: string; screen: string; cursor: ScreenCursor; own?: boolean }> | null> {
    const live = ids.filter((id) => this.hasLive(id));
    const out = new Map<string, { cmd: string; screen: string; cursor: ScreenCursor; own?: boolean }>();
    if (!live.length) return out;
    const rows = await this.screens.rows(live);
    if (!rows) return null;
    for (const [id, { text, cursor }] of rows) {
      const s = this.sessions.get(id);
      if (!s || s.exited) continue;
      // One read of /proc for each session that printed, and only where the line needs it.
      const own = cursor.hidden ? undefined : s.pty.holdsTerminal?.();
      out.set(id, { cmd: s.spec.cmd, screen: text, cursor, ...(own === undefined ? {} : { own }) });
    }
    return out;
  }

  info(): SessionInfo[] {
    const out: SessionInfo[] = [];
    for (const s of this.sessions.values()) if (!s.exited) out.push(this.infoOf(s));
    // Frozen snapshots are read on demand (startup does not load them), each once: what it says
    // is kept, as nothing changes it until it is restored.
    for (const [id, kept] of this.frozen) {
      if (this.sessions.has(id)) continue;
      if (!kept.info) {
        const f = kept.load();
        if (!f) continue;
        kept.asleep = !!f.sleeping;
        kept.info = {
          id: f.id, state: "frozen", cmd: f.spec.cmd, args: f.spec.args ?? [], cwd: f.spec.cwd,
          pid: null, viewers: 0, cols: f.spec.cols, rows: f.spec.rows,
          ...(f.title ? { title: f.title } : {}), ...(f.sleeping ? { asleep: true } : {}),
        };
      }
      out.push(kept.info);
    }
    return out;
  }

  private infoOf(s: Session): SessionInfo {
    return {
      id: s.id, state: "live", cmd: s.spec.cmd, args: s.spec.args ?? [], cwd: s.spec.cwd,
      pid: s.pty.pid, viewers: s.clients.size, cols: s.spec.cols, rows: s.spec.rows,
      ...(s.lastTitle ? { title: s.lastTitle } : {}),
      ...(s.pty.holdsTerminal?.() === false ? { command: true as const } : {}),
    };
  }

  has(id: string): boolean {
    return this.hasLive(id) || this.frozen.has(id);
  }

  /** Running now, as opposed to saved before a reboot and restored on attach. */
  hasLive(id: string): boolean {
    const s = this.sessions.get(id);
    return !!s && !s.exited;
  }

  size(): number {
    return this.sessions.size;
  }

  /** Force a snapshot of every live session — call on graceful daemon shutdown.
   *  RETURNS a Promise that resolves AFTER every snapshot is flushed to disk.
   *  Process-exit handlers MUST `await` this before `process.exit(0)`; without
   *  the await, the screens never arrive (event loop dead) and the
   *  debounce window's worth of state is silently lost on every graceful stop. */
  flushAll(): Promise<void> {
    for (const s of this.sessions.values()) void this.flushSnapshot(s);
    return Promise.all(this.saving).then(() => undefined);
  }

  // ── snapshot scheduling ────────────────────────────────────────────────────
  /** Throttled disk write. Called on every PTY data event; the write happens
   *  snapshotDebounceMs after the FIRST unwritten event, so a chatty session
   *  neither hammers the disk nor goes unwritten while it keeps printing (a
   *  daemon killed then would have nothing to restore). flushSnapshot bypasses it. */
  private scheduleSnapshot(s: Session): void {
    if (!this.onSnapshot) return;
    if (!s.dirty || this.snapshotTimers.has(s.id)) return;
    const t = setTimeout(() => {
      this.snapshotTimers.delete(s.id);
      // Fire-and-forget: the debounced path doesn't need an await chain — the
      // next data event will reschedule if this write is in-flight. flushAll
      // (SIGTERM path) needs the Promise — that's the only awaiting caller.
      void this.flushSnapshot(s, Math.min(SAVED_SCROLLBACK, this.scrollback));
    }, this.snapshotDebounceMs);
    t.unref?.();
    this.snapshotTimers.set(s.id, t);
  }
  private flushSnapshot(s: Session, lines = this.scrollback): Promise<void> {
    if (!this.onSnapshot || s.killed) return Promise.resolve();
    if (!s.dirty && s.savedLines >= lines) return Promise.resolve();
    this.cancelSnapshotTimer(s.id);
    s.dirty = false;
    s.savedLines = lines;
    const screen = s.sleepScreen ? Promise.resolve(s.sleepScreen) : this.screenNow(s, lines);
    const saved = screen.then(async (snap) => {
      // Killed while the screen was taken: writing now would resurrect it on the next boot.
      if (s.killed) return;
      // No screen from the worker: the save on disk stays as it was, and a later one tries again.
      if (!snap) { s.dirty = true; return; }
      try {
        await this.onSnapshot?.(s.id, {
          id: s.id,
          spec: s.spec,
          ...(s.asked ? { asked: s.asked } : {}),
          replay: snap.replay,
          ...(s.sleepScreen ? { recentReplay: s.sleepScreen.recent } : {}),
          // Asked to sleep, it is asleep, even if it ended by itself before its screen was read.
          ...(s.sleeping ? { sleeping: true as const } : {}),
          title: s.lastTitle,
          savedAt: Date.now(),
        });
      } catch {
        // Disk write failed — re-dirty so a later attempt retries.
        s.dirty = true;
      }
    });
    this.saving.add(saved);
    void saved.finally(() => this.saving.delete(saved));
    return saved;
  }
  private cancelSnapshotTimer(id: string): void {
    const t = this.snapshotTimers.get(id);
    if (t) {
      clearTimeout(t);
      this.snapshotTimers.delete(id);
    }
  }

  // ── idle shutdown (no orphan daemons) ──────────────────────────────────────
  private scheduleIdle(): void {
    // Frozen sessions don't block idle exit — they live on disk regardless, so
    // dropping them from memory just means the NEXT daemon boot will reload
    // them (cheap). Holding the daemon up indefinitely waiting for a client
    // that may never come is the worse failure mode.
    if (this.sessions.size > 0 || !this.idleMs || !this.onEmpty) return;
    this.cancelIdle();
    this.idleTimer = setTimeout(() => {
      if (this.sessions.size === 0) this.onEmpty?.();
    }, this.idleMs);
  }

  private cancelIdle(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
  }
}
