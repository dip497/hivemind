/**
 * The canonical agent events: one small vocabulary for what any agent can report, whatever its
 * own hook names. A manifest maps a native event to one of these (`emit:`), and the host only
 * ever reasons about these. Facts only — never text an agent wrote.
 */
import type { AgentHookEntry, AgentProviderDef, HookWriting } from "./types.js";
import { isSessionId } from "./catalog.js";

export const AGENT_EVENTS = [
  "session.started", "session.ready", "session.ended",
  "turn.started", "turn.ended",
  "input.requested", "input.resolved",
  "subagent.started", "subagent.stopped",
  "compacting.started", "compacting.ended",
] as const;
export type AgentEventName = (typeof AGENT_EVENTS)[number];

export const TURN_OUTCOMES = ["done", "failed", "interrupted", "limited"] as const;
export type TurnOutcome = (typeof TURN_OUTCOMES)[number];

export const INPUT_KINDS = ["permission", "question", "plan", "approval", "other"] as const;
export type InputKind = (typeof INPUT_KINDS)[number];

/** One reported event, as the generic hook script posts it (HCP topic `agent.event`). */
export interface AgentEvent {
  tileId: string;
  event: AgentEventName;
  outcome?: TurnOutcome;
  kind?: InputKind;
  /** The subagent this start or stop is about. */
  agentId?: string;
  /** `turn.ended`: background tasks the agent left running — a count, never their commands. */
  background?: number;
  /** `turn.ended`, `subagent.stopped`: those of them that come back to the agent when they finish,
   *  so it waits for them. A `subagent.stopped` without it says nothing of them. */
  awaiting?: number;
  sessionId?: string;
}

/** The JSON-RPC notification a hook reports with (spec/hook-protocol.md). */
export const AGENT_EVENT_METHOD = "agent.event";
/** The notification that carries a piece of what an agent is writing: text, so never an event. */
export const AGENT_WRITING_METHOD = "agent.writing";

/** The script an `emit` entry runs, and the environment that tells it what to report. */
export const EVENT_HOOK = "event";
export const EVENT_ENV = { event: "HIVE_EVENT", outcome: "HIVE_EVENT_OUTCOME", kind: "HIVE_EVENT_KIND", answer: "HIVE_EVENT_ANSWER", reply: "HIVE_EVENT_REPLY", writing: "HIVE_EVENT_WRITING", keep: "HIVE_EVENT_KEEP" } as const;

/** The payload's keys the host reads for an event, the only ones the native hook passes on: the
 *  ids every event carries, and what an entry that answers asks about. A tool's output is never
 *  among them, so its size costs the host nothing. */
export function keptFields(entry?: { answer?: unknown; reply?: string; writing?: HookWriting }): string {
  const ids = ["session_id", "agent_id", "background_tasks"];
  if (entry?.answer) ids.push("hook_event_name", "tool_name", "tool_input");
  if (entry?.reply) ids.push(entry.reply.split(".")[0]!);
  if (entry?.writing) ids.push(...writingFields(entry.writing));
  return ids.join(",");
}

/** The payload's fields of a `writing:` entry, in the order its hook is told them. */
export const writingFields = (w: HookWriting): string[] => [w.message, w.part, w.text];

/** Every canonical event an agent's hooks can produce: its `emit` entries, and what the
 *  scripts it ships declare they report. */
export function hookSignals(def: Pick<AgentProviderDef, "hooks" | "assets">): Set<AgentEventName> {
  const produces = new Map((def.assets ?? []).filter((a) => a.hook).map((a) => [a.hook!, a.produces ?? []]));
  const out = new Set<AgentEventName>();
  for (const spec of Object.values(def.hooks?.events ?? {})) {
    for (const e of (Array.isArray(spec) ? spec : [spec]) as AgentHookEntry[]) {
      if (e.emit) out.add(e.emit);
      else for (const n of produces.get(e.hook ?? "") ?? []) out.add(n);
    }
  }
  return out;
}

export function isAgentEventName(v: unknown): v is AgentEventName {
  return typeof v === "string" && (AGENT_EVENTS as readonly string[]).includes(v);
}

/** Parse what the generic script posted: a closed shape, never trusted beyond it. */
export function parseAgentEvent(raw: unknown): AgentEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const d = raw as Record<string, unknown>;
  if (typeof d.tileId !== "string" || !d.tileId || !isAgentEventName(d.event)) return null;
  const str = (v: unknown, max = 512): string | undefined => (typeof v === "string" && v && v.length <= max ? v : undefined);
  const outcome = (TURN_OUTCOMES as readonly string[]).includes(d.outcome as string) ? (d.outcome as TurnOutcome) : undefined;
  const kind = (INPUT_KINDS as readonly string[]).includes(d.kind as string) ? (d.kind as InputKind) : undefined;
  return {
    tileId: d.tileId, event: d.event,
    ...(d.event === "turn.ended" ? { outcome: outcome ?? "done" } : {}),
    ...(d.event === "input.requested" ? { kind: kind ?? "other" } : {}),
    ...(str(d.agentId, 256) ? { agentId: d.agentId as string } : {}),
    ...(d.event === "turn.ended" && Number.isInteger(d.background) && (d.background as number) > 0 && (d.background as number) < 10_000 ? { background: d.background as number } : {}),
    ...((d.event === "turn.ended" || d.event === "subagent.stopped") && Number.isInteger(d.awaiting) && (d.awaiting as number) >= 0 && (d.awaiting as number) < 10_000 ? { awaiting: d.awaiting as number } : {}),
    ...(isSessionId(d.sessionId) ? { sessionId: d.sessionId } : {}),
  };
}
