/**
 * The agent-provider contract. ONE registration per CLI coding agent, read by
 * the desktop UI, the `hive` CLI and the HCP control plane from a single
 * catalog (catalog.ts). Two halves, split by where the code can run:
 *
 *   - `AgentProviderDef` is BROWSER-SAFE: the identity (id / label / binary /
 *     aliases / default args), the explicit capability set, and the
 *     screen-scrape status detector — all read from the agent's manifest.
 *   - `AgentNodeParts` (wired in node.ts) is the daemon-side half: spawn-time
 *     spec transforms (session resume + signal hook injection), daemon-start
 *     preparation (writing provider assets, seeding a config-home overlay) and
 *     the provider-owned asset sources. Built from the same manifest.
 *
 * An agent is one directory: its `agent.yaml` and the files that manifest names.
 */
import type { AgentEventName, InputKind, TurnOutcome } from "./events.js";
import type { ScreenReading } from "./detect-rules.js";

/** "blocked" = needs the human (approval or question). */
export type AgentState = "idle" | "working" | "blocked";

/** UI status buckets a tile renders. claude distinguishes permission/question;
 *  every other agent collapses both into "blocked". */
export type TileStatus = "working" | "idle" | "blocked" | "permission" | "question";

/** What a provider can and cannot do — declared, typed, and surfaced: the UI
 *  labels a non-worker, the CLI/HCP refuse what a provider cannot deliver
 *  instead of timing out. Every field is required so an absence is a decision,
 *  never an omission. */
export interface AgentCapabilities {
  /** How the initial task reaches the agent: a trailing positional argv the CLI
   *  auto-submits (deterministic), or typed into its TUI once it reads idle. */
  promptDelivery: "argv" | "typed";
  /** Emits deterministic turn events (a Stop hook / a bridge extension) — the
   *  precondition for being an HCP WORKER: `hive ctl read` and `workflow` can
   *  gather its reply. false = scrape-only status; drive it by hand. */
  turnSignal: boolean;
  /** Session resume across a daemon restart: none, the newest session for the
   *  tile's cwd, or the tile's OWN session (a captured / pre-assigned id). */
  resume: "none" | "cwd" | "tile";
  /** What `hive ctl spawn --supervise` can do for this runtime:
   *  - "broker": its tool-permission prompts are brokered to the supervising
   *    agent (a blocking pre-tool hook), falling back to the human.
   *  - "human": it has its own permission prompts but no broker hook — a
   *    supervise request is accepted and the prompts stay with the human.
   *  - "none": it has NO permission system at all, so there is nothing to
   *    gate or fall back to; a supervise request is refused at spawn. */
  supervise: "broker" | "human" | "none";
  /** The scrape detector has a "blocked" (needs-you) branch. Without one an
   *  approval prompt reads as idle and the notification says "Finished". */
  blockedDetection: boolean;
}

export interface AgentIcon {
  viewBox: string;
  /** Inner SVG markup, drawn from `shapes`: escaped values on allowed shapes, never markup. */
  body: string;
  /** Root <svg> attributes (e.g. fill, stroke, strokeWidth, fillRule). */
  attrs?: Record<string, string>;
  /** Its shapes, as its manifest gives them: what a device without SVG markup draws. */
  shapes: Array<Record<string, Record<string, string | number>>>;
}

/** A launch setting an agent offers. The agent declares the flag; the values
 *  are read from its CLI at runtime (see options.ts). `model` and `mode` are the
 *  ids `hive ctl spawn --model/--mode` address. */
export interface AgentOption {
  id: string;
  label: string;
  /** A chosen value is passed as `flag value`. Absent: only `values` are accepted. */
  flag?: string;
  /** Values that need other argv than `flag value` (e.g. `yolo: ["--yolo"]`). */
  values?: Record<string, string[]>;
  /** Hivemind's posture when nothing is chosen; unset passes nothing. */
  default?: string;
  /** A subcommand listing the values, one per line (it runs a command, so the review names it). */
  list?: { args: string[]; skip?: number; format?: string };
  /** What a worker with no human at its tile runs with. */
  unattended?: string;
}

export interface AgentInstall {
  /** The vendor's install page (https). */
  url: string;
  /** A one-line install command to copy. */
  command?: string;
}

/** Option id → value for one launch. Unset or "" = not chosen. */
export type SpawnOptions = Partial<Record<string, string>>;

/** How to find a session this CLI wrote. Two shapes cover every CLI we have met. */
export interface SessionFind {
  /** `jsonl-header`: one file per session, first line a JSON header.
   *  `dir-meta`: a directory per session under a per-workspace directory. */
  strategy: "jsonl-header" | "dir-meta";
  /** Store root; `{home}` is the only placeholder. */
  root: string;
  /** jsonl-header: file extension to consider (default `.jsonl`). */
  ext?: string;
  /** jsonl-header: dotted paths into the header. */
  cwdPath?: string;
  idPath?: string;
  /** jsonl-header: header fields that must equal these values for the line to count. */
  require?: Record<string, string>;
  /** dir-meta: how the per-workspace directory is named. */
  dirKey?: "md5-cwd" | "cwd";
  /** dir-meta: the metadata file in each session directory (default `meta.json`). */
  meta?: string;
  /** dir-meta: timestamp fields, newest wins; first one present is used. */
  newestBy?: string[];
  /** dir-meta: skip a session whose metadata has these values. */
  skipWhen?: Record<string, unknown>;
}

/** How to list the agent's sessions. With `args`, its CLI prints a JSON array of records and
 *  the paths point into each one. Without, the sessions are the files its store keeps
 *  (`resume.find` or `resume.exists`), and `lines` says how many of each file's first lines to
 *  read: a field comes from the first of them that has it. */
export interface SessionList {
  args?: string[];
  idPath?: string;
  lines?: number;
  cwdPath?: string;
  /** In order of preference. May be what the agent wrote. */
  titlePath?: string | string[];
  /** Where the user's own first prompt is, as opposed to a title the agent wrote. */
  promptPath?: string | string[];
  /** Epoch milliseconds or an ISO date. */
  updatedPath?: string;
}

/** One of an agent's sessions, as the host lists them. */
export interface SessionInfo {
  id: string;
  cwd?: string;
  title?: string;
  /** The first line of the user's first prompt. */
  prompt?: string;
  /** Epoch milliseconds. */
  updated?: number;
}

export interface AgentSession {
  /** The agent's own listing of its sessions, when it has one. */
  list?: SessionList;
  /** Give a fresh session an id we choose, so a restore can ask for it by name. */
  bind?: {
    /** Tokens placed before the tile's own; `{newId}` is the generated id. */
    args: string[];
    /** Arguments that mean the user is steering the session themselves — leave it alone. */
    unless?: string[];
  };
  resume?: {
    /** Tokens appended on restore; `{id}` is the session to resume. */
    args: string[];
    /** Where the session store is, when the id has to be found on disk. */
    find?: SessionFind;
    /** Where else the id may come from, in order of preference. */
    from?: {
      /** The live session our tracker hook recorded for this tile. */
      tracked?: boolean;
      /** The id bound at spawn, whose flag is removed as the resume is added. */
      bound?: string;
    };
    /** Nothing known: a best-effort argument rather than a fresh session. */
    fallback?: string[];
    /** Where a session is kept, `{id}` for its id and one `*` for a directory whose name the
     *  host does not know (a whole path segment). A session not there is not
     *  resumed; the tile starts fresh under the same id instead. */
    exists?: string;
    /** Where the resume goes: `before` the tile's own arguments, `beforeLaunch` after them
     *  but ahead of what the launch adds, or last of all (the default). */
    position?: "before" | "beforeLaunch" | "after";
  };
  /** How the session file `resume.exists` names says what the person, the agent and its tools
   *  said to each other, which Hivemind reads as the conversation the person's phone shows
   *  (spec/agents.md "Conversation"). */
  transcript?: AgentTranscript;
}

/** A session file read as a conversation: one JSON record a line, each read by the rules in
 *  `said`. Every path is a field path (`message.content`) into the record, or into an item of a
 *  list in it. */
export interface AgentTranscript {
  /** The record's id. */
  id: string;
  /** When it was written, an ISO 8601 time. */
  at: string;
  /** A record with any of these values says nothing. */
  skipWhen?: Record<string, string | number | boolean>;
  said: TranscriptRule[];
  /** What the agent's own program wrote into the file as if the person had said it, read before
   *  `said`: a record or item one of these reads, `said` does not. */
  notices?: TranscriptNotice[];
  /** Elements the agent wraps round what the person pasted: their text shows without the tags. */
  unwrap?: string[];
}

/** One kind of text the agent's own program wrote: the records it is in (`require`, and none of
 *  `unless`), the record itself or each item of the list `each` (those `item` requires), where its
 *  text is, and what that says. With `elements`, the whole text is those elements and nothing else,
 *  the first of them always: text that merely mentions one is not this. */
export interface TranscriptNotice {
  require?: Record<string, string | number | boolean>;
  unless?: Record<string, string | number | boolean>;
  each?: string;
  item?: Record<string, string | number | boolean>;
  text?: string;
  elements?: string[];
  /** What `when` is held against: an element of `elements`, or `element.child`; else the text. */
  reads?: string;
  /** Elements, or `element.child`, shown once the person opens it, a part each. */
  detail?: string[];
  /** `person`: the person's own words in the program's wrapping, as a command they typed; else a
   *  notice. */
  who?: "person";
  /** What it says: the first that fits. */
  says: TranscriptSaying[];
}

/** `when`: what `reads` says, `{name}` for a part that may be anything and a `*` last for any end;
 *  none, whatever it says. `say`: the line, `{name}` for a part of `when` or an element (nothing
 *  left: it says nothing). `quiet`: it should barely register. */
export interface TranscriptSaying {
  when?: string;
  say: string;
  quiet?: true;
}

/** One way a record says something: the records it reads (`require`: each field equal to its
 *  value), the record itself or each item of the list `each` (those `item` requires), and what
 *  it reads there: exactly one of text said by `who`, a tool the agent used, or what a tool gave
 *  back. Rules over the same list read it together, each item by the first that requires it. */
export interface TranscriptRule {
  require?: Record<string, string | number | boolean>;
  each?: string;
  item?: Record<string, string | number | boolean>;
  text?: string;
  who?: "person" | "agent";
  /** `about`: what the use is about, the first of these that is text. `asks`: where its input
   *  asks the person questions to choose an answer to. `input`: its input, shown whole when the
   *  person unfolds it. */
  tool?: { id: string; name: string; about?: string[]; asks?: TranscriptAsks; input?: string };
  /** `text`: text, or a list whose items' `text` are joined a line each. `error`: when true. */
  result?: { of: string; text: string; error?: string };
}

/** Where a tool use's input asks the person questions, each with options to choose from: the list
 *  of questions (a path into the item), and in each question its text, its options' list, each
 *  option's label and what it means, and whether several may be chosen. */
export interface TranscriptAsks {
  list: string;
  question: string;
  options: string;
  label: string;
  description?: string;
  many?: string;
}

/** A file inside the overlay that Hivemind writes rather than links. */
export interface AgentHomeFile {
  name: string;
  /** Start from the file of the same name in the real directory, if it exists. */
  merge?: boolean;
  /** JSON keys forced on top. */
  set?: Record<string, unknown>;
}

/**
 * A private home for an agent whose CLI reads its configuration from one. Every child of
 * the real directory is linked in, so login, sessions and history stay shared; only the
 * files named here are ours.
 */
export interface AgentHome {
  /** Directory under the agent's private directory that the CLI is pointed at. */
  root: string;
  /** The configuration directory inside it. */
  dir: string;
  /** The real directory whose children are linked in. */
  mirror: string;
  /** The environment variable that points the CLI at the overlay. */
  env: string;
  /** Files Hivemind writes into the overlay instead of linking. */
  own?: AgentHomeFile[];
}

/** One hook of ours, wired into an agent's own configuration format. */
export interface AgentHookEntry {
  /** Which of Hivemind's hook scripts (`tracker`, `plan`, `approval`, …). Exactly one of
   *  `hook`, `emit` and `writing`. */
  hook?: string;
  /** The canonical event this native event reports; rendered as the generic `event` script. */
  emit?: AgentEventName;
  /** `turn.ended` only: how the turn ended (default `done`). */
  outcome?: TurnOutcome;
  /** `input.requested` only: what the agent is waiting for (default `other`). */
  kind?: InputKind;
  /** Seconds, in the agent's own hook contract. */
  timeout?: number;
  /** Which tools it applies to; `supervise` derives it from the supervision policy. */
  matcher?: string;
  /** `supervised` includes this entry only for a tile that runs under supervision. */
  when?: "supervised";
  /** `input.requested` only: the hook can carry the answer, and holds until it has one. */
  answer?: HookAnswer;
  /** `turn.ended` only: the field of the agent's payload that holds the turn's reply, handed to
   *  the host ahead of the turn's end. */
  reply?: string;
  /** The native event hands over what the agent is writing, a piece at a time: where in its payload.
   *  Wired only where the native hook runs, as the agent waits for each. */
  writing?: HookWriting;
}

/** The fields of the payload that hold a piece of a message being written: the message's id, the
 *  piece's place in it from 0, and its text. */
export interface HookWriting { message: string; part: string; text: string }

/** What a hook prints to answer what its agent asks: a map each, filled. `{message}` is the
 *  reason a person gave for a denial; `{input}` the tool's input with the chosen answer set. */
export interface HookAnswer {
  allow: Record<string, unknown>;
  deny: Record<string, unknown>;
  /** Answers the questions its tool asks: `{input}` with each answer at `chosen`, keyed by its
   *  question's text as `asks` reads the tool's input. */
  choose?: Record<string, unknown>;
  asks?: TranscriptAsks;
  chosen?: string;
  /** Tools left to the agent's own prompt. */
  leave?: string[];
}

/** How an agent is told to call our hooks: which events, and where the config goes. */
export interface AgentHooks {
  /** Event name → the hooks it fires. An entry whose script is unavailable is dropped. */
  events: Record<string, AgentHookEntry | AgentHookEntry[]>;
  /** The document shape; `{events}` is where the rendered events go. */
  template?: string;
  /** One command, in this agent's shape. `{command}` is the command line; `{timeout}` and
   *  any other placeholder is dropped when the event did not ask for it. */
  entry?: Record<string, unknown>;
  /** How one event's commands are wrapped — `{entries}` is the list. `false` for an agent
   *  whose events are simply a list of commands. */
  group?: Record<string, unknown> | false;
  /** Delivered as this argument, with the document inline. */
  arg?: string;
  /** Or written to this asset name instead. */
  file?: string;
  /** The name this agent's terminal answers with when asked (XTVERSION), for an agent that picks its
   *  behaviour by that name and its document sets the rest of it. Only while it runs with this
   *  document: one started with its own `arg` keeps the terminal's own name. */
  terminalName?: string;
  /** The document's syntax: JSON (the default), or a TOML inline table for a CLI whose
   *  configuration is TOML (`-c hooks={events}`). */
  format?: "json" | "toml";
  /** The commands name no tile: for an agent that asks its user to trust each distinct hook
   *  command once, so every tile runs the same commands and the tile rides the spawn env. */
  stable?: boolean;
  /** The agent runs a hook only once its user has trusted that exact handler, and reads that
   *  trust from its configuration too: the document then carries the trust for the hooks it
   *  wrote, so the agent never asks about ours. Any other hook it still asks about. */
  trust?: "codex";
}

/** A file an agent needs on disk before it runs: a bridge extension, a hook script, a
 *  config its CLI reads. Written into that agent's private directory, never anywhere else. */
export interface AgentAsset {
  /** File name inside the agent's private directory. */
  name: string;
  /** The file beside the manifest whose contents are written. */
  file: string;
  /** A hook this script is: `events` may name it like one of ours, and it runs with the SDK. */
  hook?: string;
  /** The canonical events this script reports — what the agent can be relied on for. */
  produces?: AgentEventName[];
}

/** What a launch needs beyond the command itself. */
export interface AgentLaunch {
  /** Give it the control plane: socket, token, tile id, agent id, depth. Only when the
   *  daemon actually has a socket and token — otherwise the agent runs without them. */
  hcp?: boolean;
  /** Appended at spawn unless already there. `{asset:name}` resolves to a written file. */
  args?: string[];
  /** A subcommand this agent is always launched through, added when the command line does
   *  not already have it (`kiro chat …`). */
  subcommand?: string;
  /** These arguments select something that lives in the private home — skip them when the
   *  home is not there, so a failed overlay degrades the agent instead of breaking it. */
  requiresHome?: boolean;
  /** Extra environment; values take the same placeholders. */
  env?: Record<string, string>;
  /** Variables this CLI sets in the processes it starts that must not reach a terminal the
   *  host starts — a marker that makes a child think it runs inside this CLI. Removed from
   *  every terminal, since the host itself may have been started from inside one. */
  unsetEnv?: string[];
}

export interface AgentProviderDef {
  /** Stable id — the tile/detector/CLI key ("claude", "codex", …). */
  id: string;
  /** Human label (pickers, tooltips). */
  label: string;
  /** The binary hivemind spawns. Spec matching is by basename equality. */
  bin: string;
  /** Other basenames that identify a USER-RUN instance of this agent for status
   *  scraping only (never spawned by hivemind). */
  aliases?: string[];
  /** Default args layered under the spawn (permission posture etc.). */
  defaultArgs?: string[];
  /** Spawnable from the UI / CLI today. false = recognised for status only. */
  enabled: boolean;
  caps: AgentCapabilities;
  /** Screen-scrape status for a rendered viewport. A def WITHOUT one is not
   *  recognised for status at all (a user-run tile of it is treated like any
   *  unknown program): it exists for `hive agent detect` / `--assignee` only,
   *  until real screen text is captured. */
  detect?: (screen: string) => ScreenReading;
  /** Whether a row of its screen, alone and as the screen shows it, is its own chrome (its spinner
   *  and timer, a status bar), which a tile's last line passes over (manifest `detect.chrome`). */
  chrome?: (row: string) => boolean;
  /** The agent's mark as inline SVG: the viewBox, the inner markup (paths /
   *  shapes using `currentColor`) and any root attributes (fill / stroke /
   *  fillRule). Rendered by the UI generically — no per-provider React code. */
  icon: AgentIcon;
  /** One line shown wherever the agent is offered when it cannot be a worker. */
  note?: string;
  options?: readonly AgentOption[];
  /** Where to get the CLI when this machine does not have it. Shown, never run. */
  install?: AgentInstall;
  /** The oldest Hivemind that can run it, as the catalog lists it. */
  minAppVersion?: string;
  /** Where this CLI keeps its sessions, so a restore can find the one for a cwd. */
  session?: AgentSession;
  /** How this CLI is told to call our hooks. */
  hooks?: AgentHooks;
  /** A private configuration home this agent runs with. */
  home?: AgentHome;
  /** Files this agent needs written before it can run. */
  assets?: readonly AgentAsset[];
  /** Arguments and environment every launch of this agent gets. */
  launch?: AgentLaunch;
  /** The repo whose `.hivemind/agents/` this came from. Set by the loader, never read
   *  from a manifest: it is what keeps a repo's agent to that repo's own tiles. */
  sourceRoot?: string;
  /** The folder this manifest was read from, so the daemon can find the files it ships
   *  beside it. Set by the loader, never read from a manifest. Absent for the agents
   *  compiled into the binary — their files are compiled in too. */
  dir?: string;
  /** Window-title templates (see ManifestSpawn.titles). */
  titles?: readonly string[];
  /** The tile label for the n-th spawn (default `"<label> #<n>"`). */
  spawnLabel?: (n: number, opts: SpawnOptions) => string;
  /** Startup screens the host may answer because the launch flags already answered them
   *  (see ManifestSpawn.dismiss). `keys` are the tokens `hive ctl keys` takes. */
  dismiss?: ReadonlyArray<{ match: (screen: string) => boolean; keys: readonly string[] }>;
  /** How the person's answer to one of the agent's own prompts is typed, from another of their
   *  devices (a phone's Allow / Deny): by the wait's name (what its screen says it is, else its
   *  kind), the keys that allow what it asks and the keys that deny it. Tokens as `hive ctl keys`
   *  takes them. */
  answer?: Readonly<Record<string, AnswerKeys>>;
  /** The keys that choose an option of the question its tool asks (`session.transcript`'s
   *  `asks`), `{n}` the option's number from 1. */
  choose?: readonly string[];
  /** The keys that interrupt its turn, typed from another of the person's devices (a phone's
   *  Stop). Tokens as `hive ctl keys` takes them. */
  interrupt?: readonly string[];
  /** It reads a message typed while it works, at its next step. */
  steer?: boolean;
  /** It attaches an image whose path is pasted alone into its prompt. */
  pastedImages?: boolean;
  /** Whether its screen, up to the cursor, shows its prompt with nothing typed there (see
   *  AgentManifest.emptyPrompt). */
  emptyPrompt?: (upToCursor: string) => boolean;
  /** The slash commands it takes at its prompt (see AgentManifest.commands). */
  commands?: AgentCommands;
}

/** The slash commands an agent takes: its own, and the folders it reads more from, each a path
 *  under `{home}/` (the person's) or `{folder}/` (the project's), later ones shadowing earlier. */
export interface AgentCommands {
  builtIn?: readonly { name: string; description?: string }[];
  /** `skills`: a folder per command, its `SKILL.md` saying it; else a file per command, `*.md`, a
   *  subfolder's put before its name with `:`. `prefix` goes before each name. */
  folders?: readonly { path: string; skills?: boolean; prefix?: string }[];
}

/** The keys that allow, and the keys that deny, what an agent asks on its screen. */
export interface AnswerKeys {
  allow: readonly string[];
  deny: readonly string[];
}

// ── daemon-side ──────────────────────────────────────────────────────────────

/** A PTY spawn request (mirrors the daemon's SessionManager spec). */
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

/** Spawn-time spec transforms a provider contributes. Each MUST no-op for specs
 *  it doesn't own (basename check) so providers compose by simple chaining. */
export interface ProviderResumeTransforms {
  /** Fresh spawn: bind a deterministic session id + inject signal hooks. */
  transformSpecOnSpawn?: (spec: SpawnSpec, id: string) => SpawnSpec;
  /** Restore after a daemon restart: resume the prior session. `spec` is what was asked for,
   *  `ran` what it last ran with; without `ran`, `spec` is what it ran with. */
  transformSpecOnRestore?: (spec: SpawnSpec, id: string, ran?: SpawnSpec) => SpawnSpec;
  /** A restored session died fast → respawn once with this transformed spec. */
  restoreRetryTransform?: (spec: SpawnSpec) => SpawnSpec | null;
  /** Window in which a fast death triggers `restoreRetryTransform`. */
  restoreRetryMs?: number;
  /** The conversation a restore of a session that ran with `spec` resumes (`byFolder`: found
   *  only as the newest in its folder); null when it is this agent's and none is found, undefined
   *  when it is not this agent's. */
  conversationOf?: (spec: SpawnSpec, id: string) => Conversation | null | undefined;
}

/** A conversation a restore resumes. */
export interface Conversation {
  session: string;
  byFolder?: true;
}

/** Everything the daemon generated that a provider might wire into a spawn: the
 *  electron-as-node exec path, the per-tile session dir, the shared HCP hook
 *  script paths + socket/token — provider-agnostic — plus each provider's own
 *  prepared paths under `providers[id]`. A provider uses whatever subset it
 *  supports; an unset path disables that hook. */
export interface ProviderSpawnContext {
  execPath: string;
  trackerPath: string;
  tileSessionsDir: string;
  /** The plan-review socket a plugin's script reaches through the SDK. */
  planBridgeSock?: string;
  /** The generic script every `emit` entry runs. */
  eventHookPath?: string;
  /** The native hook (`hive-net hook`) and the door it reaches: with both, `emit` entries run it
   *  instead of the generic script. */
  hookBin?: string;
  hookDoor?: string;
  /** The SDK a plugin's own hook scripts load (`HIVE_SDK`). */
  sdkPath?: string;
  hcpSock?: string;
  /** Where the agent drives its workspace (the workspace API's drive socket). */
  driveSock?: string;
  /** The control-plane token a tile's agent is given: its own, which names the tile. */
  hcpToken?: (tile: string) => string;
  /** Provider-private paths, keyed by provider id — whatever that provider's
   *  `prepare()` returned at daemon start (an extension file, a config-home
   *  overlay, its own hook script). Opaque to everything but the owning
   *  provider: `resume(ctx)` reads only `ctx.providers?.[ownId]`, so a new
   *  provider never edits this shared type. */
  providers?: Record<string, Record<string, string>>;
}

/** What the daemon hands a provider at start so it can write its assets and
 *  seed its config-home overlay (best-effort; a failure only disables that
 *  provider's deterministic signals). */
export interface DaemonPaths {
  userDataDir: string;
  execPath: string;
  trackerPath: string;
  tileSessionsDir: string;
  eventHookPath?: string;
  /** The native hook (`hive-net hook`) and the door it reaches: with both, `emit` entries run it
   *  instead of the generic script. */
  hookBin?: string;
  hookDoor?: string;
  sdkPath?: string;
  planBridgeSock?: string;
  hcpSock: string;
}

export interface AgentNodeParts {
  /** Build this provider's spawn-time transforms from the daemon's context. */
  resume?: (ctx: ProviderSpawnContext) => ProviderResumeTransforms;
  /** Daemon start: write assets / seed homes. Returns this provider's private
   *  paths; the daemon stores them at `ctx.providers[id]` for `resume`. */
  prepare?: (paths: DaemonPaths) => Record<string, string>;
  /** Provider-owned generated sources (an extension, a hook script), by file name. */
  assets?: Record<string, () => string>;
}
