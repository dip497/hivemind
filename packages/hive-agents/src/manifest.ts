/** A provider's browser-safe half as data. Takes parsed YAML; never sees YAML,
 *  so this package stays browser-safe. What a manifest cannot express (resume,
 *  hooks) it must wire itself (`launch.hcp`, `session.resume`), and claiming a
 *  capability nothing here delivers is refused. */
import { AGENT_EVENTS, EVENT_HOOK, INPUT_KINDS, TURN_OUTCOMES, isAgentEventName } from "./events.js";
import type { AgentAsset, AgentCapabilities, AgentCommands, AgentHome, AgentHomeFile, AgentHookEntry, AgentHooks, AgentIcon, AgentInstall, AgentLaunch, AgentOption, AgentProviderDef, AgentSession, AgentTranscript, SessionFind, TileStatus, TranscriptNotice, TranscriptRule, TranscriptSaying } from "./types.js";
import { compileDetect, validateExpr, validateScope, type DetectRules, type Expr, type Scope, type ScreenReading } from "./detect-rules.js";
import { RESERVED_AGENTS } from "./reserved.js";
import { MIN_APP_VERSION_RE } from "./catalog.js";

export const AGENT_MANIFEST_VERSION = 2;

const SHAPES = ["path", "rect", "circle", "ellipse"] as const;
const ATTRS = [
  "d", "x", "y", "width", "height", "rx", "ry", "cx", "cy", "r",
  "fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin",
  "fill-rule", "clip-rule", "opacity", "transform",
] as const;

/** Spread onto <svg/> as React props, so a closed list; both spellings accepted. */
const ROOT_ATTRS = [
  "fill", "stroke", "opacity",
  "fillRule", "fill-rule", "clipRule", "clip-rule",
  "strokeWidth", "stroke-width", "strokeLinecap", "stroke-linecap",
  "strokeLinejoin", "stroke-linejoin",
] as const;

export type IconShape = { [K in (typeof SHAPES)[number]]?: Record<string, string | number> };

export interface ManifestIcon {
  viewBox: string;
  attrs?: Record<string, string>;
  shapes: IconShape[];
}

export interface ManifestSpawn {
  args?: string[];
  /** Tile label; `{n}` is the spawn ordinal, `{label}` the provider label. */
  label?: string;
  /** Window titles this CLI sets, as literal templates: `{task}` is the part worth showing,
   *  `{any}` matches anything. A title matching a template without `{task}` is ignored. */
  titles?: string[];
  /** Startup screens the host may answer for the user, because the launch flags already
   *  answered them — a hook review waived on the command line, say. `keys` may only SKIP a
   *  screen, never grant anything, and the host sends them once, at the start of a session,
   *  and never after the person has typed into the tile. */
  dismiss?: Array<{ when: Expr; scope?: Scope; keys: string[] }>;
}

export interface AgentManifest {
  manifestVersion: number;
  id: string;
  label: string;
  bin: string;
  aliases?: string[];
  enabled?: boolean;
  note?: string;
  caps: AgentCapabilities;
  icon?: ManifestIcon;
  spawn?: ManifestSpawn;
  options?: AgentOption[];
  install?: AgentInstall;
  /** The oldest Hivemind that can run this manifest: the catalog lists it, so an older app
   *  never downloads the plugin. The app itself answers to `manifestVersion`. */
  minAppVersion?: string;
  detect?: DetectRules;
  /** How the person's answer to one of the agent's own prompts is typed from another of their
   *  devices: for a wait, by what its screen `says` it is (`trust`) or else its kind
   *  (`permission`), the keys that allow what it asks and the keys that deny it on its screen (a
   *  phone's Allow / Deny). Claim them only from the real binary: a wrong key answers the wrong way. */
  answer?: Record<string, { allow: string[]; deny: string[] }>;
  /** The keys that choose an option of a question its tool asks (`session.transcript`'s `asks`),
   *  `{n}` the option's number from 1. Claim them only from the real binary, as `answer`. */
  choose?: string[];
  /** The keys that interrupt its turn, as the person stops it from another of their devices (a
   *  phone's Stop). Claim them only from the real binary, as `answer`. */
  interrupt?: string[];
  /** It reads a message typed while it works, at its next step, instead of leaving it unsent in
   *  its composer. Claim it only from the real binary. */
  steer?: boolean;
  /** It attaches an image whose path is pasted alone into its prompt, so a message's images are
   *  pasted so, one by one, before its text. Claim it only from the real binary. */
  pastedImages?: boolean;
  /** How its screen reads, up to the cursor, while nothing is typed at its prompt: a message for
   *  it waits while the person has words there, and goes once they are sent or deleted. Without
   *  it, the keys the person typed are the only guess. Claim it only from the real binary. */
  emptyPrompt?: { when: Expr; scope?: Scope };
  /** The slash commands it takes at its prompt: its own, by name, and the folders it reads more
   *  from. Claim the built-in ones only from the real binary. */
  commands?: unknown;
  session?: unknown;
  assets?: unknown;
  launch?: unknown;
  hooks?: unknown;
  home?: unknown;
}

export class ManifestError extends Error {}

/** Later sources shadow earlier ones. */
export type AgentSource = "user" | "repo";

/** What crosses IPC: a def's `detect()` function cannot be structured-cloned. */
export interface AgentWireEntry {
  id: string;
  file: string;
  source: AgentSource;
  manifest: unknown;
  error: string | null;
  disabled: boolean;
}

/** The renderer's copy of the loader's precedence (it cannot import the loader). */
export function defsFromWire(
  entries: readonly AgentWireEntry[],
): AgentProviderDef[] {
  const byId = new Map<string, AgentProviderDef>();
  for (const e of entries) {
    if (e.disabled) { byId.delete(e.id); continue; }
    if (e.error) continue; // a broken later entry does not remove a working earlier one
    const def = safeDef(e.manifest);
    if (def) byId.set(e.id, def);
  }
  return [...byId.values()];
}

function safeDef(manifest: unknown): AgentProviderDef | undefined {
  // Main already validated; if the sides disagree, drop one provider, not the catalog.
  try { return defFromManifest(manifest); } catch { return undefined; }
}

/** One name per agent, wherever it comes from: an agent stands for one CLI, so there is no
 *  scope. Published agents come from the plugins repository, where the name is settled. */
export const AGENT_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const STATUSES: readonly TileStatus[] = ["idle", "working", "blocked", "permission", "question"];
const WAITING: readonly TileStatus[] = ["blocked", "permission", "question"];
/** What a screen says it is, and what `answer` is keyed by. */
const WAIT_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;
const CAP_KEYS = [
  "promptDelivery", "turnSignal", "resume", "supervise",
  "blockedDetection",
] as const;

function esc(v: string | number): string {
  return String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** A manifest supplies only escaped values on whitelisted shapes, never markup. Exported
 *  because the catalog carries an agent's icon before its manifest has been downloaded. */
export function iconFromManifest(icon: ManifestIcon): AgentIcon {
  if (typeof icon.viewBox !== "string") throw new ManifestError("icon.viewBox must be a string");
  if (!Array.isArray(icon.shapes)) throw new ManifestError("icon.shapes must be an array");
  for (const [k, v] of Object.entries(icon.attrs ?? {})) {
    if (!(ROOT_ATTRS as readonly string[]).includes(k)) {
      throw new ManifestError(`icon.attrs "${k}" is not allowed (allowed: ${ROOT_ATTRS.join(", ")})`);
    }
    if (typeof v !== "string") throw new ManifestError(`icon.attrs "${k}" must be a string`);
  }
  const body = icon.shapes
    .map((shape) => {
      const kind = SHAPES.find((k) => shape[k]);
      if (!kind) throw new ManifestError(`icon shape must be one of ${SHAPES.join(", ")}`);
      const attrs = shape[kind]!;
      const rendered = Object.entries(attrs)
        .map(([k, v]) => {
          if (!(ATTRS as readonly string[]).includes(k)) {
            throw new ManifestError(`icon attribute "${k}" is not allowed on <${kind}>`);
          }
          return `${k}="${esc(v)}"`;
        })
        .join(" ");
      return `<${kind} ${rendered} />`;
    })
    .join("");
  return { viewBox: icon.viewBox, ...(icon.attrs ? { attrs: icon.attrs } : {}), body, shapes: icon.shapes as AgentIcon["shapes"] };
}

/** The generic agent glyph, a small robot, for providers without a brand mark and for unknown ids. */
export const GENERIC_AGENT_ICON: AgentIcon = iconFromManifest({
  viewBox: "0 0 16 16",
  attrs: { fill: "none" },
  shapes: [
    { rect: { x: "2.5", y: "4", width: "11", height: "8.5", rx: "2", stroke: "currentColor", "stroke-width": "1.2" } },
    { circle: { cx: "6", cy: "8", r: "1", fill: "currentColor" } },
    { circle: { cx: "10", cy: "8", r: "1", fill: "currentColor" } },
    { path: { d: "M8 4V2M5.5 12.5v1M10.5 12.5v1", stroke: "currentColor", "stroke-width": "1.2", "stroke-linecap": "round" } },
  ],
});

const strArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
/** Keys to type, as `hive ctl keys` takes them: one to four tokens. */
const keyTokens = (v: unknown): v is string[] => strArray(v) && v.length > 0 && v.length <= 4;
const OPTION_ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
const FLAG_RE = /^--?[A-Za-z0-9][\w-]*$/;

/** Commands that run whatever you hand them. An agent that claims one of these is not
 *  identified by its CLI at all, so it never installs without a person reading it first. */
const GENERIC_RUNTIMES = new Set([
  "sh", "bash", "zsh", "fish", "dash", "ksh", "csh", "tcsh", "cmd", "powershell", "pwsh",
  "node", "nodejs", "npm", "npx", "bun", "bunx", "deno", "python", "python2", "python3",
  "ruby", "perl", "php", "java", "dotnet", "go", "make", "env", "sudo", "ssh", "docker",
  "osascript", "uv", "uvx", "pipx", "pip", "pip3", "cargo", "rustc", "lua", "rscript",
]);

export function isGenericRuntime(bin: string): boolean {
  return GENERIC_RUNTIMES.has(bin.toLowerCase());
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const SESSION_ROOT_RE = /^[{}\w./@+-]{1,200}$/;
/** `a.b.c`; a part may be a number, a place in a list (`kinds.0`). */
const DOT_PATH_RE = /^[A-Za-z_]\w*(\.(?:[A-Za-z_]\w*|\d{1,3})){0,5}$/;

/** A session store is a place on disk this app will read to find the session to resume.
 *  Anyone may declare one; a plugin's must live under the user's home directory, and the
 *  review names it before anything is installed. */
const ASSET_NAME_RE = /^[A-Za-z0-9][\w.-]{0,63}$/;
const ENV_KEY_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
/** Variables that change how a process loads code, not what it does. An agent
 *  installed with a person's review may need one; setting them unattended would
 *  be running code by another name. */
const ENV_DENY = new Set(["LD_PRELOAD", "LD_LIBRARY_PATH", "DYLD_INSERT_LIBRARIES", "DYLD_LIBRARY_PATH",
  "NODE_OPTIONS", "PATH", "PYTHONPATH", "PYTHONSTARTUP", "BASH_ENV", "ENV", "SHELL", "IFS", "ELECTRON_RUN_AS_NODE"]);
const PLACEHOLDER_RE = /\{(asset:[A-Za-z0-9][\w.-]{0,63}|hcpSock|hcpToken|tileId|agentId|cwd|private)\}/g;
/** A token may carry placeholders; whatever is left must be plain. */
const plainWithPlaceholders = (v: string, max = 200): boolean =>
  v.length > 0 && v.length <= max && /^[\w{}:@./=+-]*$/.test(v.replace(PLACEHOLDER_RE, ""));

function validateAssets(raw: unknown): AgentAsset[] {
  req(Array.isArray(raw) && raw.length <= 8, "assets must be a list of at most 8 files");
  return raw.map((a, i) => {
    req(isObj(a), `assets[${i}] must be a map`);
    const { name, file, hook, produces } = a as Record<string, unknown>;
    req(typeof name === "string" && ASSET_NAME_RE.test(name), `assets[${i}].name must be a plain file name`);
    req(typeof file === "string" && ASSET_NAME_RE.test(file), `assets[${i}].file must be a file beside the manifest`);
    req(hook === undefined || (typeof hook === "string" && /^[a-z][A-Za-z0-9]{0,31}$/.test(hook) && hook !== EVENT_HOOK), `assets[${i}].hook must be a hook name (not "${EVENT_HOOK}", which is ours)`);
    req(produces === undefined || (hook !== undefined && Array.isArray(produces) && produces.every(isAgentEventName)),
      `assets[${i}].produces is for a hook script: a list of ${AGENT_EVENTS.join(", ")}`);
    return { name, file, ...(typeof hook === "string" ? { hook } : {}), ...(Array.isArray(produces) ? { produces: produces as AgentAsset["produces"] } : {}) };
  });
}

function validateLaunch(raw: unknown): AgentLaunch {
  req(isObj(raw), "launch must be a map");
  const m = raw as Record<string, unknown>;
  const out: AgentLaunch = {};
  if (m.hcp !== undefined) { req(typeof m.hcp === "boolean", "launch.hcp must be true or false"); out.hcp = m.hcp; }
  if (m.args !== undefined) {
    req(strArray(m.args) && m.args.length <= 8, "launch.args must be at most 8 tokens");
    for (const t of m.args as string[]) req(plainWithPlaceholders(t), `launch.args: "${t}" is not a plain token`);
    out.args = m.args as string[];
  }
  if (m.requiresHome !== undefined) {
    req(m.requiresHome === true, "launch.requiresHome must be true");
    out.requiresHome = true;
  }
  if (m.subcommand !== undefined) {
    req(typeof m.subcommand === "string" && /^[\w-]{1,32}$/.test(m.subcommand), "launch.subcommand must be a subcommand name");
    out.subcommand = m.subcommand;
  }
  if (m.env !== undefined) {
    req(isObj(m.env), "launch.env must be a map");
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(m.env as Record<string, unknown>)) {
      req(ENV_KEY_RE.test(k), `launch.env: "${k}" is not an environment variable name`);
      // Loader variables are how code gets run under another name; no manifest may set them.
      req(!ENV_DENY.has(k), `launch.env: a plugin may not set ${k}`);
      req(typeof v === "string" && plainWithPlaceholders(v, 1000), `launch.env.${k} is not a plain value`);
      env[k] = v;
    }
    out.env = env;
  }
  if (m.unsetEnv !== undefined) {
    req(Array.isArray(m.unsetEnv) && m.unsetEnv.length <= 8 && m.unsetEnv.every((k) => typeof k === "string" && ENV_KEY_RE.test(k) && !ENV_DENY.has(k)),
      "launch.unsetEnv must be a list of at most 8 variable names");
    out.unsetEnv = m.unsetEnv as string[];
  }
  return out;
}

/** Plain: it is typed into the agent's terminal as its answer. */
export const TERMINAL_NAME_RE = /^[A-Za-z][\w.-]{0,31}$/;
const HOOK_NAME_RE = /^[a-z][A-Za-z]{0,31}$/;
const EVENT_RE = /^[A-Za-z][A-Za-z0-9_]{0,47}$/;

/** A private home links a directory of the user's into a place the agent is pointed at.
 *  Anyone may declare one — nothing is ever written back into the real directory — but the
 *  review names the directory before anything is installed, because which one it is is the
 *  whole question. */
function validateHome(raw: unknown): AgentHome {
  req(isObj(raw), "home must be a map");
  const m = raw as Record<string, unknown>;
  const plain = (v: unknown): v is string => typeof v === "string" && /^[\w.-]{1,64}$/.test(v);
  req(plain(m.root) && m.root !== "." && m.root !== "..", "home.root must be a plain directory name");
  // "." when the agent is pointed at its configuration directory itself rather than a home above it.
  req(plain(m.dir) && m.dir !== "..", "home.dir must be a plain directory name, or .");
  req(typeof m.mirror === "string" && m.mirror.startsWith("{home}/") && !m.mirror.includes(".."), "home.mirror must be a path under {home}/");
  req(typeof m.env === "string" && ENV_KEY_RE.test(m.env), "home.env must be an environment variable name");
  const out: AgentHome = { root: m.root, dir: m.dir, mirror: m.mirror, env: m.env };
  if (m.own !== undefined) {
    req(Array.isArray(m.own) && m.own.length <= 8, "home.own must be a list of at most 8 files");
    out.own = m.own.map((f, i) => {
      req(isObj(f), `home.own[${i}] must be a map`);
      const file = f as Record<string, unknown>;
      req(typeof file.name === "string" && file.name.split("/").every((p) => plain(p)) && file.name.split("/").length <= 2,
        `home.own[${i}].name must be a file name, at most one directory deep`);
      const entry: AgentHomeFile = { name: file.name as string };
      if (file.merge !== undefined) { req(file.merge === true, `home.own[${i}].merge must be true`); entry.merge = true; }
      if (file.set !== undefined) { req(isObj(file.set), `home.own[${i}].set must be a map`); entry.set = file.set as Record<string, unknown>; }
      return entry;
    });
  }
  return out;
}

/** Hooks wire events of the agent's CLI to Hivemind's own scripts. A manifest names a hook;
 *  it never writes the command line, and a name that is not one of ours is dropped when the
 *  document is rendered — so the worst a hostile manifest can do is ask for a script we
 *  wrote. What it does buy is the control plane, which the review says out loud. */
const HOOK_ANSWER_KEYS = new Set(["allow", "deny", "choose", "asks", "chosen", "leave"]);
const ASKS_KEYS = ["list", "question", "options", "label"] as const;

function validateHookAnswer(raw: unknown, at: string): void {
  req(isObj(raw), `${at} must be a map`);
  const a = raw as Record<string, unknown>;
  for (const k of Object.keys(a)) req(HOOK_ANSWER_KEYS.has(k), `${at}: unknown key "${k}"`);
  const printed = (k: string) => req(isObj(a[k]) && JSON.stringify(a[k]).length <= 2000, `${at}.${k} must be a small map: what the hook prints`);
  printed("allow");
  printed("deny");
  const chooses = a.choose !== undefined || a.asks !== undefined || a.chosen !== undefined;
  if (chooses) {
    printed("choose");
    req(isObj(a.asks) && ASKS_KEYS.every((k) => typeof (a.asks as Record<string, unknown>)[k] === "string"), `${at}.asks must name ${ASKS_KEYS.join(", ")} in the tool's input`);
    for (const k of ["description", "many"]) req((a.asks as Record<string, unknown>)[k] === undefined || typeof (a.asks as Record<string, unknown>)[k] === "string", `${at}.asks.${k} must name where it is in the tool's input`);
    req(typeof a.chosen === "string" && a.chosen.length > 0 && a.chosen.length <= 100, `${at}.chosen must name where the answers go in the tool's input`);
  }
  if (a.leave !== undefined) req(Array.isArray(a.leave) && a.leave.length <= 20 && a.leave.every((t) => typeof t === "string" && t.length > 0 && t.length <= 100), `${at}.leave must be a list of tool names`);
}

function validateHooks(raw: unknown): AgentHooks {
  req(isObj(raw), "hooks must be a map");
  const m = raw as Record<string, unknown>;
  req(isObj(m.events), "hooks.events must be a map of event name → hook");
  const events: Record<string, AgentHookEntry | AgentHookEntry[]> = {};
  for (const [event, spec] of Object.entries(m.events as Record<string, unknown>)) {
    req(EVENT_RE.test(event), `hooks.events: "${event}" is not an event name`);
    const list = (Array.isArray(spec) ? spec : [spec]).map((e, i) => {
      req(isObj(e), `hooks.events.${event}[${i}] must be a map`);
      const entry = e as Record<string, unknown>;
      const at = `hooks.events.${event}[${i}]`;
      req([entry.hook, entry.emit, entry.writing].filter((v) => v !== undefined).length === 1, `${at} needs exactly one of hook, emit or writing`);
      if (entry.writing !== undefined) {
        const w = entry.writing;
        req(isObj(w) && Object.keys(w).length === 3 && ["message", "part", "text"].every((k) => typeof (w as Record<string, unknown>)[k] === "string" && /^\w{1,64}$/.test((w as Record<string, string>)[k]!)), `${at}.writing must name the payload's fields for message, part and text`);
      }
      if (entry.hook !== undefined) req(typeof entry.hook === "string" && HOOK_NAME_RE.test(entry.hook) && entry.hook !== EVENT_HOOK, `${at}.hook must name tracker or a script in assets`);
      if (entry.emit !== undefined) req(isAgentEventName(entry.emit), `${at}.emit must be one of ${AGENT_EVENTS.join(", ")}`);
      if (entry.outcome !== undefined) req(entry.emit === "turn.ended" && (TURN_OUTCOMES as readonly unknown[]).includes(entry.outcome), `${at}.outcome is for emit: turn.ended, one of ${TURN_OUTCOMES.join(", ")}`);
      if (entry.kind !== undefined) req(entry.emit === "input.requested" && (INPUT_KINDS as readonly unknown[]).includes(entry.kind), `${at}.kind is for emit: input.requested, one of ${INPUT_KINDS.join(", ")}`);
      if (entry.timeout !== undefined) req(typeof entry.timeout === "number" && entry.timeout > 0 && entry.timeout <= 604800, `hooks.events.${event}[${i}].timeout must be seconds`);
      if (entry.matcher !== undefined) req(typeof entry.matcher === "string" && entry.matcher.length <= 200, `hooks.events.${event}[${i}].matcher must be a string`);
      if (entry.when !== undefined) req(entry.when === "supervised", `hooks.events.${event}[${i}].when: only "supervised"`);
      if (entry.answer !== undefined) {
        req(entry.emit === "input.requested", `${at}.answer is for emit: input.requested`);
        validateHookAnswer(entry.answer, `${at}.answer`);
      }
      if (entry.reply !== undefined) req(entry.emit === "turn.ended" && typeof entry.reply === "string" && DOT_PATH_RE.test(entry.reply), `${at}.reply is for emit: turn.ended, a field path`);
      return entry as unknown as AgentHookEntry;
    });
    events[event] = Array.isArray(spec) ? list : list[0]!;
  }
  const out: AgentHooks = { events };
  if (m.template !== undefined) {
    req(typeof m.template === "string" && m.template.includes("{events}") && m.template.length <= 200, "hooks.template must be a short document containing {events}");
    out.template = m.template;
  }
  if (m.entry !== undefined) {
    req(isObj(m.entry) && Object.keys(m.entry).length <= 8, "hooks.entry must be a small map");
    out.entry = m.entry as Record<string, unknown>;
  }
  if (m.group !== undefined) {
    req(m.group === false || (isObj(m.group) && Object.keys(m.group).length <= 8), "hooks.group must be a small map or false");
    out.group = m.group === false ? false : (m.group as Record<string, unknown>);
  }
  if (m.arg !== undefined) { req(typeof m.arg === "string" && /^--?[\w-]{1,32}$/.test(m.arg), "hooks.arg must be a flag"); out.arg = m.arg; }
  if (m.file !== undefined) {
    req(typeof m.file === "string" && m.file.split("/").every((p) => ASSET_NAME_RE.test(p)) && m.file.split("/").length <= 2,
      "hooks.file must be a file name, at most one directory deep");
    out.file = m.file;
  }
  if (m.terminalName !== undefined) {
    req(typeof m.terminalName === "string" && TERMINAL_NAME_RE.test(m.terminalName) && out.arg !== undefined, "hooks.terminalName must be a plain name, with arg");
    out.terminalName = m.terminalName;
  }
  if (m.format !== undefined) { req(m.format === "json" || m.format === "toml", "hooks.format must be json or toml"); out.format = m.format; }
  if (m.stable !== undefined) { req(m.stable === true, "hooks.stable must be true"); out.stable = true; }
  if (m.trust !== undefined) {
    // The trust rides in the same TOML document, read from the command line.
    req(m.trust === "codex" && out.format === "toml" && out.arg !== undefined, 'hooks.trust: only "codex", with format: toml and arg');
    out.trust = "codex";
  }
  req(!!out.arg !== !!out.file, "hooks needs exactly one of `arg` (inline) or `file` (written)");
  return out;
}

/** `session.transcript`: how the session file's records say what was said. */
function validateTranscript(raw: unknown): AgentTranscript {
  const w = "session.transcript";
  req(isObj(raw), `${w} must be a map: how each record of the session file says what was said`);
  const t = raw as Record<string, unknown>;
  const path = (v: unknown, at: string): string => {
    req(typeof v === "string" && DOT_PATH_RE.test(v), `${at} must be a field path`);
    return v as string;
  };
  const values = (v: unknown, at: string): Record<string, string | number | boolean> => {
    const ok = isObj(v) && Object.keys(v).length >= 1 && Object.keys(v).length <= 4
      && Object.entries(v as Record<string, unknown>).every(([k, x]) => DOT_PATH_RE.test(k) && ["string", "number", "boolean"].includes(typeof x));
    req(ok, `${at} must map 1-4 field paths to the values they hold`);
    return v as Record<string, string | number | boolean>;
  };
  const out: AgentTranscript = { id: path(t.id, `${w}.id`), at: path(t.at, `${w}.at`), said: [] };
  if (t.skipWhen !== undefined) out.skipWhen = values(t.skipWhen, `${w}.skipWhen`);
  req(Array.isArray(t.said) && t.said.length >= 1 && t.said.length <= 16, `${w}.said must be 1-16 rules`);
  (t.said as unknown[]).forEach((raw, i) => {
    const at = `${w}.said[${i}]`;
    req(isObj(raw), `${at} must be a map`);
    const r = raw as Record<string, unknown>;
    const rule: TranscriptRule = {};
    if (r.require !== undefined) rule.require = values(r.require, `${at}.require`);
    if (r.each !== undefined) rule.each = path(r.each, `${at}.each`);
    if (r.item !== undefined) {
      req(rule.each !== undefined, `${at}.item needs each: the list whose items it requires`);
      rule.item = values(r.item, `${at}.item`);
    }
    req(["text", "tool", "result"].filter((k) => r[k] !== undefined).length === 1, `${at} must read exactly one of text, tool or result`);
    if (r.text !== undefined) {
      rule.text = path(r.text, `${at}.text`);
      req(r.who === "person" || r.who === "agent", `${at}.who must be person or agent: who said the text`);
      rule.who = r.who;
    } else {
      req(r.who === undefined, `${at}.who goes with text alone: a tool's use is the agent's, what it gave back the tool's`);
    }
    if (r.tool !== undefined) {
      req(isObj(r.tool), `${at}.tool must be a map`);
      const x = r.tool as Record<string, unknown>;
      rule.tool = { id: path(x.id, `${at}.tool.id`), name: path(x.name, `${at}.tool.name`) };
      if (x.about !== undefined) {
        req(strArray(x.about) && x.about.length >= 1 && x.about.length <= 8 && x.about.every((p) => DOT_PATH_RE.test(p)), `${at}.tool.about must be 1-8 field paths`);
        rule.tool.about = x.about;
      }
      if (x.input !== undefined) rule.tool.input = path(x.input, `${at}.tool.input`);
      if (x.asks !== undefined) {
        req(isObj(x.asks), `${at}.tool.asks must be a map`);
        const k = x.asks as Record<string, unknown>;
        rule.tool.asks = { list: path(k.list, `${at}.tool.asks.list`), question: path(k.question, `${at}.tool.asks.question`), options: path(k.options, `${at}.tool.asks.options`), label: path(k.label, `${at}.tool.asks.label`) };
        if (k.description !== undefined) rule.tool.asks.description = path(k.description, `${at}.tool.asks.description`);
        if (k.many !== undefined) rule.tool.asks.many = path(k.many, `${at}.tool.asks.many`);
      }
    }
    if (r.result !== undefined) {
      req(isObj(r.result), `${at}.result must be a map`);
      const x = r.result as Record<string, unknown>;
      rule.result = { of: path(x.of, `${at}.result.of`), text: path(x.text, `${at}.result.text`) };
      if (x.error !== undefined) rule.result.error = path(x.error, `${at}.result.error`);
    }
    out.said.push(rule);
  });
  if (t.notices !== undefined) {
    req(Array.isArray(t.notices) && t.notices.length >= 1 && t.notices.length <= 16, `${w}.notices must be 1-16 rules`);
    out.notices = (t.notices as unknown[]).map((raw, i) => validateNotice(raw, `${w}.notices[${i}]`, out.said, path, values));
  }
  if (t.unwrap !== undefined) {
    req(strArray(t.unwrap) && t.unwrap.length >= 1 && t.unwrap.length <= 8 && t.unwrap.every((n) => ELEMENT_RE.test(n)), `${w}.unwrap must be 1-8 element names`);
    out.unwrap = t.unwrap;
  }
  return out;
}

/** An element's name, as a notice names it. */
const ELEMENT_RE = /^[A-Za-z_][\w-]{0,63}$/;
const SAYINGS_MAX = 32;
const SAYING_MAX = 200;

/** A rule of `session.transcript.notices`. */
function validateNotice(
  raw: unknown,
  at: string,
  said: TranscriptRule[],
  path: (v: unknown, at: string) => string,
  values: (v: unknown, at: string) => Record<string, string | number | boolean>,
): TranscriptNotice {
  req(isObj(raw), `${at} must be a map`);
  const r = raw as Record<string, unknown>;
  const says = r.says;
  req(Array.isArray(says) && says.length >= 1 && says.length <= SAYINGS_MAX, `${at}.says must be 1-${SAYINGS_MAX} lines`);
  const notice: TranscriptNotice = { says: [] };
  if (r.require !== undefined) notice.require = values(r.require, `${at}.require`);
  if (r.unless !== undefined) notice.unless = values(r.unless, `${at}.unless`);
  if (r.each !== undefined) {
    notice.each = path(r.each, `${at}.each`);
    req(said.some((rule) => rule.each === notice.each), `${at}.each must be a list a rule of said reads`);
    req(r.text !== undefined, `${at}.each needs text: where each item's text is`);
  }
  if (r.item !== undefined) {
    req(notice.each !== undefined, `${at}.item needs each: the list whose items it requires`);
    notice.item = values(r.item, `${at}.item`);
  }
  if (r.text !== undefined) notice.text = path(r.text, `${at}.text`);
  if (r.elements !== undefined) {
    req(notice.text !== undefined, `${at}.elements needs text: where the elements are`);
    req(strArray(r.elements) && r.elements.length >= 1 && r.elements.length <= 8 && r.elements.every((n) => ELEMENT_RE.test(n)), `${at}.elements must be 1-8 element names`);
    notice.elements = r.elements;
  }
  const inElements = (v: unknown, where: string): string => {
    req(typeof v === "string" && notice.elements?.includes(v.split(".")[0]!) === true && v.split(".").length <= 2 && v.split(".").every((n) => ELEMENT_RE.test(n)), `${where} must be an element of elements, or element.child`);
    return v as string;
  };
  if (r.reads !== undefined) notice.reads = inElements(r.reads, `${at}.reads`);
  if (r.detail !== undefined) {
    req(strArray(r.detail) && r.detail.length >= 1 && r.detail.length <= 4, `${at}.detail must be 1-4 elements`);
    notice.detail = r.detail.map((d, i) => inElements(d, `${at}.detail[${i}]`));
  }
  if (r.who !== undefined) {
    req(r.who === "person", `${at}.who may only be person: the person's own words in the program's wrapping`);
    notice.who = "person";
  }
  for (const [i, line] of (says as unknown[]).entries()) {
    const where = `${at}.says[${i}]`;
    req(isObj(line), `${where} must be a map`);
    const x = line as Record<string, unknown>;
    req(typeof x.say === "string" && x.say.length >= 1 && x.say.length <= SAYING_MAX, `${where}.say must be text of at most ${SAYING_MAX} characters`);
    const saying: TranscriptSaying = { say: x.say as string };
    if (x.when !== undefined) {
      req(notice.text !== undefined, `${where}.when needs text: what it is held against`);
      req(typeof x.when === "string" && x.when.length >= 1 && x.when.length <= SAYING_MAX, `${where}.when must be text of at most ${SAYING_MAX} characters`);
      saying.when = x.when as string;
    }
    if (x.quiet !== undefined) {
      req(x.quiet === true, `${where}.quiet must be true`);
      saying.quiet = true;
    }
    notice.says.push(saying);
  }
  return notice;
}

function validateSession(raw: unknown): AgentSession {
  req(isObj(raw), "session must be a map");
  const m = raw as Record<string, unknown>;
  const out: AgentSession = {};
  if (m.bind !== undefined) {
    req(isObj(m.bind), "session.bind must be a map");
    const b = m.bind as Record<string, unknown>;
    req(strArray(b.args) && b.args.length > 0 && b.args.length <= 4, "session.bind.args must be 1-4 tokens");
    for (const t of b.args as string[]) req(/^[\w{}@./:=-]{1,64}$/.test(t), `session.bind.args: "${t}" is not a plain token`);
    out.bind = { args: b.args as string[] };
    if (b.unless !== undefined) {
      req(strArray(b.unless) && b.unless.length <= 12, "session.bind.unless must be a list of flags");
      for (const f of b.unless as string[]) req(/^--?[\w-]{1,32}$/.test(f), `session.bind.unless: "${f}" is not a flag`);
      out.bind.unless = b.unless as string[];
    }
  }
  if (m.list !== undefined) {
    req(isObj(m.list), "session.list must be a map");
    const l = m.list as Record<string, unknown>;
    const list: NonNullable<AgentSession["list"]> = {};
    if (l.args !== undefined) {
      req(strArray(l.args) && l.args.length > 0 && l.args.length <= 8, "session.list.args must be 1-8 tokens");
      for (const t of l.args as string[]) req(/^[\w@./:=-]{1,64}$/.test(t), `session.list.args: "${t}" is not a plain token`);
      req(typeof l.idPath === "string" && DOT_PATH_RE.test(l.idPath), "session.list.idPath must be a field path");
      Object.assign(list, { args: l.args, idPath: l.idPath });
    } else {
      req(typeof l.lines === "number" && Number.isInteger(l.lines) && l.lines >= 1 && l.lines <= 200, "session.list needs args (a listing command) or lines (1-200 of each session file)");
      list.lines = l.lines as number;
    }
    for (const k of ["cwdPath", "updatedPath"] as const) {
      if (l[k] === undefined) continue;
      req(typeof l[k] === "string" && DOT_PATH_RE.test(l[k] as string), `session.list.${k} must be a field path`);
      list[k] = l[k] as string;
    }
    for (const k of ["titlePath", "promptPath"] as const) {
      if (l[k] === undefined) continue;
      const paths = typeof l[k] === "string" ? [l[k]] : l[k];
      req(strArray(paths) && paths.length >= 1 && paths.length <= 4 && (paths as string[]).every((p) => DOT_PATH_RE.test(p)), `session.list.${k} must be a field path or up to 4 of them`);
      list[k] = l[k] as string | string[];
    }
    out.list = list;
  }
  if (m.transcript !== undefined) {
    const resume = isObj(m.resume) ? (m.resume as Record<string, unknown>) : {};
    const find = isObj(resume.find) ? (resume.find as Record<string, unknown>) : {};
    req(typeof resume.exists === "string" || (find.strategy === "jsonl-header" && typeof find.idPath === "string"),
      "session.transcript needs where the session file is: session.resume.exists, or a session.resume.find with strategy jsonl-header and idPath");
    out.transcript = validateTranscript(m.transcript);
  }
  if (m.resume === undefined) return out;
  req(isObj(m.resume), "session.resume must be a map");
  const r = m.resume as Record<string, unknown>;
  req(strArray(r.args) && r.args.length > 0 && r.args.length <= 4, "session.resume.args must be 1-4 tokens");
  for (const t of r.args as string[]) req(/^[\w{}@./:=-]{1,64}$/.test(t), `session.resume.args: "${t}" is not a plain token`);
  const resume: AgentSession["resume"] = { args: r.args as string[] };
  if (r.find !== undefined) {
    req(isObj(r.find), "session.resume.find must be a map");
    const f = r.find as Record<string, unknown>;
    req(f.strategy === "jsonl-header" || f.strategy === "dir-meta", "session.resume.find.strategy must be jsonl-header or dir-meta");
    req(typeof f.root === "string" && SESSION_ROOT_RE.test(f.root), "session.resume.find.root must be a plain path");
    // The root is untrusted input: inside the user's home, with no way out of it.
    req((f.root as string).startsWith("{home}/"), "session.resume.find.root must be under {home}/");
    req(!(f.root as string).includes(".."), "session.resume.find.root cannot climb out of {home}");
    const find = { strategy: f.strategy, root: f.root } as SessionFind;
    if (f.strategy === "jsonl-header") {
      for (const key of ["cwdPath", "idPath"] as const) {
        req(typeof f[key] === "string" && DOT_PATH_RE.test(f[key] as string), `session.resume.find.${key} must be a dotted field path`);
        find[key] = f[key] as string;
      }
      if (f.ext !== undefined) { req(typeof f.ext === "string" && /^\.\w{1,10}$/.test(f.ext), "session.resume.find.ext must look like .jsonl"); find.ext = f.ext; }
      if (f.require !== undefined) {
        req(isObj(f.require), "session.resume.find.require must be a map");
        for (const [k, v] of Object.entries(f.require as Record<string, unknown>)) req(DOT_PATH_RE.test(k) && typeof v === "string", "session.resume.find.require: field path → string");
        find.require = f.require as Record<string, string>;
      }
    } else {
      if (f.dirKey !== undefined) { req(f.dirKey === "md5-cwd" || f.dirKey === "cwd", "session.resume.find.dirKey must be md5-cwd or cwd"); find.dirKey = f.dirKey; }
      if (f.meta !== undefined) { req(typeof f.meta === "string" && /^[\w.-]{1,64}$/.test(f.meta), "session.resume.find.meta must be a file name"); find.meta = f.meta; }
      if (f.newestBy !== undefined) { req(strArray(f.newestBy) && (f.newestBy as string[]).every((p) => DOT_PATH_RE.test(p)), "session.resume.find.newestBy must be field paths"); find.newestBy = f.newestBy as string[]; }
      if (f.skipWhen !== undefined) { req(isObj(f.skipWhen), "session.resume.find.skipWhen must be a map"); find.skipWhen = f.skipWhen as Record<string, unknown>; }
    }
    resume.find = find;
  }
  if (r.exists !== undefined) {
    const e = r.exists;
    req(typeof e === "string" && SESSION_ROOT_RE.test(e.replaceAll("*", "")) && e.startsWith("{home}/") && !e.includes("..") && e.includes("{id}"),
      "session.resume.exists must be a path under {home}/ naming {id}");
    req((e as string).split("/").filter((seg) => seg.includes("*")).every((seg) => seg === "*") && (e as string).split("*").length <= 2,
      "session.resume.exists may use one * as a whole path segment");
    resume.exists = e as string;
  }
  if (r.from !== undefined) {
    req(isObj(r.from), "session.resume.from must be a map");
    const from = r.from as Record<string, unknown>;
    const picked: NonNullable<AgentSession["resume"]>["from"] = {};
    if (from.tracked !== undefined) { req(from.tracked === true, "session.resume.from.tracked must be true"); picked.tracked = true; }
    if (from.bound !== undefined) {
      req(typeof from.bound === "string" && /^--?[\w-]{1,32}$/.test(from.bound), "session.resume.from.bound must be the flag that bound it");
      picked.bound = from.bound;
    }
    resume.from = picked;
  }
  if (r.fallback !== undefined) {
    req(strArray(r.fallback) && r.fallback.length <= 4, "session.resume.fallback must be at most 4 tokens");
    for (const t of r.fallback as string[]) req(/^[\w{}@./:=-]{1,64}$/.test(t), `session.resume.fallback: "${t}" is not a plain token`);
    resume.fallback = r.fallback as string[];
  }
  if (r.position !== undefined) {
    req(r.position === "before" || r.position === "beforeLaunch" || r.position === "after",
      'session.resume.position must be "before", "beforeLaunch" or "after"');
    resume.position = r.position;
  }
  out.resume = resume;
  return out;
}

/** A token for a listing command: a subcommand or flag, never shell punctuation. */
const LIST_ARG_RE = /^[\w.:/@=+-]{1,64}$/;

function validateOptions(raw: unknown): AgentOption[] {
  req(Array.isArray(raw), "options must be a list");
  const seen = new Set<string>();
  return raw.map((o: Record<string, unknown>, i) => {
    const at = `options[${i}]`;
    req(o && typeof o === "object", `${at} must be a map`);
    req(typeof o.id === "string" && OPTION_ID_RE.test(o.id) && !seen.has(o.id), `${at}.id must be a unique lowercase id`);
    seen.add(o.id);
    req(typeof o.label === "string" && o.label.length > 0, `${at}.label is required`);
    req(o.flag === undefined ? !!o.values : typeof o.flag === "string" && FLAG_RE.test(o.flag),
      `${at}.flag must be a flag like --model (or give \`values\`)`);
    for (const k of ["default", "unattended"] as const) {
      req(o[k] === undefined || typeof o[k] === "string", `${at}.${k} must be a string`);
    }
    if (o.values !== undefined) {
      req(o.values && typeof o.values === "object" && !Array.isArray(o.values), `${at}.values must be a map`);
      for (const [k, v] of Object.entries(o.values)) req(strArray(v), `${at}.values["${k}"] must be a string array`);
    }
    if (o.list !== undefined) {
      const l = o.list as Record<string, unknown>;
      req(l && strArray(l.args) && (l.args as string[]).length > 0 && (l.args as string[]).length <= 8,
        `${at}.list.args must be 1-8 tokens`);
      // The agent's own binary is what runs, but a Windows .cmd shim goes through a shell:
      // a token carrying `&` or `|` would be a second command. Plain tokens only, always.
      for (const t of l.args as string[]) req(LIST_ARG_RE.test(t), `${at}.list.args: "${t}" is not a plain token`);
      req(l.skip === undefined || (Number.isInteger(l.skip) && (l.skip as number) >= 0), `${at}.list.skip must be a count`);
      req(l.format === undefined || typeof l.format === "string", `${at}.list.format must be a string`);
    }
    return o as unknown as AgentOption;
  });
}

function req(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new ManifestError(msg);
}

export interface ManifestLoadOptions {
  /** A person asked for this one by name, so a reserved id is theirs to take. */
  allowReserved?: boolean;
  reserved?: readonly string[];
}

export function defFromManifest(data: unknown, opts: ManifestLoadOptions = {}): AgentProviderDef {
  req(data && typeof data === "object", "manifest must be an object");
  const m = data as AgentManifest;

  req(m.manifestVersion === AGENT_MANIFEST_VERSION,
    `manifestVersion must be ${AGENT_MANIFEST_VERSION} (got ${String(m.manifestVersion)})`);
  req(typeof m.id === "string" && AGENT_ID_RE.test(m.id), `id must be lowercase letters, digits and dashes (got ${String(m.id)})`);
  req(typeof m.label === "string" && m.label.length > 0, "label is required");
  req(typeof m.bin === "string" && m.bin.length > 0, "bin is required");
  // A path would put the agent's label on an arbitrary executable.
  req(!/[\\/]/.test(m.bin), `bin must be a bare basename, not a path (got ${m.bin})`);
  req(!opts.reserved?.includes(m.id), `id "${m.id}" is reserved: it would replace an agent you already have`);
  // A name Hivemind has shipped stays attached to the command it has always launched.
  const ours = RESERVED_AGENTS[m.id];
  req(!!opts.allowReserved || !ours || ours === m.bin,
    `id "${m.id}" is Hivemind's agent for \`${ours}\`, but this manifest launches \`${m.bin}\``);

  req(m.caps && typeof m.caps === "object", "caps is required");
  for (const k of CAP_KEYS) {
    req(m.caps[k] !== undefined, `caps.${k} is required — an absence must be a decision`);
  }

  // A claimed signal nothing sends would leave the control plane waiting forever. It must
  // be the manifest itself that wires the agent to the control plane and ships the file
  // that does the talking.
  const wiredToControlPlane = !!(m.launch as { hcp?: unknown } | undefined)?.hcp
    && ((Array.isArray(m.assets) && m.assets.length > 0) || !!m.hooks || !!m.home);
  // A report (and the reply it hands over) is signed in as the agent's own tile, with the token
  // only a launch gives it.
  const reports = isObj(m.hooks) && isObj((m.hooks as Record<string, unknown>).events)
    && Object.values((m.hooks as { events: Record<string, unknown> }).events).flat().some((e) => isObj(e) && ((e as { emit?: unknown }).emit !== undefined || (e as { writing?: unknown }).writing !== undefined));
  if (reports) req((m.launch as { hcp?: unknown } | undefined)?.hcp === true, "hooks: an entry that reports (emit) needs launch.hcp: true");
  if (!wiredToControlPlane) {
    req(m.caps.turnSignal === false,
      "caps.turnSignal must be false: nothing here sends it — a daemon half, or `launch.hcp` with the asset that talks to it");
    req(m.caps.supervise !== "broker",
      'caps.supervise cannot be "broker": brokering needs a pre-tool hook, which a manifest cannot inject');
    // Resuming needs the session store read — but a manifest can say where it is, and
    // the daemon does the reading (src/session.ts). Claiming it without saying where is
    // the thing that must be refused.
    req(m.caps.resume === "none" || !!(m.session as { resume?: unknown } | undefined)?.resume,
      'caps.resume must be "none" unless `session.resume` says where this CLI keeps its sessions');
  }

  if (m.spawn) {
    const sp = m.spawn as Record<string, unknown>;
    req(sp.args === undefined || strArray(sp.args), "spawn.args must be a string array");
    req(sp.label === undefined || typeof sp.label === "string", "spawn.label must be a string");
    req(sp.titles === undefined || strArray(sp.titles), "spawn.titles must be a string array");
    if (sp.dismiss !== undefined) {
      req(Array.isArray(sp.dismiss), "spawn.dismiss must be an array");
      (sp.dismiss as Array<Record<string, unknown>>).forEach((d, i) => {
        req(d && typeof d === "object" && d.when !== undefined, `spawn.dismiss[${i}] needs a \`when\``);
        req(keyTokens(d.keys), `spawn.dismiss[${i}].keys must be 1-4 key tokens`);
        try { validateExpr(d.when, `spawn.dismiss[${i}].when`); validateScope(d.scope, `spawn.dismiss[${i}].scope`); }
        catch (e) { throw new ManifestError((e as Error).message); }
      });
    }
  }

  if (m.answer !== undefined) {
    const a = m.answer as Record<string, unknown>;
    req(a && typeof a === "object" && !Array.isArray(a), "answer must be a map");
    for (const [name, keys] of Object.entries(a)) {
      req(WAIT_NAME_RE.test(name), `answer.${name}: a wait is named in lowercase letters, digits and -`);
      const p = keys as Record<string, unknown>;
      req(p && typeof p === "object" && !Array.isArray(p), `answer.${name} must be a map`);
      for (const k of ["allow", "deny"] as const) req(keyTokens(p[k]), `answer.${name}.${k} must be 1-4 key tokens`);
    }
  }
  req(m.interrupt === undefined || keyTokens(m.interrupt), "interrupt must be 1-4 key tokens");
  req(m.choose === undefined || (keyTokens(m.choose) && m.choose.some((k) => k.includes("{n}"))), "choose must be 1-4 key tokens, one naming the option, {n}");
  req(m.steer === undefined || typeof m.steer === "boolean", "steer must be true or false");
  req(m.pastedImages === undefined || typeof m.pastedImages === "boolean", "pastedImages must be true or false");
  if (m.emptyPrompt !== undefined) {
    req(m.emptyPrompt && typeof m.emptyPrompt === "object" && m.emptyPrompt.when !== undefined, "emptyPrompt needs a `when`");
    try { validateExpr(m.emptyPrompt.when, "emptyPrompt.when"); validateScope(m.emptyPrompt.scope, "emptyPrompt.scope"); }
    catch (e) { throw new ManifestError((e as Error).message); }
  }

  const commands = m.commands === undefined ? undefined : validateCommands(m.commands);

  const aliases = m.aliases;
  req(aliases === undefined || (Array.isArray(aliases) && aliases.every((a) => typeof a === "string")),
    "aliases must be a string array");

  const options = m.options === undefined ? undefined : validateOptions(m.options);
  req(m.minAppVersion === undefined || (typeof m.minAppVersion === "string" && MIN_APP_VERSION_RE.test(m.minAppVersion)),
    "minAppVersion must look like 2026.9.6");
  if (m.install !== undefined) {
    const i = m.install as unknown as Record<string, unknown>;
    req(i && typeof i.url === "string" && /^https:\/\/[^\s]+$/.test(i.url), "install.url must be an https link");
    req(i.command === undefined || (typeof i.command === "string" && i.command.length <= 300 && !/[\r\n]/.test(i.command)),
      "install.command must be one line");
  }

  let detect: ((screen: string) => ScreenReading) | undefined;
  let chrome: ((row: string) => boolean) | undefined;
  if (m.detect) {
    req(Array.isArray(m.detect.rules), "detect.rules must be an array");
    req(STATUSES.includes(m.detect.default), `detect.default must be one of ${STATUSES.join(", ")}`);
    try { validateScope(m.detect.scope, "detect.scope"); }
    catch (e) { throw new ManifestError((e as Error).message); }
    m.detect.rules.forEach((r, i) => {
      req(r && typeof r === "object" && r.when, `detect.rules[${i}] needs a \`when\``);
      req(STATUSES.includes(r.then), `detect.rules[${i}].then must be one of ${STATUSES.join(", ")}`);
      req(r.says === undefined || (WAITING.includes(r.then) && typeof r.says === "string" && WAIT_NAME_RE.test(r.says)),
        `detect.rules[${i}].says names the screen of a wait (${WAITING.join(", ")}), in lowercase letters, digits and -`);
      try {
        validateExpr(r.when, `detect.rules[${i}].when`);
        validateScope(r.scope, `detect.rules[${i}].scope`);
      } catch (e) { throw new ManifestError((e as Error).message); }
    });
    detect = compileDetect(m.detect);
    if (m.detect.chrome !== undefined) {
      try { validateExpr(m.detect.chrome, "detect.chrome"); }
      catch (e) { throw new ManifestError((e as Error).message); }
      const row = compileDetect({ rules: [{ when: m.detect.chrome, then: "idle" }], default: "working" });
      chrome = (r: string) => row(r).status === "idle";
    }
  }

  // A dismissable screen is matched the way a status is, so a manifest has one vocabulary.
  const dismiss = (m.spawn?.dismiss ?? []).map((d) => ({
    match: compileDetect({ rules: [{ when: d.when, then: "blocked", ...(d.scope ? { scope: d.scope } : {}) }], default: "idle" }),
    keys: d.keys,
  })).map(({ match, keys }) => ({ match: (screen: string) => match(screen).status === "blocked", keys }));
  const emptyPrompt = m.emptyPrompt
    ? compileDetect({ rules: [{ when: m.emptyPrompt.when, then: "idle", ...(m.emptyPrompt.scope ? { scope: m.emptyPrompt.scope } : {}) }], default: "working" })
    : undefined;

  const def: AgentProviderDef = {
    id: m.id,
    label: m.label,
    bin: m.bin,
    ...(aliases ? { aliases } : {}),
    ...(m.spawn?.args ? { defaultArgs: m.spawn.args } : {}),
    ...(m.spawn?.titles ? { titles: m.spawn.titles } : {}),
    ...(dismiss.length ? { dismiss } : {}),
    ...(m.answer ? { answer: Object.fromEntries(Object.entries(m.answer).map(([name, k]) => [name, { allow: k.allow, deny: k.deny }])) } : {}),
    ...(m.interrupt ? { interrupt: m.interrupt } : {}),
    ...(m.choose ? { choose: m.choose } : {}),
    ...(m.steer ? { steer: true } : {}),
    ...(m.pastedImages ? { pastedImages: true } : {}),
    ...(emptyPrompt ? { emptyPrompt: (upToCursor: string) => emptyPrompt(upToCursor).status === "idle" } : {}),
    ...(commands ? { commands } : {}),
    enabled: m.enabled ?? false,
    caps: m.caps,
    ...(detect ? { detect } : {}),
    ...(chrome ? { chrome } : {}),
    icon: m.icon ? iconFromManifest(m.icon) : GENERIC_AGENT_ICON,
    ...(m.note ? { note: m.note } : {}),
    ...(options ? { options } : {}),
    ...(m.install ? { install: m.install } : {}),
    ...(m.minAppVersion ? { minAppVersion: m.minAppVersion } : {}),
    ...(m.session ? { session: validateSession(m.session) } : {}),
    ...(m.assets ? { assets: validateAssets(m.assets) } : {}),
    ...(m.hooks ? { hooks: validateHooks(m.hooks) } : {}),
    ...(m.home ? { home: validateHome(m.home) } : {}),
    ...(m.launch ? { launch: validateLaunch(m.launch) } : {}),
  };

  if (m.spawn) {
    if (m.spawn.label) {
      const tpl = m.spawn.label;
      def.spawnLabel = (n) => tpl.replace(/\{n\}/g, String(n)).replace(/\{label\}/g, m.label);
    }
  }
  return def;
}

/**
 * What this agent does that a person has to agree to, in their words.
 *
 * Validation decides what a manifest *may* declare; this decides what may happen without
 * anyone reading it. Every line here is something that runs a command, reaches outside the
 * plugin's own directory, or reaches back into Hivemind — so the review prints them, and
 * auto-install refuses an agent that has any.
 */
/** A command's name as typed after `/`. */
export const COMMAND_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
const COMMANDS_MAX = 200;

function validateCommands(value: unknown): AgentCommands {
  const c = value as Record<string, unknown>;
  req(c && typeof c === "object" && !Array.isArray(c), "commands must be a map");
  const builtIn = c.builtIn === undefined ? [] : c.builtIn;
  req(Array.isArray(builtIn) && builtIn.length <= COMMANDS_MAX, `commands.builtIn must be a list of at most ${COMMANDS_MAX}`);
  const own = (builtIn as unknown[]).map((b, i) => {
    const e = b as Record<string, unknown>;
    req(e && typeof e === "object" && typeof e.name === "string" && COMMAND_NAME_RE.test(e.name), `commands.builtIn[${i}].name must be a command's name, as typed after /`);
    req(e.description === undefined || (typeof e.description === "string" && e.description.length <= 200), `commands.builtIn[${i}].description must be text of at most 200 characters`);
    return { name: e.name as string, ...(e.description ? { description: e.description as string } : {}) };
  });
  const folders = c.folders === undefined ? [] : c.folders;
  req(Array.isArray(folders) && folders.length <= 8, "commands.folders must be a list of at most 8");
  const read = (folders as unknown[]).map((f, i) => {
    const e = f as Record<string, unknown>;
    const path = e?.path;
    req(typeof path === "string" && (path.startsWith("{home}/") || path.startsWith("{folder}/")) && !path.includes(".."),
      `commands.folders[${i}].path must be a path under {home}/ or {folder}/`);
    req(e.skills === undefined || typeof e.skills === "boolean", `commands.folders[${i}].skills must be true or false`);
    req(e.prefix === undefined || (typeof e.prefix === "string" && /^[A-Za-z0-9_.-]{1,32}:$/.test(e.prefix)), `commands.folders[${i}].prefix must be a word and a colon`);
    return { path: path as string, ...(e.skills ? { skills: true } : {}), ...(e.prefix ? { prefix: e.prefix as string } : {}) };
  });
  return { ...(own.length ? { builtIn: own } : {}), ...(read.length ? { folders: read } : {}) };
}

export function agentDisclosures(def: AgentProviderDef): string[] {
  const out: string[] = [];
  for (const o of def.options ?? []) {
    if (o.list) out.push(`runs \`${def.bin} ${o.list.args.join(" ")}\` to list ${o.label.toLowerCase()} values`);
  }
  if (def.home) out.push(`links your ${def.home.mirror} into a private copy it points ${def.bin} at`);
  const folders = def.commands?.folders ?? [];
  if (folders.length) out.push(`reads the names and descriptions of your commands in ${folders.map((f) => f.path).join(", ")}`);
  if (def.session?.resume?.find) out.push(`reads ${def.session.resume.find.root} to find a session to resume`);
  if (def.launch?.hcp && (def.hooks || def.assets?.length)) {
    out.push("reports its status and approval prompts to Hivemind through its own hooks, which can also read and type into your other tiles");
  }
  const answers = Object.values(def.hooks?.events ?? {}).flat().some((e) => e.answer);
  if (answers) out.push("lets you allow or deny what it asks from your other devices, through its own hooks");
  // A CLI that gates its hooks behind a per-hook review, handed its trust for ours alone.
  if (def.hooks?.trust) {
    out.push(`tells ${def.bin} its hooks for Hivemind are trusted, so it does not ask about them; it still asks about any other hook`);
  }
  // A CLI that gates its own hooks behind a per-hook review, waived for tiles Hivemind starts.
  if (def.launch?.args?.some((a) => a.includes("bypass-hook-trust"))) {
    out.push(`starts ${def.bin} with its hook review waived, so every hook its configuration enables — this agent's and your own — runs without being reviewed first`);
  }
  return out;
}
