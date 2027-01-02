/**
 * LayersPanel — a DOCKED side panel on the left of the canvas, a flex SIBLING of it (never an
 * overlay). Lists every open tile: the pinned ones first, then the rest as its View menu says —
 * which (status, last activity, machine), grouped how (machine, group, date, status, agent, none)
 * and in what order. What it lists is worked out by layers-model.ts; this draws it.
 *
 * The View menu is the person's, for every workspace (settings `views.layers`); pins and folded
 * groups are theirs for this workspace on this device (a personal layout), never the shared
 * document, so pinning in a shared workspace moves no one else's rows.
 */
import { resolveViewId, useViews } from "./workspace/workspace-view";
import { openAdd } from "./workspace/add-dialog";
import { setViewMode, useViewMode } from "./workspace/view-mode-store";
import { exitFailed, groupLook, LOOKS, PULSE, StatusGlyph, statusLook, statusWord, type StatusLook } from "./workspace/status-look";
import { actionKey, IS_MAC } from "./shortcut";
import type { Edge } from "./workspace/tile-order";
import { MachineDot, MachineIcon, machineFacts, statusWords } from "./machines/status";
import { A_DEVICE, GONE_MACHINE, openMachines, placeOf, statusOf, useMachines } from "./machines/store";
import type { MachineInfo } from "../../shared/ipc";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode, type PointerEvent as ReactPointerEvent, type DragEvent as ReactDragEvent } from "react";
import { PanelLeftOpen, ChevronRight, ChevronDown, GitBranch, Server, Folder, FolderOpen, PanelLeftClose, Plus, RefreshCw, Ellipsis, EllipsisVertical, X, Pencil, Trash, Pin, PinOff, Search, Bell, SquarePen, FolderPlus, AddWidget, Blocks, History, Mail, MailOpen, AlarmClock, AlarmClockOff, LayoutList, LogIn, Settings, Settings2, Monitor, Moon, Play, ArrowUp, ArrowDown } from "./components/icons";
import { subscribeStatus, type TileStatusKind } from "./agent-status-bus";
import { AgentIcon, agentById, useAgents } from "./agents";
import { isOpenedUnread } from "./worker-tiles";
import { FrameMenu, type FrameActions } from "./FrameMenu";
import { WorkspaceStrip } from "./layers-swipe";
import { getAnAgent, useReadyAgents } from "./agent-choice";
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "./components/ui/dropdown-menu";
import { Button } from "./components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "./components/ui/dialog";
import { Input } from "./components/ui/input";
import { AGENT_TILE_KIND, isTerminalKind } from "./tile-kinds";
import { CardLine, lineId, RowLine, Running } from "./row-line";
import type { SleepActions } from "./workspace/SleepAgents";
import { tileKind } from "./tiles";
import { KindMark } from "./tiles/mark";
import { MenuItem } from "./components/ui/menu-item";
import { isUnread, layersView, recentGroups, type ModelTile, type RecentSession } from "@hivemind/core/layers";
import type { WorkspaceSummary } from "../../shared/ipc";
import { useSettings, patchSettings } from "./settings-store";
import { layersDrawn } from "./workspace/chrome-store";
import { setPanelOrder } from "./workspace/panel-order";
import { useViewLayout } from "./workspace/view-layout-store";
import { DEFAULT_LAYERS_PREFS, type LayersPrefs } from "@hivemind/core/settings-schema";

/** The tile's kind, as its plugin registered it. */
export type LayerKind = string;

export interface LayerTile {
  id: string;
  kind: LayerKind;
  name: string;
  /** Frame id this tile belongs to, or null when loose on the canvas. */
  frameId: string | null;
  /** For agent tiles (kind AGENT_TILE_KIND): the registry agent id (claude/codex/…)
   *  so the right logo shows even though they share the agent-terminal kind. */
  agent?: string;
  /** The tile that started it, when an agent did: it is listed under that one. */
  parent?: string;
  /** Its agent sleeps. */
  sleeping?: true;
}

export interface LayerFrame {
  id: string;
  title: string;
  color: string;
  /** Set => this is a worktree sub-frame nested under parentFrameId. */
  parentFrameId?: string;
  /** Branch of a worktree sub-frame (shown as a muted tag). */
  branch?: string;
  /** True => bound to a remote SSH host (shown with a Server glyph). */
  remote?: boolean;
  /** Its ssh:// uri, so the glyph can show the machine's link state. */
  remoteUri?: string;
  /** Name of the folder it is bound to, shown when it differs from the title. */
  folder?: string;
  /** Its folder on this computer, when it is on this computer: where its agents' past sessions are. */
  path?: string;
}

interface Props {
  frames: LayerFrame[];
  tiles: LayerTile[];
  selectedTileId: string | null;
  onFocusTile: (id: string) => void;
  onFocusFrame: (id: string) => void;
  /** The workspace's layout key: where this person's pins and folded groups are kept. */
  layoutKey?: string | null;
  /** Shown beside the canvas: a frame's menu offers Arrange, which places its tiles there. */
  canvas?: boolean;
  /** The workspace's own folder on this computer: where tiles in a frame with no folder run. */
  folder?: string | null;
  /** Start an agent again on one of its past sessions, in the frame of that session's folder. */
  onResume?: (agent: string, frameId: string | null, session: string) => void;
  /** When provided, right-clicking a frame row opens a context menu that
   *  mirrors the frame header (spawn agent/tile, worktree, workspace, remote,
   *  arrange, rename/color/delete). Optional so the panel still renders without
   *  a host that wires these (e.g. tests). */
  frameActions?: FrameActions;
  /** Per-tile actions (close / rename) from the view's commands. Optional the
   *  same way frameActions is: a host without them just hides the × and the
   *  tile menu's actions. */
  tileActions?: {
    onClose: (id: string) => void;
    onRename: (id: string, name: string) => void;
  };
  /** Put agents to sleep and wake them, from a tile's menu and the panel's. */
  sleepActions?: SleepActions;
}

// One status, one word, shape and colour, shared with every other surface (workspace/status-look).
const NEEDS_YOU = (s: TileStatusKind | null): boolean => statusLook(s) === "needs";
/** A status pill: the look's colour on a tint of it. */
/** A status chip: its colour on an opaque 16% fill over the panel colour, so its word reads the same
 *  on a row at rest, under the pointer or selected (core's statusInk is fitted to that fill). */
const pillStyle = (look: StatusLook) => ({ color: LOOKS[look].color, background: `color-mix(in srgb, ${LOOKS[look].color} 16%, var(--surface-2))` });
/** A status chip, its word on its own fill. Only one that waits on the person moves, and then only
 *  its mark before the word: pulsing the whole chip faded the 10px word to half strength, under
 *  3:1, for as long as the agent waited. The mark says it in a shape as well, not in colour alone. */
function StatusChip({ look, className = "", children, ...rest }: { look: StatusLook } & ComponentProps<"span">) {
  return (
    <span {...rest} className={`shrink-0 flex items-center gap-1 text-chip font-medium leading-none px-1.5 py-[3px] rounded-full ${className}`}
      style={pillStyle(look)} title={LOOKS[look].word}>
      {LOOKS[look].pulse && <StatusGlyph look={look} className="size-1.5" />}
      {children}
    </span>
  );
}

/**
 * The panel's one type and icon scale: the title 15px semibold; a row (an action, a group, a tile)
 * 14px, its leading mark in a 16px box drawn at a 1.75 stroke; a section label 12px medium in
 * sentence case; counts and times 11px. Labels and counts use --color-fg2: --color-fg3 is under
 * 4.5:1 on the panel (see .u-eyebrow).
 */
const ICON = 16;
const LABEL = "text-label font-medium text-[var(--color-fg2)]";
const COUNT = "text-count tabular-nums text-[var(--color-fg2)]";

/** This person's own for this workspace: pinned tiles (in pin order), the groups they folded, when
 *  they last looked at each tile, the tiles they snoozed, until when, and whether asleep agents are hidden. */
interface Mine { pinned: string[]; collapsed: string[]; seen?: Record<string, number>; snoozed?: Record<string, number>; hideAsleep?: boolean }
const MINE = { viewId: "layers", version: 1, initial: (): Mine => ({ pinned: [], collapsed: [], seen: {}, snoozed: {} }), personal: true } as const;

/** Snooze choices: until when, from now. */
const SNOOZES: Array<[string, (now: number) => number]> = [
  ["30 minutes", (n) => n + 30 * 60_000],
  ["1 hour", (n) => n + 60 * 60_000],
  ["2 hours", (n) => n + 120 * 60_000],
  ["Tomorrow at 9:00", (n) => { const d = new Date(n); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d.getTime(); }],
];
const timeOf = (ms: number, now: number) => {
  const d = new Date(ms);
  const t = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return new Date(now).toDateString() === d.toDateString() ? t : `${d.toLocaleDateString([], { weekday: "short" })} ${t}`;
};

/** The View menu's choices, in its words. */
const VIEW_CHOICES = {
  status: [["all", "All"], ["needs-you", "Needs you"], ["unread", "Unread"], ["working", "Working"], ["idle", "Idle"], ["exited", "Exited"]],
  activity: [["all", "All"], ["hour", "Past hour"], ["today", "Today"], ["week", "This week"]],
  groupBy: [["group", "Project"], ["machine", "Machine"], ["date", "Date"], ["status", "Status"], ["agent", "Agent"], ["none", "None"]],
  sortBy: [["canvas", "Canvas order"], ["activity", "Last activity"], ["name", "Name"]],
  lines: [["needs-you", "Needs you"], ["off", "Off"]],
} as const satisfies Record<string, ReadonlyArray<readonly [string, string]>>;
const choiceLabel = <K extends keyof typeof VIEW_CHOICES>(k: K, v: string) => (VIEW_CHOICES[k] as ReadonlyArray<readonly [string, string]>).find(([id]) => id === v)?.[1] ?? v;

/** "now", "4m ago", "3h ago", "2d ago". */
function ago(t: number | null, now: number): string {
  if (t === null) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/**
 * Identity color, turned DOWN: the frame's hue says "which repo", the status pill says "this
 * agent needs you"; at full chroma they shout at the same volume. `color-mix` because `color` may
 * be an oklch() string or a user-picked hex.
 */
const muted = (color: string) => `color-mix(in oklab, ${color} 62%, var(--color-fg3))`;

function RemoteIcon({ color, uri }: { color: string; uri?: string }) {
  const snap = useMachines();
  const { machine, device, hostId } = placeOf(snap, uri);
  const s = statusOf(snap, hostId);
  return (
    <span className="relative shrink-0 grid place-items-center" title={machine?.label ?? device?.name ?? hostId ?? GONE_MACHINE}>
      <Server size={ICON} style={{ color: muted(color) }} />
      {s.state !== "idle" && <span className="absolute -right-0.5 -bottom-0.5 rounded-full ring-2 ring-[var(--color-bg2)] leading-[0]"><MachineDot status={s} size={6} named /></span>}
    </span>
  );
}

function WorkspaceIcon({ color, remote, remoteUri, worktree, collapsed }: { color: string; remote?: boolean; remoteUri?: string; worktree: boolean; collapsed: boolean }) {
  const c = muted(color);
  if (remote) return <RemoteIcon color={color} uri={remoteUri} />;
  if (worktree) return <GitBranch size={ICON} className="shrink-0" style={{ color: c }} />;
  const Icon = collapsed ? Folder : FolderOpen;
  // `fill` through `style`: an SVG attribute does not accept color-mix()/var().
  return <Icon size={ICON} className="shrink-0" style={{ color: c, fill: `color-mix(in oklab, ${color} 22%, transparent)` }} />;
}

/** What a tile row needs from the panel; stable across renders, so a row redraws only when its own tile does. */
interface RowActions {
  focus: (id: string) => void;
  menu: (t: ModelTile, at: { x: number; y: number }) => void;
  hover: (t: ModelTile | null, el?: HTMLElement) => void;
  /** Fold or unfold the tiles it started. */
  fold: (id: string) => void;
  close?: (id: string) => void;
  /** Pick rows to act on together: one more or one fewer, a run from the last one, every row, or none. */
  pick: (id: string, how: Pick) => void;
  /** Delete or Backspace on a row: close the picked rows, or this one, once the person says so. */
  remove?: (id: string) => void;
  /** Rows drag onto a frame's group, which takes the tile in. */
  movable?: boolean;
  /** A row is picked up. */
  lift: (t: ModelTile) => void;
  /** Rows drag between other rows, which puts the tile there in the workspace's order. */
  sort?: {
    /** A dragged row is over this one, nearer the edge given: true when it may land there. */
    over: (id: string, edge: Edge) => boolean;
    /** False when it may not land there. */
    drop: (id: string, target: string, edge: Edge) => boolean;
    /** Alt+↑/↓: one place up or down among the rows beside it. */
    nudge: (id: string, by: -1 | 1) => void;
  };
}

/** `toggle` from a ⌘/Ctrl+click, which starts from the tile already chosen; `flip` from Space, the focused row alone. */
type Pick = "toggle" | "flip" | "range" | "all" | "none";
/** ⌘ on a Mac, Ctrl elsewhere: what adds a row to the picked ones. */
const addKey = (e: { metaKey: boolean; ctrlKey: boolean }) => (IS_MAC ? e.metaKey : e.ctrlKey);

/** The edge of a row the pointer is nearer. */
const edgeOf = (e: ReactDragEvent<HTMLElement>): Edge => {
  const r = e.currentTarget.getBoundingClientRect();
  return e.clientY < r.top + r.height / 2 ? "before" : "after";
};
/** Where a row sorts as Alt+↑/↓ name it, for the menu. */
const NUDGE_KEYS = IS_MAC ? ["⌥↑", "⌥↓"] : ["Alt+↑", "Alt+↓"];

type DropAt = { row: string; edge: Edge; frame?: undefined } | { frame: string; row?: undefined; edge?: undefined };

/** What a dragged tile row carries: its id, under a type of its own, so only a tile row is dropped on a frame. */
const TILE_DRAG = "application/x-hivemind-tile";

/** One tile's row: its mark, its name, and its status when that is worth reading. A terminal's
 *  says what its agent waits on under its name, unless the View menu's Lines is Off: it is two lines high then. */
const TileRow = memo(function TileRow({ t, depth, selected, actions, lines, started = 0, folded = false, jumpKey, until, asleep = false, failed = false, sortable = false, dropEdge, picked = false, picking = false }: { t: ModelTile; depth: number; selected: boolean; actions: RowActions; lines: LayersPrefs["lines"]; started?: number; folded?: boolean; jumpKey?: number; until?: string; asleep?: boolean; failed?: boolean; sortable?: boolean; dropEdge?: Edge; picked?: boolean; picking?: boolean }) {
  const sort = sortable ? actions.sort : undefined;
  const st = t.status;
  const unread = isUnread(t);
  const isPlan = !!tileKind(t.kind).waitsOnPerson;
  const look = statusLook(st, { failed });
  const lined = lines !== "off" && isTerminalKind(t.kind);
  return (
    <div
      role="button"
      aria-label={t.name}
      aria-describedby={lined ? lineId(t.id) : undefined}
      tabIndex={0}
      aria-pressed={picking ? picked : undefined}
      onClick={(e) => {
        if (addKey(e)) return actions.pick(t.id, "toggle");
        if (e.shiftKey) return actions.pick(t.id, "range");
        actions.pick(t.id, "none");
        actions.focus(t.id);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") { actions.pick(t.id, "none"); actions.focus(t.id); }
        else if (e.key === " " && !e.altKey) { e.preventDefault(); actions.pick(t.id, e.shiftKey ? "range" : "flip"); }
        else if (addKey(e) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "a") { e.preventDefault(); e.stopPropagation(); actions.pick(t.id, "all"); }
        else if (picking && e.key === "Escape") { e.stopPropagation(); actions.pick(t.id, "none"); }
        else if (actions.remove && (e.key === "Delete" || e.key === "Backspace") && !e.altKey && !addKey(e)) { e.preventDefault(); actions.remove(t.id); }
        else if (sort && e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
          e.preventDefault();
          sort.nudge(t.id, e.key === "ArrowUp" ? -1 : 1);
        }
      }}
      onContextMenu={(e) => { e.preventDefault(); actions.menu(t, { x: e.clientX, y: e.clientY }); }}
      onMouseEnter={(e) => actions.hover(t, e.currentTarget)}
      onMouseLeave={() => actions.hover(null)}
      draggable={actions.movable}
      onDragStart={actions.movable ? (e) => {
        actions.hover(null);
        e.dataTransfer.setData(TILE_DRAG, t.id);
        e.dataTransfer.effectAllowed = "move";
        actions.lift(t);
      } : undefined}
      // Over a row, a drop goes before or after it; where it may not land, the frame around takes it in.
      onDragOver={sort ? (e) => {
        if (!e.dataTransfer.types.includes(TILE_DRAG) || !sort.over(t.id, edgeOf(e))) return;
        e.stopPropagation();
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
      } : undefined}
      onDrop={sort ? (e) => {
        const id = e.dataTransfer.getData(TILE_DRAG);
        if (!id || !sort.drop(id, t.id, edgeOf(e))) return;
        e.preventDefault();
        e.stopPropagation();
      } : undefined}
      data-active={selected}
      data-picked={picked || undefined}
      data-layer-tile={t.id}
      aria-expanded={started ? !folded : undefined}
      style={{
        paddingLeft: 12 + depth * 14,
        ...(picked
          ? { background: "color-mix(in srgb, var(--color-brand) 16%, var(--color-bg2))", boxShadow: "inset 0 0 0 1px color-mix(in srgb, var(--color-brand) 55%, transparent)" }
          : selected ? { background: "var(--surface-4)", boxShadow: "inset 0 0 0 1px color-mix(in srgb, var(--color-fg) 12%, transparent)" } : {}),
      }}
      // `w-[calc(100%-1rem)] min-w-0`: without a width the row shrink-wraps its text and `truncate` never engages.
      className={`group relative flex w-[calc(100%-1rem)] min-w-0 h-8 has-[[data-layer-line]]:not-has-[[data-layer-decide]]:h-11 has-[[data-layer-decide]]:h-20 items-center gap-2.5 pr-1.5 mx-2 text-left rounded-lg outline-none cursor-pointer transition-colors ${
        picked ? "text-[var(--color-fg)] forced-colors:outline forced-colors:outline-1 forced-colors:outline-[Highlight]" : selected ? "text-[var(--color-fg)]" : "text-[var(--color-fg)] hover:bg-[var(--surface-3)]"
      }`}
    >
      {/* Where the dragged row will land: a line in the gap on that side. */}
      {dropEdge && (
        <span aria-hidden data-layers-drop-line={dropEdge} className="pointer-events-none absolute right-0 z-10 h-0.5 rounded-full bg-[var(--color-brand)] forced-colors:bg-[Highlight]"
          style={{ left: 8 + depth * 14, [dropEdge === "before" ? "top" : "bottom"]: -1 }} />
      )}
      {/* What it started folds under it: the chevron sits in the indent, left of its mark. */}
      {started > 0 && (
        <button type="button" data-layer-fold={t.id} aria-label={`${folded ? "Show" : "Hide"} the ${started} it started`}
          onClick={(e) => { e.stopPropagation(); actions.fold(t.id); }}
          className="absolute top-1/2 -translate-y-1/2 grid size-4 place-items-center rounded text-[var(--color-fg2)] hover:text-[var(--color-fg)]"
          style={{ left: depth * 14 - 4 }}>
          {folded ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
        </button>
      )}
      <span className="relative size-4 shrink-0 grid place-items-center text-[var(--color-fg2)]">
        <span aria-hidden className="grid place-items-center">
          {t.kind === AGENT_TILE_KIND ? <AgentIcon id={t.agent} size={ICON - 1} /> : <KindMark kind={t.kind} size={ICON} />}
        </span>
        {/* Working, or finished since you last looked: a mark on its icon's corner, as a machine's link is.
            A failed one has its red word instead. */}
        {(st === "working" || (unread && !failed)) && (
          <span className={`absolute -bottom-0.5 -right-0.5 grid rounded-full p-px ${selected ? "bg-[var(--surface-4)]" : "bg-[var(--color-bg2)] group-hover:bg-[var(--surface-3)]"}`}>
            {st === "working"
              ? <span aria-label={LOOKS.working.word} title={LOOKS.working.word} className="grid"><StatusGlyph look="working" className="size-1.5" /></span>
              : <span aria-label="unread" title={`${LOOKS.done.word} since you last looked`} data-layer-unread className="grid"><StatusGlyph look="done" className="size-1.5" /></span>}
          </span>
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{t.name}</span>
        {lined && <RowLine tileId={t.id} />}
      </span>
      <Running tileId={t.id} className={`shrink-0 ${COUNT} group-hover:hidden`} />
      {/* While Ctrl/⌘ is held: the number that jumps here, in place of its status. */}
      {jumpKey !== undefined ? (
        <kbd data-layer-jump={jumpKey} className="grid min-w-[18px] h-[18px] shrink-0 place-items-center rounded-keycap px-1 font-sans text-count leading-none tabular-nums text-[var(--color-fg2)] shadow-[inset_0_0_0_1px_var(--color-line2)]">
          {actionKey(`tile:${jumpKey}`)}
        </kbd>
      ) : until ? (
        <span className={`shrink-0 ${COUNT} group-hover:hidden`} data-layer-until>{until}</span>
      ) : asleep ? (
        <span aria-label="asleep" title="Asleep" data-layer-asleep className="shrink-0 grid place-items-center text-[var(--color-fg3)] group-hover:hidden"><Moon size={12} /></span>
      ) : /* A word only for what you must act on; working is the mark on its icon. Only needs-you's mark pulses. */ st !== "idle" && st !== "working" ? (
        <StatusChip look={look} className={LOOKS[look].pulse ? "" : "group-hover:hidden"} data-layer-status={look}>
          {statusWord(isPlan ? "plan_review" : st, { failed })}
        </StatusChip>
      ) : null}
      {actions.close && (st === "working" || st === "exited") && (
        <Button variant="ghost" size="icon-2xs" reveal="hidden" onClick={(e) => { e.stopPropagation(); actions.close!(t.id); }} title={`Close ${t.name}`} aria-label={`Close ${t.name}`}>
          <X size={12} />
        </Button>
      )}
      <Button variant="ghost" size="icon-2xs" reveal="hidden" aria-label={`${t.name} actions`} data-layer-tile-menu
        onClick={(e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); actions.menu(t, { x: r.right, y: r.bottom }); }}>
        <EllipsisVertical size={12} />
      </Button>
    </div>
  );
});

// Memo: a child of the canvas view, which re-renders on every drag frame.
export const LayersPanel = memo(function LayersPanel({ frames, tiles, selectedTileId, onFocusTile, onFocusFrame, layoutKey = null, canvas = false, folder = null, onResume, frameActions, tileActions, sleepActions }: Props) {
  // Before the early `hidden` return: hooks run on every render, in the same order.
  useEffect(layersDrawn, []);
  const machineSnap = useMachines();
  const prefs = useSettings().views.layers;
  const [mine, setMine] = useViewLayout<Mine>(MINE, layoutKey);
  const pinnedSet = useMemo(() => new Set(mine.pinned), [mine.pinned]);
  const collapsed = useMemo(() => new Set(mine.collapsed), [mine.collapsed]);
  // Persisted: panel hidden (collapsed to the floating button) and its width.
  const [hidden, setHidden] = useState<boolean>(() => localStorage.getItem("hivemind:layers-hidden") === "1");
  useEffect(() => { localStorage.setItem("hivemind:layers-hidden", hidden ? "1" : "0"); }, [hidden]);
  const [width, setWidth] = useState<number>(() => {
    const v = Number(localStorage.getItem("hivemind:layers-width"));
    return v >= 260 && v <= 520 ? v : 310;
  });
  useEffect(() => { localStorage.setItem("hivemind:layers-width", String(width)); }, [width]);
  const startResize = (e: ReactPointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    const onMove = (ev: PointerEvent) => setWidth(Math.max(260, Math.min(520, startW + (ev.clientX - startX))));
    const onUp = () => { window.removeEventListener("pointermove", onMove); window.removeEventListener("pointerup", onUp); };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };
  // ⌘B anywhere, Ctrl+B on the canvas, toggles the panel (shared/keymap.ts).
  useEffect(() => {
    const onToggle = () => setHidden((h) => !h);
    window.addEventListener("hivemind:toggle-layers", onToggle);
    return () => window.removeEventListener("hivemind:toggle-layers", onToggle);
  }, []);
  // Right-click-a-frame context menu (only when a host wired frameActions).
  const [menu, setMenu] = useState<{ frame: LayerFrame; x: number; y: number } | null>(null);
  const [tileMenu, setTileMenu] = useState<{ tile: ModelTile; x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; draft: string } | null>(null);
  const [renamingTile, setRenamingTile] = useState<{ id: string; draft: string } | null>(null);
  const [card, setCard] = useState<{ tile: ModelTile; top: number; left: number } | null>(null);
  const [searching, setSearching] = useState(false);
  // Which pane the rail shows: this viewer's, kept across launches.
  const [pane, setPane] = useState<Pane>(() => { try { const v = localStorage.getItem("hivemind:layers-pane"); return v === "recents" || v === "machines" ? v : "tiles"; } catch { return "tiles"; } });
  const pickPane = useCallback((p: Pane) => { setPane(p); try { localStorage.setItem("hivemind:layers-pane", p); } catch { /* private window */ } }, []);
  const [closingLoose, setClosingLoose] = useState(false);
  const [query, setQuery] = useState("");
  // Projects: every workspace here, as main counts it; read again as statuses change.
  const [projects, setProjects] = useState<WorkspaceSummary[]>([]);
  // Recents: this workspace's past agent sessions, read once its folders are known.
  const [recents, setRecents] = useState<RecentSession[]>([]);
  // How many of each Recents group show; "Show more" opens one group at a time.
  const [recentLimits, setRecentLimits] = useState<Record<string, number>>({});
  const cardTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Two fingers sideways over the panel: the previous / next workspace (layers-swipe).
  const openWorkspace = useCallback((repo: string) => window.dispatchEvent(new CustomEvent("hivemind:open-workspace", { detail: { repo } })), []);

  // Live status per tile, and when it last changed: seeded from main's ledger (it outlives a
  // reload), then each change. The bus replays every status on subscribe; that is no activity.
  const [status, setStatus] = useState<Map<string, TileStatusKind>>(new Map());
  // The tiles whose process exited with a failure: the one exit a row and a frame mark as failed.
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const [activity, setActivity] = useState<Map<string, number>>(new Map());
  useEffect(() => {
    let live = true;
    void window.hive.viewLedgerSnapshot().then((lines) => {
      if (!live) return;
      setActivity((m) => {
        const next = new Map(m);
        for (const l of lines) if (!next.has(l.id)) next.set(l.id, l.since);
        return next;
      });
    }, () => {});
    let replaying = true;
    const off = subscribeStatus((e) => {
      setStatus((m) => {
        if (m.get(e.tileId) === e.status) return m;
        const next = new Map(m);
        next.set(e.tileId, e.status);
        return next;
      });
      const bad = exitFailed(e);
      setFailed((s) => {
        if (s.has(e.tileId) === bad) return s;
        const next = new Set(s);
        if (bad) next.add(e.tileId); else next.delete(e.tileId);
        return next;
      });
      if (!replaying) setActivity((m) => new Map(m).set(e.tileId, Date.now()));
    });
    replaying = false;
    return () => { live = false; off(); };
  }, []);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    // What the panel adds to the tiles is never worth the view: a read that fails shows nothing.
    const read = () => void Promise.resolve().then(() => window.hive.workspaceSummaries()).then((list) => { if (live) setProjects(list); }, () => {});
    const soon = () => { if (timer) clearTimeout(timer); timer = setTimeout(read, 1500); };
    read();
    let first = true;
    const off = subscribeStatus(() => { if (!first) soon(); });
    first = false;
    window.addEventListener("focus", read);
    return () => { live = false; off(); if (timer) clearTimeout(timer); window.removeEventListener("focus", read); };
  }, []);
  // Every folder an agent here runs in: each frame's, and the workspace's for frames with none.
  const folders = [...new Set([folder, ...frames.map((f) => f.path)].filter((p): p is string => !!p))].join("\n");
  // The agents that keep sessions, read again once the catalog has loaded: it is empty at first.
  const sessionAgents = useAgents().filter((a) => a.enabled && a.def.session).map((a) => a.id).join("\n");
  useEffect(() => {
    let live = true;
    const dirs = folders ? folders.split("\n") : [];
    const agents = sessionAgents ? sessionAgents.split("\n") : [];
    // At most 24 reads, after the first paint: Recents is never what the panel waits on.
    const asks = dirs.flatMap((dir) => agents.map((a) => [a, dir] as const)).slice(0, 24);
    const id = setTimeout(() => {
      void Promise.all(asks.map(([agent, dir]) => Promise.resolve().then(() => window.hive.viewSessions(agent, dir)).then(
        (rows) => rows.map((r): RecentSession => ({ agent, folder: dir, ...r })), () => [] as RecentSession[],
      ))).then((all) => { if (live) setRecents(all.flat()); });
    }, 300);
    return () => { live = false; clearTimeout(id); };
  }, [folders, sessionAgents]);

  // "4m ago" stays true: a tick a minute while the panel is open.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(id); }, []);

  const toggleGroup = useCallback((id: string) => setMine((m) => ({
    ...m, collapsed: m.collapsed.includes(id) ? m.collapsed.filter((x) => x !== id) : [...m.collapsed, id],
  })), [setMine]);
  const togglePin = useCallback((id: string) => setMine((m) => ({
    ...m, pinned: m.pinned.includes(id) ? m.pinned.filter((x) => x !== id) : [...m.pinned, id],
  })), [setMine]);
  // A closed tile's pin, last look and snooze go with it.
  useEffect(() => {
    const open = new Set(tiles.map((t) => t.id));
    const keep = (r: Record<string, number> = {}) => Object.fromEntries(Object.entries(r).filter(([id]) => open.has(id)));
    const gone = (r: Record<string, number> = {}) => Object.keys(r).some((id) => !open.has(id));
    if (mine.pinned.some((id) => !open.has(id)) || gone(mine.seen) || gone(mine.snoozed)) {
      setMine((m) => ({ ...m, pinned: m.pinned.filter((id) => open.has(id)), seen: keep(m.seen), snoozed: keep(m.snoozed) }));
    }
  }, [tiles, mine.pinned, mine.seen, mine.snoozed, setMine]);
  // A closed tile is no longer picked.
  useEffect(() => {
    const open = new Set(tiles.map((t) => t.id));
    setPicked((p) => ([...p].every((id) => open.has(id)) ? p : new Set([...p].filter((id) => open.has(id)))));
  }, [tiles]);
  const setSeen = useCallback((id: string, at: number) => setMine((m) => ({ ...m, seen: { ...m.seen, [id]: at } })), [setMine]);
  const setSnooze = useCallback((id: string, until: number | null) => setMine((m) => {
    const snoozed = { ...m.snoozed };
    if (until === null) delete snoozed[id]; else snoozed[id] = until;
    return { ...m, snoozed };
  }), [setMine]);
  // Every frame group and every row that started others folds, or opens, at once.
  const foldAll = (fold: boolean) => {
    const groups = [...frames.map((f) => f.id), ...tiles.filter((t) => t.parent).map((t) => `tile:${t.parent}`)];
    setMine((m) => {
      const rest = m.collapsed.filter((id) => !groups.includes(id));
      return { ...m, collapsed: fold ? [...rest, ...new Set(groups)] : rest };
    });
  };
  const setPref = (key: keyof LayersPrefs, value: unknown) => patchSettings(`views.layers.${key}`, value);
  const hideAsleep = !!mine.hideAsleep;
  const setHideAsleep = useCallback((on: boolean) => setMine((m) => ({ ...m, hideAsleep: on })), [setMine]);

  // Frame forest: top-level (repo) frames each own their worktree sub-frames.
  const topFrames = frames.filter((f) => !f.parentFrameId || !frames.some((p) => p.id === f.parentFrameId));
  const childFramesOf = (fid: string) => frames.filter((f) => f.parentFrameId === fid);
  // Every saved machine is a group, frames or not, so this rail is where machines live.
  const machineGroups: MachineGroup[] = [{ key: "local", label: "This computer", frames: [] }];
  for (const m of machineSnap.machines) machineGroups.push({ key: m.id, label: m.label, hostId: m.hostId, machine: m, frames: [] });
  const machineOfFrame = new Map<string, string>();
  for (const f of topFrames) {
    const { machine, device, hostId } = placeOf(machineSnap, f.remoteUri);
    const key = !f.remoteUri ? "local" : machine?.id ?? hostId ?? "gone";
    let g = machineGroups.find((x) => x.key === key);
    if (!g) machineGroups.push(g = { key, label: device?.name ?? (hostId?.startsWith("device:") ? A_DEVICE : hostId?.replace(/:22$/, "")) ?? GONE_MACHINE, ...(hostId ? { hostId } : {}), frames: [] });
    g.frames.push(f);
    machineOfFrame.set(f.id, key);
    for (const k of childFramesOf(f.id)) machineOfFrame.set(k.id, key);
  }

  const asleep = useMemo(() => new Set(tiles.filter((t) => t.sleeping).map((t) => t.id)), [tiles]);
  const agents = useMemo(() => {
    const all = tiles.filter((t) => t.kind === AGENT_TILE_KIND).length;
    const sleeping = tiles.filter((t) => t.kind === AGENT_TILE_KIND && t.sleeping).length;
    return { awake: all - sleeping, asleep: sleeping };
  }, [tiles]);
  const modelTiles: ModelTile[] = useMemo(() => tiles.map((t) => {
    const waits = !!tileKind(t.kind).waitsOnPerson;
    const st: TileStatusKind = waits ? "question" : (status.get(t.id) ?? "idle");
    return {
      ...t, status: st, needsYou: waits || NEEDS_YOU(st), activity: activity.get(t.id) ?? null, machine: (t.frameId && machineOfFrame.get(t.frameId)) || "local",
      seen: mine.seen?.[t.id] ?? null, ...(mine.snoozed?.[t.id] ? { snoozedUntil: mine.snoozed[t.id] } : {}),
    };
  // machineOfFrame is rebuilt each render from frames + machines; its content is what matters.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [tiles, status, activity, frames, machineSnap, mine.seen, mine.snoozed]);
  // Seen: a tile new to this person is seen as it appears, so nothing opens unread; the one they
  // have selected is seen as it changes; looking at one wakes it from a snooze.
  useEffect(() => {
    const unseen = modelTiles.filter((t) => mine.seen?.[t.id] === undefined);
    const sel = modelTiles.find((t) => t.id === selectedTileId);
    const selStale = sel && (sel.seen ?? 0) < (sel.activity ?? 0);
    if (!unseen.length && !selStale && !(sel && mine.snoozed?.[sel.id])) return;
    setMine((m) => {
      const seen = { ...m.seen };
      const at = Date.now();
      // One an agent opened that the window did not go to is unread from its first change.
      for (const t of unseen) seen[t.id] = isOpenedUnread(t.id) ? 0 : t.activity ?? at;
      if (sel) seen[sel.id] = Math.max(at, sel.activity ?? 0);
      const snoozed = { ...m.snoozed };
      if (sel) delete snoozed[sel.id];
      return { ...m, seen, snoozed };
    });
  }, [modelTiles, selectedTileId, mine.seen, mine.snoozed, setMine]);
  const agentLabel = (t: ModelTile) => (t.kind === AGENT_TILE_KIND ? agentById(t.agent)?.label ?? t.agent ?? "Agent" : tileKind(t.kind).title ?? "Other");
  const view = layersView({ tiles: modelTiles, pinned: mine.pinned, prefs, now, agentLabel, query, hideAsleep });
  // What the panel lists, in its order whatever is searched for, told to main: the person's phone
  // lists Home so (spec/home.md).
  const listed = useMemo(() => {
    const all = query ? layersView({ tiles: modelTiles, pinned: mine.pinned, prefs, now, agentLabel }) : view;
    const order: string[] = [];
    const put = (t: ModelTile) => { order.push(t.id); for (const k of all.kids.get(t.id) ?? []) put(k); };
    all.pinned.forEach(put);
    for (const list of all.byFrame.values()) list.forEach(put);
    for (const b of all.buckets) b.tiles.forEach(put);
    all.snoozed.forEach(put);
    return JSON.stringify({ order, pinned: mine.pinned });
  // agentLabel and view are made from these each render.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelTiles, mine.pinned, prefs, now, query]);
  useEffect(() => {
    if (layoutKey) window.hive.layersShown?.(layoutKey, JSON.parse(listed) as { order: string[]; pinned: string[] });
  }, [layoutKey, listed]);
  const recentList = recentGroups(recents, {
    by: prefs.recentsBy, now, query, limit: (key) => recentLimits[key] ?? 5,
    agentLabel: (a) => agentById(a)?.label ?? a,
    folderLabel: (folder) => frames.find((f) => f.path === folder)?.title ?? folder.split(/[\\/]/).filter(Boolean).pop() ?? folder,
  });

  const needsYou = modelTiles.filter((t) => t.needsYou).length;
  const working = modelTiles.filter((t) => t.status === "working" && !t.needsYou).length;

  // The bell: each press goes to the next tile that needs you, in the order they are listed.
  const nextAt = useRef(0);
  const nextNeedsYou = () => {
    const waiting = modelTiles.filter((t) => t.needsYou);
    if (!waiting.length) return;
    const t = waiting[nextAt.current++ % waiting.length]!;
    onFocusTile(t.id);
  };
  const title = layoutKey?.split(/[\\/]/).filter(Boolean).pop() ?? "Workspace";

  // Rows call these; kept stable so a row redraws only when its own tile changes.
  const focusRef = useRef(onFocusTile);
  focusRef.current = onFocusTile;
  const closeRef = useRef(tileActions?.onClose);
  closeRef.current = tileActions?.onClose;
  // Where the dragged row would land, and the one mark that says so: a line on the row it goes beside,
  // or an outline around the frame that takes it in.
  const [dropAt, setDropAt] = useState<DropAt | null>(null);
  const dragged = useRef<ModelTile | null>(null);
  const aim = useCallback((to: DropAt | null) => {
    setDropAt((at) => (at?.row === to?.row && at?.edge === to?.edge && at?.frame === to?.frame ? at : to));
  }, []);
  // The drag is over when it ends, or when the pointer moves again: none of its moves are heard during
  // a drag, and a row that left the list mid-drag (dropped in another frame, closed) never says it ended.
  useEffect(() => {
    if (!dropAt) return;
    const over = () => { dragged.current = null; setDropAt(null); };
    window.addEventListener("dragend", over);
    window.addEventListener("pointermove", over);
    return () => { window.removeEventListener("dragend", over); window.removeEventListener("pointermove", over); };
  }, [dropAt]);
  // Filled as rows are drawn: the rows listed beside each one, and the row it is drawn under.
  const besideOf = useRef(new Map<string, ModelTile[]>());
  const underOf = useRef(new Map<string, string | null>());
  const moveRef = useRef(frameActions?.onMoveTileNextTo);
  moveRef.current = frameActions?.onMoveTileNextTo;
  // Said once per move or picked-rows action, for a screen reader: what was done.
  const [moved, setMoved] = useState("");
  // The rows picked to act on together, and the one a Shift+click runs from.
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const pickedRef = useRef(picked);
  pickedRef.current = picked;
  const anchor = useRef<string | null>(null);
  const selectedRef = useRef(selectedTileId);
  selectedRef.current = selectedTileId;
  // Asked before closing: the picked rows, or the one Delete was pressed on.
  const [closing, setClosing] = useState<string[] | null>(null);
  /** Picked rows in the order they are drawn; any not drawn (a snoozed one) last. */
  const inOrder = (ids: ReadonlySet<string>): string[] => [...new Set([...drawn.current.filter((x) => ids.has(x)), ...ids])];
  const rowActions = useMemo<RowActions>(() => {
    const canLand = (d: ModelTile, id: string, edge: Edge): boolean => {
      if (d.id === id) return false;
      const beside = besideOf.current.get(id);
      const target = beside?.find((x) => x.id === id);
      // Only among rows drawn at the same level, and never out of a frame onto the bare canvas.
      if (!target || !besideOf.current.has(d.id) || (underOf.current.get(id) ?? null) !== (underOf.current.get(d.id) ?? null) || (!target.frameId && d.frameId)) return false;
      // Several picked rows gather there, wherever the dragged one is.
      if (pickedRef.current.has(d.id) && beside!.some((x) => x.id !== d.id && x.id !== id && pickedRef.current.has(x.id))) return true;
      // Already there: the row on that side of it is the one dragged.
      const i = beside!.indexOf(target);
      return beside![edge === "before" ? i - 1 : i + 1]?.id !== d.id;
    };
    const move = (id: string, target: ModelTile, edge: Edge) => {
      const name = besideOf.current.get(id)?.find((x) => x.id === id)?.name ?? "Tile";
      moveRef.current?.(id, target.id, edge);
      setMoved(`${name} moved ${edge === "before" ? "above" : "below"} ${target.name}`);
    };
    return {
    focus: (id) => focusRef.current(id),
    menu: (tile, at) => { setCard(null); setTileMenu({ tile, ...at }); },
    hover: (tile, el) => {
      if (cardTimer.current) clearTimeout(cardTimer.current);
      if (!tile || !el) { setCard(null); return; }
      cardTimer.current = setTimeout(() => {
        const r = el.getBoundingClientRect();
        const edge = el.closest("aside")?.getBoundingClientRect().right ?? r.right;
        // Beside the panel, level with the row, and never past the bottom of the window.
        setCard({ tile, top: Math.max(8, Math.min(r.top - 6, window.innerHeight - 220)), left: edge + 8 });
      }, 450);
    },
    fold: (id) => toggleGroup(`tile:${id}`),
    pick: (id, how) => {
      if (how === "none") { anchor.current = id; setPicked((p) => (p.size ? new Set() : p)); return; }
      const order = drawn.current;
      if (how === "all") { setPicked(new Set(order)); return; }
      if (how === "toggle" || how === "flip") {
        const from = how === "toggle" ? anchor.current : null;
        anchor.current = id;
        setPicked((p) => {
          const next = new Set(p);
          // The first ⌘/Ctrl+click keeps the tile already chosen, and adds this one to it.
          if (how === "flip") { /* the focused row alone */ }
          else if (!next.size && selectedRef.current && selectedRef.current !== id && order.includes(selectedRef.current)) next.add(selectedRef.current);
          else if (!next.size && from && from !== id && order.includes(from)) next.add(from);
          if (next.has(id)) next.delete(id); else next.add(id);
          return next;
        });
        return;
      }
      const from = anchor.current && order.includes(anchor.current) ? anchor.current : selectedRef.current && order.includes(selectedRef.current) ? selectedRef.current : id;
      const [i, j] = [order.indexOf(from), order.indexOf(id)];
      setPicked((p) => new Set([...p, ...order.slice(Math.min(i, j), Math.max(i, j) + 1)]));
    },
    ...(tileActions ? {
      close: (id: string) => closeRef.current?.(id),
      remove: (id: string) => setClosing(pickedRef.current.has(id) ? inOrder(pickedRef.current) : [id]),
    } : {}),
    movable: !!frameActions?.onMoveTileIn,
    lift: (t) => { dragged.current = t; },
    ...(frameActions?.onMoveTileNextTo ? {
      sort: {
        over: (id, edge) => {
          const ok = !!dragged.current && canLand(dragged.current, id, edge);
          aim(ok ? { row: id, edge } : null);
          return ok;
        },
        drop: (id, targetId, edge) => {
          const d = dragged.current;
          const beside = besideOf.current.get(targetId);
          const target = beside?.find((x) => x.id === targetId);
          if (d?.id !== id || !target || !canLand(d, targetId, edge)) return false;
          dragged.current = null;
          aim(null);
          // Picked rows listed beside it go with it, in their order; any picked elsewhere stay.
          const all = pickedRef.current.has(id) ? beside!.filter((x) => pickedRef.current.has(x.id) && x.id !== targetId) : [];
          if (all.length < 2 || !all.some((x) => x.id === id)) { move(id, target, edge); return true; }
          for (const x of edge === "before" ? all : [...all].reverse()) moveRef.current?.(x.id, target.id, edge);
          setMoved(`${all.length} tiles moved ${edge === "before" ? "above" : "below"} ${target.name}`);
          return true;
        },
        nudge: (id, by) => {
          const beside = besideOf.current.get(id) ?? [];
          const target = beside[beside.findIndex((x) => x.id === id) + by];
          if (!target) return;
          move(id, target, by < 0 ? "before" : "after");
          // React may move the row's node to reorder the list, which takes focus off it.
          requestAnimationFrame(() => {
            const el = document.querySelector<HTMLElement>(`[data-layer-tile="${CSS.escape(id)}"]`);
            el?.scrollIntoView({ block: "nearest" });
            el?.focus({ preventScroll: true });
          });
        },
      },
    } : {}),
  };
  }, [!!tileActions, !!frameActions?.onMoveTileIn, !!frameActions?.onMoveTileNextTo, toggleGroup, aim]); // eslint-disable-line react-hooks/exhaustive-deps

  const dropInto = (gid: string) => {
    const into = frameActions?.onMoveTileIn;
    if (!into) return {};
    // A picked row takes the other picked rows with it; one in this frame already stays where it is.
    const comers = (id: string) => (picked.has(id) ? inOrder(picked) : [id]).filter((x) => tiles.some((t) => t.id === x && t.frameId !== gid));
    return {
      onDragOver: (e: ReactDragEvent) => {
        if (!e.dataTransfer.types.includes(TILE_DRAG)) return;
        // The innermost group under the pointer: a worktree's, not the frame around it.
        e.stopPropagation();
        if (!dragged.current || !comers(dragged.current.id).length) { aim(null); return; }
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        aim({ frame: gid });
      },
      onDragLeave: (e: ReactDragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) aim(null);
      },
      onDrop: (e: ReactDragEvent) => {
        const id = e.dataTransfer.getData(TILE_DRAG);
        if (!id) return;
        e.preventDefault();
        e.stopPropagation();
        dragged.current = null;
        aim(null);
        const ids = comers(id);
        if (!ids.length) return;
        for (const x of ids) into(gid, x);
        const what = ids.length > 1 ? `${ids.length} tiles` : tiles.find((t) => t.id === ids[0])?.name ?? "Tile";
        setMoved(`${what} moved to ${frames.find((f) => f.id === gid)?.title ?? "the frame"}`);
      },
    };
  };

  // The rows in the order this render draws them (renderTile fills it): what Ctrl/⌘+1…9 count.
  const drawn = useRef<string[]>([]);
  drawn.current = [];
  besideOf.current = new Map();
  underOf.current = new Map();
  // Rows sort by dragging only where the list is the workspace's own order, grouped by frame.
  const canSort = !!frameActions?.onMoveTileNextTo && view.tree && prefs.sortBy === "canvas";
  useEffect(() => { setPanelOrder(drawn.current); });
  useEffect(() => () => setPanelOrder([]), []);
  // Held a moment, Ctrl or ⌘ numbers the first nine rows; any key or letting go hides them.
  const [numbered, setNumbered] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const stop = () => { if (timer) clearTimeout(timer); timer = null; setNumbered(false); };
    const down = (e: KeyboardEvent) => {
      if ((e.key === "Control" || e.key === "Meta") && !e.repeat) { stop(); timer = setTimeout(() => setNumbered(true), 400); }
      else if (e.key !== "Control" && e.key !== "Meta") { if (timer) clearTimeout(timer); timer = null; }
    };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", stop, true);
    window.addEventListener("blur", stop);
    return () => { stop(); window.removeEventListener("keydown", down, true); window.removeEventListener("keyup", stop, true); window.removeEventListener("blur", stop); };
  }, []);

  /** A row's Move up and Move down, for its menu: only where there is a row to pass. */
  const movesOf = (id: string): { onMoveUp?: () => void; onMoveDown?: () => void } => {
    const beside = besideOf.current.get(id);
    const nudge = rowActions.sort?.nudge;
    if (!beside || !nudge) return {};
    const i = beside.findIndex((x) => x.id === id);
    return { ...(i > 0 ? { onMoveUp: () => nudge(id, -1) } : {}), ...(i >= 0 && i < beside.length - 1 ? { onMoveDown: () => nudge(id, 1) } : {}) };
  };

  // Collapsed → a small FLOATING button over the canvas's top-left; its dot still says
  // "an agent needs you" / "busy".
  if (hidden) {
    const badge = needsYou > 0 ? "needs" : working > 0 ? "working" : null;
    const show = `Show panel (${actionKey("toggle-layers")})`;
    return (
      <Button variant="secondary" size="icon" onClick={() => setHidden(false)} className="pointer-events-auto absolute left-2.5 top-2.5 z-30"
        title={needsYou > 0 ? `${show}: ${needsYou} need you` : working > 0 ? `${show}: ${working} working` : show}
        aria-label="show layers">
        <PanelLeftOpen />
        {badge && <span aria-hidden className="absolute -top-0.5 -right-0.5 grid size-2.5 place-items-center rounded-full bg-[var(--color-bg)] ring-2 ring-[var(--color-bg)]"><StatusGlyph look={badge} className="size-2.5" /></span>}
      </Button>
    );
  }

  const shownIn = (fid: string) => view.byFrame.get(fid) ?? [];
  const hasShown = (fid: string): boolean => shownIn(fid).length > 0 || childFramesOf(fid).some((k) => hasShown(k.id));
  // The look across a frame's listed tiles + sub-frames (a folded frame still signals).
  const frameLooks = (fid: string): StatusLook[] => [
    ...shownIn(fid).map((t) => statusLook(t.status, { failed: failed.has(t.id) })),
    ...childFramesOf(fid).flatMap((k) => frameLooks(k.id)),
  ];
  const frameAgg = (fid: string) => groupLook(frameLooks(fid));
  const needsYouIn = (fid: string): number => shownIn(fid).filter((t) => t.needsYou).length + childFramesOf(fid).reduce((n, k) => n + needsYouIn(k.id), 0);

  /** `beside`: the rows listed with it, in a list that sorts by dragging; `under`: the row it hangs from. */
  const renderTile = (t: ModelTile, depth: number, beside?: ModelTile[], under: string | null = null): ReactNode => {
    drawn.current.push(t.id);
    const sortable = canSort && !!beside;
    if (sortable) { besideOf.current.set(t.id, beside!); underOf.current.set(t.id, under); }
    const dropEdge = dropAt?.row === t.id ? dropAt.edge : undefined;
    const n = drawn.current.length;
    const key = numbered && n <= 9 ? n : undefined;
    if (renamingTile?.id === t.id) {
      const commit = () => { tileActions?.onRename(t.id, renamingTile.draft); setRenamingTile(null); };
      return (
        <div key={t.id} className="flex w-[calc(100%-1rem)] min-w-0 h-8 items-center gap-2 mx-2" style={{ paddingLeft: 12 + depth * 14 }}>
          <Input autoFocus value={renamingTile.draft} onChange={(e) => setRenamingTile({ id: t.id, draft: e.target.value })} onBlur={commit}
            onKeyDown={(e) => { if (e.key === "Enter") commit(); else if (e.key === "Escape") setRenamingTile(null); e.stopPropagation(); }}
            className="flex-1 min-w-0" aria-label="Rename tile" />
        </div>
      );
    }
    const started = view.kids.get(t.id) ?? [];
    const folded = collapsed.has(`tile:${t.id}`);
    if (!started.length) return <TileRow key={t.id} t={t} depth={depth} selected={t.id === selectedTileId} actions={rowActions} lines={prefs.lines} jumpKey={key} asleep={asleep.has(t.id)} failed={failed.has(t.id)} sortable={sortable} dropEdge={dropEdge} picked={picked.has(t.id)} picking={picked.size > 0} />;
    return (
      <div key={t.id} role="group" aria-label={`${t.name} and what it started`} data-layer-started={t.id}>
        <TileRow t={t} depth={depth} selected={t.id === selectedTileId} actions={rowActions} lines={prefs.lines} started={started.length} folded={folded} jumpKey={key} asleep={asleep.has(t.id)} failed={failed.has(t.id)} sortable={sortable} dropEdge={dropEdge} picked={picked.has(t.id)} picking={picked.size > 0} />
        {!folded && started.map((k) => renderTile(k, depth + 1, started, t.id))}
      </div>
    );
  };

  // A frame group: header + its listed tiles, then its worktree groups one level deeper. While the
  // View menu leaves tiles out, a frame with none of its own listed is left out too.
  const renderFrameGroup = (frame: LayerFrame, depth: number, groupByMachine: boolean): ReactNode => {
    const gid = frame.id;
    if (view.filtering && !hasShown(gid)) return null;
    const isCollapsed = collapsed.has(gid);
    const items = shownIn(gid);
    const kids = childFramesOf(gid).filter((k) => !view.filtering || hasShown(k.id));
    const isWt = !!frame.parentFrameId;
    const agg = frameAgg(gid);
    const commitRename = () => { const t = renaming?.draft.trim(); if (t) frameActions?.onRename(gid, t); setRenaming(null); };
    return (
      <div key={gid} className={`${depth === 0 ? "mt-1.5 first:mt-1" : ""} rounded-lg ${dropAt?.frame === gid ? "bg-[var(--surface-3)] shadow-[inset_0_0_0_1px_var(--color-brand)]" : ""}`}
        data-layers-drop={dropAt?.frame === gid || undefined} {...dropInto(gid)}>
        <div data-layers-frame={gid} className="group/grp flex items-center gap-0.5 h-8 pr-2 mx-2 rounded-lg hover:bg-[var(--color-bg3)] transition-colors" style={{ paddingLeft: depth * 14 }}
          onContextMenu={frameActions ? (e) => { e.preventDefault(); setMenu({ frame, x: e.clientX, y: e.clientY }); } : undefined}>
          <Button variant="ghost" size="icon-2xs" onClick={() => toggleGroup(gid)} aria-label={isCollapsed ? "expand" : "collapse"}>
            {isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
          </Button>
          {renaming?.id === gid ? (
            <div className="flex-1 flex items-center gap-2 min-w-0">
              <WorkspaceIcon color={frame.color} remote={frame.remote && !groupByMachine} remoteUri={frame.remoteUri} worktree={isWt} collapsed={isCollapsed} />
              <Input autoFocus value={renaming.draft} onChange={(e) => setRenaming({ id: gid, draft: e.target.value })} onBlur={commitRename}
                onKeyDown={(e) => { if (e.key === "Enter") commitRename(); else if (e.key === "Escape") setRenaming(null); e.stopPropagation(); }}
                className="flex-1 min-w-0" aria-label="Rename frame" />
            </div>
          ) : (
            <button onClick={() => onFocusFrame(frame.id)} onDoubleClick={frameActions ? () => setRenaming({ id: gid, draft: frame.title }) : undefined}
              className="flex-1 flex items-center gap-2.5 min-w-0 text-left text-row font-medium text-[var(--color-fg)]"
              title={isWt ? `Focus worktree ${frame.branch ?? frame.title}` : `Focus ${frame.title}${frameActions ? " · double-click to rename" : ""}`}>
              <WorkspaceIcon color={frame.color} remote={frame.remote && !groupByMachine} remoteUri={frame.remoteUri} worktree={isWt} collapsed={isCollapsed} />
              <span className="truncate">{frame.title}</span>
              {frame.folder && frame.folder !== frame.title && (
                <span className={`truncate min-w-0 font-normal ${COUNT}`} title={frame.folder}>{frame.folder}</span>
              )}
              <span className="ml-auto flex items-center gap-1.5 min-w-0">
                {/* A summary of what is hidden: when folded, or when a child needs a person. */}
                {agg === "needs" ? (
                  <StatusChip look={agg} data-layers-frame-status={agg}>{LOOKS[agg].word}</StatusChip>
                ) : agg && isCollapsed ? (
                  <span aria-label={LOOKS[agg].word} title={LOOKS[agg].word} className="grid shrink-0"><StatusGlyph look={agg} className="size-1.5" /></span>
                ) : null}
                {items.length + kids.length > 0 && <span className={`shrink-0 ${COUNT} ${frameActions ? "group-hover/grp:hidden group-focus-within/grp:hidden" : ""}`}>{items.length + kids.length}</span>}
              </span>
            </button>
          )}
          {/* Its menu, for a pointer as for a right-click: shown on the row under the pointer. */}
          {frameActions && renaming?.id !== gid && (
            <Button variant="ghost" size="icon-2xs" aria-label={`${frame.title} actions`} title="Frame actions" data-layers-frame-menu={gid}
              className="hidden group-hover/grp:grid group-focus-within/grp:grid shrink-0"
              onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ frame, x: r.left, y: r.bottom }); }}>
              <EllipsisVertical size={14} />
            </Button>
          )}
        </div>
        {!isCollapsed && (items.length > 0 || kids.length > 0) && (
          // Nesting guide rail the child rows hang from.
          <div className="relative">
            <span aria-hidden className="absolute top-0 bottom-1 w-px bg-[var(--color-line)]" style={{ left: depth * 14 + 18 }} />
            {items.map((t) => renderTile(t, depth + 1, items))}
            {kids.map((k) => renderFrameGroup(k, depth + 1, groupByMachine))}
          </div>
        )}
      </div>
    );
  };

  /** A section of its own (Pinned, a date, a status): a quiet heading that folds. */
  const section = (key: string, label: string, list: ModelTile[], attr: Record<string, string> = {}) => {
    const folded = collapsed.has(`section:${key}`);
    return (
      <section key={key} aria-label={label || "Tiles"} className="mt-2 first:mt-1" {...attr}>
        {label && (
          <button type="button" onClick={() => toggleGroup(`section:${key}`)} aria-expanded={!folded}
            className={`group/sec flex w-full items-center gap-1 h-7 pl-5 pr-3 ${LABEL} transition-colors duration-150 hover:text-[var(--color-fg)]`}>
            <span>{label}</span>
            {/* Open or folded, it says it folds: quiet until the heading is pointed at. */}
            {folded ? <ChevronRight size={11} /> : <ChevronDown size={11} className="opacity-40 transition-opacity duration-150 group-hover/sec:opacity-100" />}
            <span className={`ml-auto ${COUNT}`}>{list.length}</span>
          </button>
        )}
        {!folded && list.map((t) => renderTile(t, 0))}
      </section>
    );
  };

  const groupByMachine = prefs.groupBy === "machine" && machineGroups.length > 1;
  // Loose: in no frame, or in one that is gone. Each such frame id once, or its tiles repeat.
  const goneFrames = new Set(tiles.flatMap((t) => (t.frameId && !frames.some((f) => f.id === t.frameId) ? [t.frameId] : [])));
  const looseTiles = view.tree ? (view.byFrame.get(null) ?? []).concat([...goneFrames].flatMap((id) => view.byFrame.get(id) ?? [])) : [];
  const nothing = view.pinned.length === 0 && (view.tree ? ![...view.byFrame.values()].some((l) => l.length) : view.buckets.length === 0);
  /** Top frames by the folder they run in, the workspace's first: its own, or the workspace's. */
  const projectsOf = (list: LayerFrame[]) => {
    const by = new Map<string, LayerFrame[]>();
    for (const f of list) {
      if (view.filtering && !hasShown(f.id)) continue;
      const key = f.path ?? folder ?? "";
      by.set(key, [...(by.get(key) ?? []), f]);
    }
    const name = (dir: string) => (dir === (folder ?? "") ? title : dir.split(/[\\/]/).filter(Boolean).pop() ?? dir);
    return [...by.entries()].sort(([a], [b]) => Number(b === (folder ?? "")) - Number(a === (folder ?? ""))).map(([dir, frames]) => ({ folder: dir, name: name(dir), frames }));
  };
  const machineChoices = machineGroups.filter((g) => g.key === "local" || g.frames.length > 0 || g.machine);
  // By machine: the computers something here runs on (this one always, unless filtered out).
  const shownMachines = machineGroups.filter((g) => (g.key === "local" && !view.filtering) || g.frames.some((f) => !view.filtering || hasShown(f.id)));

  return (
    // A sheet set in from the window's edges, its corners round, as the Appearance panel is.
    <aside className="hm-layers relative m-2 h-[calc(100%-1rem)] shrink-0 flex flex-row bg-[var(--color-bg2)] border border-[var(--color-line)] rounded-sheet shadow-[var(--hm-shadow-2)] overflow-hidden" style={{ width }} aria-label="Layers"
      // What a row or a frame takes stops there: over anything else, and outside, it lands nowhere.
      onDragOver={(e) => { if (e.dataTransfer.types.includes(TILE_DRAG)) aim(null); }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) aim(null); }}>
      {/* The rail picks what the panel shows; what opens elsewhere sits at its foot. */}
      <nav aria-label="Panel" className="w-11 shrink-0 flex flex-col items-center gap-1 py-2.5 border-r border-[var(--color-line)]">
        <RailButton label="Tiles" pane="tiles" active={pane} onPick={pickPane} icon={<LayoutList />} badge={needsYou} />
        <RailButton label="Recents" pane="recents" active={pane} onPick={pickPane} icon={<History />} />
        <RailButton label="Machines" pane="machines" active={pane} onPick={pickPane} icon={<Server />} />
        <span className="flex-1" />
        <RailButton label="Plugins" onPick={() => window.dispatchEvent(new CustomEvent("hivemind:open-settings", { detail: { page: "plugins" } }))} icon={<Blocks />} />
        <RailButton label="Settings" onPick={() => window.dispatchEvent(new CustomEvent("hivemind:open-settings", { detail: {} }))} icon={<Settings />} />
      </nav>
      {/* Two fingers sideways: the previous / next workspace, scrolled natively (layers-swipe). */}
      <WorkspaceStrip workspaces={projects} here={layoutKey} open={openWorkspace}>
      <div className="flex-1 min-w-0 flex flex-col" data-layers-column>
      {/* Whose it is (and every other workspace, in its menu) and its two quick tools, then the pane. */}
      <header className="flex items-center gap-1 pl-[14px] pr-2 h-12 shrink-0">
        <PanelMenu title={title} workspaces={projects} here={layoutKey} onHide={() => setHidden(true)} agents={agents} sleepActions={sleepActions}
          onRemoved={(repo) => setProjects((list) => list.filter((w) => w.repo !== repo))} />
        <span className="ml-auto" />
        <Button variant="ghost" size="icon-xs" aria-label="Search tiles" title="Search tiles" aria-pressed={searching} data-layers-search-toggle
          onClick={() => { setSearching((x) => !x); setQuery(""); }}><Search size={ICON} className="size-4" /></Button>
        <Button variant="ghost" size="icon-xs" className="relative" data-layers-bell onClick={nextNeedsYou}
          aria-label={needsYou ? `${needsYou} need you: go to the next` : "Nothing needs you"} title={needsYou ? `${needsYou} need you: go to the next` : "Nothing needs you"}>
          <Bell size={ICON} className="size-4" />
          {needsYou > 0 && <span aria-hidden className="absolute -right-1 -top-1 grid min-w-3.5 h-3.5 place-items-center rounded-full px-0.5 text-chip font-semibold tabular-nums leading-none text-[var(--color-bg)]" style={{ background: "var(--color-warn)" }}>{needsYou}</span>}
        </Button>
        <Button variant="ghost" size="icon-xs" aria-label="Hide panel" title={`Hide panel (${actionKey("toggle-layers")})`} data-layers-close onClick={() => setHidden(true)}>
          <PanelLeftClose size={ICON} className="size-4" />
        </Button>
      </header>
      {searching && (
        <div className="px-2 pb-1.5">
          <Input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search tiles" aria-label="Search tiles" data-layers-search
            onKeyDown={(e) => { if (e.key === "Escape") { setSearching(false); setQuery(""); } e.stopPropagation(); }} size="sm" />
        </div>
      )}
      {pane === "tiles" && (
      <nav aria-label="Start" className="shrink-0 pb-2">
        <NewAgentRow />
        <ActionRow icon={<FolderPlus size={ICON} />} label="New project" data="project" onClick={() => window.dispatchEvent(new CustomEvent("hivemind:add-project"))} />
        <ActionRow icon={<AddWidget size={ICON} />} label="Add a tool or widget" data="add" onClick={() => openAdd()} />
      </nav>
      )}

      {/* Pinned stays in reach while the list scrolls; many pins scroll on their own. */}
      {pane === "tiles" && view.pinned.length > 0 && (
      <div className="shrink-0 max-h-[33%] overflow-y-auto overscroll-y-contain text-row" data-layers-pinned-pane>
        {section("pinned", "Pinned", view.pinned, { "data-layers-pinned": "" })}
      </div>
      )}
      {pane === "tiles" && (
      <div className="flex-1 overflow-y-auto overscroll-y-contain pb-2 text-row" data-layers-pane="tiles">
        {tiles.length > 0 && nothing && (
          <div className="px-4 py-3 text-label text-[var(--color-fg3)]" data-layers-nothing>
            Nothing matches.{" "}
            <button type="button" className="underline hover:text-[var(--color-fg)]" onClick={() => { patchSettings("views.layers", { ...DEFAULT_LAYERS_PREFS, recentsBy: prefs.recentsBy, lines: prefs.lines }); setHideAsleep(false); setQuery(""); }}>Show everything</button>
          </div>
        )}
        <div className={`sticky top-0 z-10 bg-[var(--color-bg2)] mt-1 flex h-7 items-center pl-5 pr-2 ${LABEL}`} data-layers-list-heading>
          <span>{view.tree && !groupByMachine ? "Projects" : "Tiles"}</span>
          <span className="ml-auto"><ViewMenu prefs={prefs} setPref={setPref} machines={machineChoices} hideAsleep={hideAsleep} setHideAsleep={setHideAsleep}
            onFoldAll={view.tree && frames.length > 0 ? foldAll : undefined} /></span>
        </div>
        {tiles.length === 0 && frames.length === 0 && <div className={`pl-5 pr-3 py-1.5 ${LABEL} font-normal`} data-layers-empty>Nothing open yet: start an agent, or open a project.</div>}
        {view.tree ? (
          groupByMachine
            ? shownMachines.map((g) => (
              <section key={g.key} aria-label={g.label} data-machine-group={g.key === "local" ? "local" : g.label} className={g.key === "local" ? "" : "mt-3 border-t border-[var(--color-line)] pt-1"}>
                {/* One computer only: no heading to say which. */}
                {shownMachines.length > 1 && <MachineHeader group={g} used needsYou={g.frames.reduce((n, f) => n + needsYouIn(f.id), 0)} />}
                {g.frames.map((f) => renderFrameGroup(f, 0, true))}
              </section>
            ))
            : (
              // A project is a folder: frames are groups in the one they run in (their own, or the
              // workspace's). One folder needs no heading to say which.
              // Several are set apart as machines are: a rule, then the name as a heading, not a row,
              // unless its one frame already bears that name.
              projectsOf(topFrames).map((p, i, all) => (
                <section key={p.folder} aria-label={p.name} data-layers-project={p.name} className={all.length > 1 && i > 0 ? "mt-3 border-t border-[var(--color-line)] pt-1" : ""}>
                  {all.length > 1 && (p.frames.length > 1 || p.frames[0]?.title !== p.name) && (
                    <div className={`flex h-7 items-center pl-5 pr-3 ${i > 0 ? "mt-1" : ""} ${LABEL}`} data-layers-project-name>
                      <span className="truncate">{p.name}</span>
                    </div>
                  )}
                  {p.frames.map((f) => renderFrameGroup(f, 0, false))}
                </section>
              ))
            )
        ) : view.buckets.map((b) => section(b.key, b.label, b.tiles, { "data-layers-bucket": b.key }))}
        {view.snoozed.length > 0 && (
          <section aria-label="Snoozed" data-layers-snoozed className="mt-2">
            <button type="button" onClick={() => toggleGroup("section:snoozed")} aria-expanded={!collapsed.has("section:snoozed")}
              className={`group/sec flex w-full items-center gap-1 h-7 pl-5 pr-3 ${LABEL} transition-colors duration-150 hover:text-[var(--color-fg)]`}>
              <span>Snoozed</span>
              {collapsed.has("section:snoozed") ? <ChevronRight size={11} /> : <ChevronDown size={11} className="opacity-40 transition-opacity duration-150 group-hover/sec:opacity-100" />}
              <span className={`ml-auto ${COUNT}`}>{view.snoozed.length}</span>
            </button>
            {!collapsed.has("section:snoozed") && view.snoozed.map((t) => (
              <TileRow key={t.id} t={t} depth={0} selected={t.id === selectedTileId} actions={rowActions} lines={prefs.lines} until={`until ${timeOf(t.snoozedUntil!, now)}`} asleep={asleep.has(t.id)} failed={failed.has(t.id)} picked={picked.has(t.id)} picking={picked.size > 0} />
            ))}
          </section>
        )}
        {looseTiles.length > 0 && (
          <div className="mt-1.5">
            <div className="group/loose flex items-center gap-2 h-8 pr-2 mx-2 pl-[26px]" data-layers-loose>
              <span className="flex-1 flex items-center gap-2.5 min-w-0 text-row font-medium text-[var(--color-fg)]">
                <FolderOpen size={ICON} className="shrink-0 text-[var(--color-fg2)]" />
                <span className="truncate">Canvas</span>
                <span className={`ml-auto ${COUNT} group-hover/loose:hidden group-focus-within/loose:hidden`}>{looseTiles.length}</span>
                {tileActions && (
                  <button type="button" data-layers-close-loose onClick={() => setClosingLoose(true)}
                    className="ml-auto hidden group-hover/loose:block group-focus-within/loose:block focus-visible:block rounded-md px-1.5 py-0.5 text-label font-medium text-[var(--color-fg2)] hover:bg-[var(--surface-3)] hover:text-[var(--color-fg)]">
                    Close all
                  </button>
                )}
              </span>
            </div>
            {looseTiles.map((t) => renderTile(t, 1, looseTiles))}
          </div>
        )}
        {view.hiddenAsleep > 0 && (
          <button type="button" data-layers-asleep-hidden title="Show asleep agents" onClick={() => setHideAsleep(false)}
            className="mt-1.5 flex h-7 w-full items-center pl-5 pr-3 text-label text-[var(--color-fg3)] transition-colors duration-150 hover:text-[var(--color-fg)]">
            {view.hiddenAsleep} asleep hidden
          </button>
        )}
      </div>
      )}
      {pane === "tiles" && picked.size > 0 && (() => {
        const ids = inOrder(picked);
        const list = ids.map((id) => modelTiles.find((t) => t.id === id)).filter((t): t is ModelTile => !!t);
        const allPinned = list.every((t) => pinnedSet.has(t.id));
        const awake = list.filter((t) => t.kind === AGENT_TILE_KIND && !asleep.has(t.id)).map((t) => t.id);
        const sleeping = list.filter((t) => t.kind === AGENT_TILE_KIND && asleep.has(t.id)).map((t) => t.id);
        const n = list.length;
        const tiles = (k: number) => `${k} ${k === 1 ? "tile" : "tiles"}`;
        const act = (label: string, fn: () => void) => { fn(); setMoved(label); };
        return (
          <div role="toolbar" aria-label="Picked tiles" data-layers-picked {...({ focusgroup: "toolbar wrap" } as object)}
            onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setPicked(new Set()); } }}
            className="shrink-0 flex items-center gap-0.5 h-11 pl-4 pr-2 border-t border-[var(--color-line)] bg-[var(--color-bg2)]">
            <span className="flex-1 min-w-0 truncate text-label font-medium text-[var(--color-fg)]" data-layers-picked-count>{n} selected</span>
            <Button variant="ghost" size="icon-xs" data-layers-picked-pin title={allPinned ? "Unpin" : "Pin"} aria-label={allPinned ? "Unpin" : "Pin"}
              onClick={() => act(`${tiles(n)} ${allPinned ? "unpinned" : "pinned"}`, () => setMine((m) => ({ ...m, pinned: allPinned ? m.pinned.filter((x) => !picked.has(x)) : [...m.pinned, ...ids.filter((x) => !m.pinned.includes(x))] })))}>
              {allPinned ? <PinOff size={ICON} className="size-4" /> : <Pin size={ICON} className="size-4" />}
            </Button>
            <Button variant="ghost" size="icon-xs" data-layers-picked-read title="Mark as read" aria-label="Mark as read"
              onClick={() => act(`${tiles(n)} marked as read`, () => { const at = Date.now(); setMine((m) => ({ ...m, seen: { ...m.seen, ...Object.fromEntries(ids.map((x) => [x, at])) } })); })}>
              <MailOpen size={ICON} className="size-4" />
            </Button>
            {sleepActions && awake.length > 0 && (
              <Button variant="ghost" size="icon-xs" data-layers-picked-sleep title="Put to sleep" aria-label="Put to sleep" onClick={() => void sleepActions.sleep(awake)}>
                <Moon size={ICON} className="size-4" />
              </Button>
            )}
            {sleepActions && sleeping.length > 0 && (
              <Button variant="ghost" size="icon-xs" data-layers-picked-resume title="Resume" aria-label="Resume" onClick={() => void sleepActions.wake(sleeping)}>
                <Play size={ICON} className="size-4" />
              </Button>
            )}
            {tileActions && (
              <Button variant="ghost-destructive" size="icon-xs" data-layers-picked-close title={`Close ${tiles(n)}`} aria-label={`Close ${tiles(n)}`} onClick={() => setClosing(ids)}>
                <Trash size={ICON} className="size-4" />
              </Button>
            )}
            <span role="separator" aria-orientation="vertical" className="mx-1 h-4 border-l border-[var(--color-line)]" />
            <Button variant="ghost" size="icon-xs" data-layers-picked-clear title="Clear selection (Esc)" aria-label="Clear selection" onClick={() => setPicked(new Set())}>
              <X size={ICON} className="size-4" />
            </Button>
          </div>
        );
      })()}
      {pane === "recents" && (
      <div className="flex-1 overflow-y-auto overscroll-y-contain pb-2 text-row" data-layers-pane="recents">
        <div className={`flex h-7 items-center pl-5 pr-2 ${LABEL}`}>
          <span>Recents</span>
          <span className="ml-auto"><RecentsByMenu value={prefs.recentsBy} onChange={(v) => setPref("recentsBy", v)} /></span>
        </div>
        {recentList.length === 0 && <div className={`pl-5 pr-3 py-1.5 ${LABEL} font-normal`}>No past sessions in this workspace's folders yet.</div>}
        {onResume && recentList.map((g) => {
          const folded = collapsed.has(`recents:${g.key}`);
          return (
            <section key={g.key} aria-label={g.label || "Recents"} data-layers-recents={g.key} className={g.label ? "mt-1.5" : ""}>
              {g.label && (
                <button type="button" onClick={() => toggleGroup(`recents:${g.key}`)} aria-expanded={!folded} data-layers-recents-group={g.key}
                  className="group/sec flex w-[calc(100%-1rem)] min-w-0 h-8 items-center gap-2.5 mx-2 pl-3 pr-2 rounded-lg text-left text-row font-medium text-[var(--color-fg)] transition-colors duration-150 hover:bg-[var(--surface-3)]">
                  <span aria-hidden className="size-4 shrink-0 grid place-items-center text-[var(--color-fg2)]">
                    {prefs.recentsBy === "agent" ? <AgentIcon id={g.key} size={ICON - 1} /> : prefs.recentsBy === "project" ? <Folder size={ICON} /> : <History size={ICON} />}
                  </span>
                  <span className="flex-1 truncate">{g.label}</span>
                  {folded ? <ChevronRight size={12} className="shrink-0 text-[var(--color-fg2)]" /> : <ChevronDown size={12} className="shrink-0 text-[var(--color-fg2)] opacity-0 transition-opacity duration-150 group-hover/sec:opacity-100" />}
                  <span className={`shrink-0 ${COUNT}`}>{g.rows.length + g.more}</span>
                </button>
              )}
              {!folded && g.rows.map((r) => (
                <button key={`${r.agent}:${r.id}`} type="button" data-layers-recent={r.id}
                  onClick={() => onResume(r.agent, frames.find((f) => f.path === r.folder)?.id ?? null, r.id)}
                  title={`Resume ${agentById(r.agent)?.label ?? r.agent}${r.prompt ? `: ${r.prompt}` : ""}`}
                  className="flex w-[calc(100%-1rem)] min-w-0 h-8 items-center gap-2.5 mx-2 pr-2 rounded-lg text-left text-row text-[var(--color-fg)] transition-colors duration-150 hover:bg-[var(--surface-3)]"
                  style={{ paddingLeft: g.label ? 26 : 12 }}>
                  {/* Grouped by agent, the heading carries the logo; a row repeats it only when it says something. */}
                  {prefs.recentsBy !== "agent" && <span aria-hidden className="size-4 shrink-0 grid place-items-center text-[var(--color-fg2)]"><AgentIcon id={r.agent} size={ICON - 1} /></span>}
                  <span className="flex-1 truncate">{r.prompt?.split("\n")[0] || `${agentById(r.agent)?.label ?? r.agent} session`}</span>
                  <span className={`shrink-0 ${COUNT}`}>{ago(r.updated ?? null, now)}</span>
                </button>
              ))}
              {!folded && g.more > 0 && (
                <button type="button" onClick={() => setRecentLimits((m) => ({ ...m, [g.key]: (m[g.key] ?? 5) + 10 }))} data-layers-recents-more={g.key}
                  className={`flex h-7 items-center mx-2 pr-2 rounded-lg ${LABEL} hover:text-[var(--color-fg)]`} style={{ paddingLeft: g.label ? 26 : 12 }}>
                  Show {Math.min(10, g.more)} more
                </button>
              )}
            </section>
          );
        })}
      </div>
      )}
      {pane === "machines" && (
      <div className="flex-1 overflow-y-auto overscroll-y-contain pb-2 text-row" data-layers-pane="machines">
        <nav aria-label="Start" className="pb-2">
          <ActionRow primary icon={<Server size={ICON} />} label="New machine" data="machine" onClick={() => openMachines({ kind: "add" })} />
          <ActionRow icon={<Settings2 size={ICON} />} label="Manage machines…" data="manage-machines" onClick={() => openMachines({ kind: "manage" })} />
        </nav>
        <div className={`mt-2 flex h-7 items-center pl-5 pr-3 ${LABEL}`}>Machines</div>
        {machineGroups.map((g) => (
          <section key={g.key} aria-label={g.label} data-machine-group={g.key === "local" ? "local" : g.label}>
            <MachineHeader group={g} used={false} needsYou={g.frames.reduce((n, f) => n + needsYouIn(f.id), 0)} />
          </section>
        ))}
      </div>
      )}
      </div>
      </WorkspaceStrip>
      {/* Right-edge resize grip. */}
      <div onPointerDown={startResize} className="absolute top-0 right-0 h-full w-1 cursor-col-resize hover:bg-[var(--color-brand)] active:bg-[var(--color-brand)] opacity-0 hover:opacity-60" title="Drag to resize" aria-hidden />
      {menu && frameActions && (
        <FrameMenu frame={menu.frame} at={{ x: menu.x, y: menu.y }} actions={frameActions} arrange={canvas} onClose={() => setMenu(null)}
          onRename={() => setRenaming({ id: menu.frame.id, draft: menu.frame.title })} />
      )}
      <span role="status" className="sr-only" data-layers-moved>{moved}</span>
      {tileMenu && (
        <TileRailMenu tile={tileMenu.tile} x={tileMenu.x} y={tileMenu.y} pinned={pinnedSet.has(tileMenu.tile.id)}
          onPin={() => togglePin(tileMenu.tile.id)}
          onUnread={tileMenu.tile.activity !== null ? (on) => setSeen(tileMenu.tile.id, on ? tileMenu.tile.activity! - 1 : Date.now()) : undefined}
          onSnooze={(until) => setSnooze(tileMenu.tile.id, until)}
          {...movesOf(tileMenu.tile.id)}
          onCloseTile={tileActions ? (id) => tileActions.onClose(id) : undefined}
          onRequestRename={tileActions ? (id, draft) => setRenamingTile({ id, draft }) : undefined}
          {...(sleepActions && tileMenu.tile.kind === AGENT_TILE_KIND
            ? asleep.has(tileMenu.tile.id) ? { onWake: () => void sleepActions.wake(tileMenu.tile.id) } : { onSleep: () => void sleepActions.sleep(tileMenu.tile.id) }
            : {})}
          close={() => setTileMenu(null)} />
      )}
      <Dialog open={closingLoose} onOpenChange={setClosingLoose}>
        <DialogContent className="sm:max-w-[420px]" data-layers-close-loose-confirm>
          <DialogTitle>Close {looseTiles.length} {looseTiles.length === 1 ? "tile" : "tiles"} on the canvas?</DialogTitle>
          <DialogDescription>The ones in no frame. Their agents and shells end; frames and what is in them stay.</DialogDescription>
          <DialogFooter>
            <Button variant="ghost" autoFocus onClick={() => setClosingLoose(false)}>Cancel</Button>
            <Button variant="destructive" onClick={() => { setClosingLoose(false); for (const t of looseTiles) tileActions?.onClose(t.id); }}>Close {looseTiles.length}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!!closing} onOpenChange={(o) => { if (!o) setClosing(null); }}>
        <DialogContent className="sm:max-w-[420px]" data-layers-close-picked-confirm>
          <DialogTitle>{closing?.length === 1 ? `Close ${modelTiles.find((t) => t.id === closing[0])?.name ?? "this tile"}?` : `Close ${closing?.length ?? 0} tiles?`}</DialogTitle>
          <DialogDescription>{closing?.length === 1 ? "Its agent or shell ends." : "Their agents and shells end."}</DialogDescription>
          <DialogFooter>
            <Button variant="ghost" autoFocus onClick={() => setClosing(null)}>Cancel</Button>
            <Button variant="destructive" data-layers-close-picked onClick={() => {
              const ids = closing ?? [];
              setClosing(null);
              setPicked(new Set());
              for (const id of ids) tileActions?.onClose(id);
              setMoved(`${ids.length} ${ids.length === 1 ? "tile" : "tiles"} closed`);
            }}>{closing?.length === 1 ? "Close" : `Close ${closing?.length ?? 0}`}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {card && <HoverCard tile={card.tile} top={card.top} left={card.left} now={now} frame={frames.find((f) => f.id === card.tile.frameId)} agent={agentLabel(card.tile)} failed={failed.has(card.tile.id)} />}
    </aside>
  );
});

/** One thing to start, named: the same row as a tile's, so the panel reads as one list. */
/** A row that starts something. The first one leads; the rest are quieter until pointed at. A key
 *  shows as a keycap on the row under the pointer or focus. */
function ActionRow({ icon, label, hint, data, primary, onClick }: { icon: ReactNode; label: string; hint?: string; data: string; primary?: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} data-layers-action={data}
      className={`group/act flex w-[calc(100%-1rem)] min-w-0 h-8 items-center gap-2.5 mx-2 pl-3 pr-1.5 rounded-lg text-left text-row transition-colors duration-150 hover:bg-[var(--surface-3)] hover:text-[var(--color-fg)] outline-none focus-visible:bg-[var(--surface-3)] focus-visible:text-[var(--color-fg)] ${primary ? "font-medium text-[var(--color-fg)]" : "text-[var(--color-fg2)]"}`}>
      <span aria-hidden className={`size-4 shrink-0 grid place-items-center ${primary ? "text-[var(--color-fg)]" : ""}`}>{icon}</span>
      <span className="flex-1 truncate">{label}</span>
      {hint && (
        <kbd aria-hidden className="grid min-w-[18px] h-[18px] place-items-center rounded-keycap px-1 font-sans text-count leading-none tabular-nums text-[var(--color-fg2)] shadow-[inset_0_0_0_1px_var(--color-line2)] opacity-0 transition-opacity duration-150 group-hover/act:opacity-100 group-focus-visible/act:opacity-100">
          {hint}
        </kbd>
      )}
    </button>
  );
}

/** New agent: which one, from the agents installed here; the default (key 2) first. With none
 *  installed it opens Settings ▸ Agents, where one is got. */
function NewAgentRow() {
  const [open, setOpen] = useState(false);
  const { ordered, first } = useReadyAgents();
  const getOne = getAnAgent;
  // Where the 2 key puts one: the selected frame, else the one asked for.
  const start = (agent: string) => window.dispatchEvent(new CustomEvent("hivemind:spawn-agent", { detail: { agent } }));
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <div className="relative">
        <ActionRow primary icon={<SquarePen size={ICON} />} label="New agent" hint="2" data="agent"
          onClick={() => (ordered.length ? setOpen(true) : getOne())} />
        <DropdownMenuTrigger asChild><span aria-hidden className="absolute bottom-0 left-4 size-0" /></DropdownMenuTrigger>
      </div>
      <DropdownMenuContent align="start" sideOffset={2} className="w-[220px]" data-layers-new-agent>
        {ordered.map((a) => (
          <DropdownMenuItem key={a.id} onSelect={() => start(a.id)} data-layers-new-agent-choice={a.id}>
            <AgentIcon id={a.id} size={ICON} />{a.label}
            {a.id === first && <DropdownMenuShortcut>2</DropdownMenuShortcut>}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={getOne}><Blocks />Get more agents…</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

type Pane = "tiles" | "recents" | "machines";

const RECENTS_BY: Array<[LayersPrefs["recentsBy"], string]> = [["agent", "Agent"], ["project", "Project"], ["date", "Date"], ["none", "None"]];

/** How Recents groups its sessions, as its heading says it: "By agent ⌄". */
function RecentsByMenu({ value, onChange }: { value: LayersPrefs["recentsBy"]; onChange: (v: LayersPrefs["recentsBy"]) => void }) {
  const label = value === "none" ? "Not grouped" : `By ${RECENTS_BY.find(([k]) => k === value)![1].toLowerCase()}`;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" data-layers-recents-by className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-count text-[var(--color-fg2)] transition-colors duration-150 hover:bg-[var(--surface-3)] hover:text-[var(--color-fg)]">
          {label}<ChevronDown size={12} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[170px]">
        <DropdownMenuLabel>Group by</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={value} onValueChange={(v) => onChange(v as LayersPrefs["recentsBy"])}>
          {RECENTS_BY.map(([k, text]) => <DropdownMenuRadioItem key={k} value={k} data-layers-recents-choice={k}>{text}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A rail button: picks a pane (it shows which is open), or opens something elsewhere. */
function RailButton({ label, icon, pane, active, onPick, badge = 0 }: { label: string; icon: ReactNode; pane?: Pane; active?: Pane; onPick: (p: Pane) => void; badge?: number }) {
  const on = !!pane && pane === active;
  return (
    <button type="button" aria-label={label} title={label} aria-current={on ? "page" : undefined} data-layers-rail={pane ?? label.toLowerCase()}
      onClick={() => onPick(pane ?? "tiles")}
      className={`relative grid size-8 place-items-center rounded-lg transition-colors duration-150 [&_svg]:size-[18px] [&_svg]:stroke-[1.5] ${on ? "bg-[var(--surface-4)] text-[var(--color-fg)]" : "text-[var(--color-fg2)] hover:bg-[var(--surface-3)] hover:text-[var(--color-fg)]"}`}>
      {icon}
      {badge > 0 && <span aria-hidden className="absolute right-1 top-1 size-2 rounded-full ring-2 ring-[var(--color-bg2)]" style={{ background: "var(--color-warn)" }} />}
    </button>
  );
}

/** The panel's title: this workspace, every other one to switch to, and the panel itself. */
function PanelMenu({ title, workspaces, here, onHide, onRemoved, agents, sleepActions }: { title: string; workspaces: WorkspaceSummary[]; here: string | null; onHide: () => void; onRemoved: (repo: string) => void; agents: { awake: number; asleep: number }; sleepActions?: SleepActions }) {
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState<WorkspaceSummary | null>(null);
  const ask = (w: WorkspaceSummary) => { setOpen(false); setRemoving(w); };
  // The row opens its workspace on any click it receives, so the button keeps its own.
  const own = (e: { stopPropagation(): void; preventDefault(): void }) => { e.stopPropagation(); e.preventDefault(); };
  return (
    <>
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <span className="relative inline-flex min-w-0">
        <button type="button" onClick={() => setOpen(true)} aria-expanded={open} data-layers-title
          className="flex min-w-0 items-center gap-1 rounded-md px-1.5 py-1 text-title font-semibold tracking-[-0.014em] text-[var(--color-fg)] transition-colors duration-150 hover:bg-[var(--surface-3)]">
          <span className="truncate">{title}</span>
          <ChevronDown size={14} className="shrink-0 text-[var(--color-fg3)]" />
        </button>
        <DropdownMenuTrigger asChild><span aria-hidden className="absolute bottom-0 left-0 size-0" /></DropdownMenuTrigger>
      </span>
      <DropdownMenuContent align="start" className="w-[250px]" data-layers-workspaces>
        {workspaces.length > 1 && (
          <>
            <DropdownMenuLabel>Workspaces</DropdownMenuLabel>
            {workspaces.map((w) => {
              const isHere = w.repo === here;
              return (
                <DropdownMenuItem key={w.repo} disabled={isHere} data-layers-workspace={w.title} className="group/ws"
                  onSelect={() => window.dispatchEvent(new CustomEvent("hivemind:open-workspace", { detail: { repo: w.repo } }))}
                  onKeyDown={(e) => { if (!isHere && (e.key === "Delete" || e.key === "Backspace")) { own(e); ask(w); } }}>
                  {isHere ? <FolderOpen /> : <Folder />}
                  <span className="flex-1 truncate">{w.title}</span>
                  {w.needsYou > 0 && <span className="shrink-0 text-chip font-medium leading-none px-1.5 py-[3px] rounded-full" style={pillStyle("needs")}>{w.needsYou} need you</span>}
                  <span className={`shrink-0 ${COUNT} ${isHere ? "" : "group-data-[highlighted]/ws:hidden"}`}>{isHere ? "here" : w.tiles}</span>
                  {!isHere && (
                    <button type="button" aria-label={`Remove ${w.title} from this computer`} title="Remove from this computer" data-layers-workspace-remove
                      className="-my-1 -mr-1 hidden size-6 shrink-0 place-items-center rounded text-[var(--color-fg3)] hover:bg-[var(--surface-4)] hover:text-[var(--color-fg)] group-data-[highlighted]/ws:grid"
                      onPointerDown={own} onPointerUp={own} onClick={(e) => { own(e); ask(w); }}>
                      <X size={14} />
                    </button>
                  )}
                </DropdownMenuItem>
              );
            })}
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem onSelect={() => window.dispatchEvent(new CustomEvent("hivemind:open-folder"))}><FolderOpen />Open a folder…</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => window.dispatchEvent(new CustomEvent("hivemind:open-recent"))}><History />Recent folders…</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => window.dispatchEvent(new CustomEvent("hivemind:open-recent", { detail: { join: true } }))} data-layers-join><LogIn />Join a shared workspace…</DropdownMenuItem>
        <DropdownMenuSeparator />
        {sleepActions && (agents.awake > 0 || agents.asleep > 0) && (
          <>
            {agents.awake > 0 && <DropdownMenuItem onSelect={() => void sleepActions.sleep()} data-layers-sleep-all><Moon />Put agents to sleep</DropdownMenuItem>}
            {agents.asleep > 0 && <DropdownMenuItem onSelect={() => void sleepActions.wake()} data-layers-resume-all><Play />Resume sleeping agents</DropdownMenuItem>}
            <DropdownMenuSeparator />
          </>
        )}
        <ViewChoices />
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onHide} data-layers-hide><PanelLeftClose />Hide panel<DropdownMenuShortcut>{actionKey("toggle-layers")}</DropdownMenuShortcut></DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    <RemoveWorkspaceDialog workspace={removing} onClose={(removed) => { if (removed && removing) onRemoved(removing.repo); setRemoving(null); }} />
    </>
  );
}

/** Removing a workspace from this computer deletes its board here; its folder and files stay. */
function RemoveWorkspaceDialog({ workspace, onClose }: { workspace: WorkspaceSummary | null; onClose: (removed: boolean) => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setError(null); setBusy(false); }, [workspace]);
  const remove = () => {
    if (!workspace) return;
    setBusy(true);
    window.hive.removeWorkspace(workspace.repo).then(() => onClose(true), (e: unknown) => {
      setBusy(false);
      setError((e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
    });
  };
  const tiles = workspace?.tiles ?? 0;
  return (
    <Dialog open={!!workspace} onOpenChange={(o) => { if (!o) onClose(false); }}>
      <DialogContent className="sm:max-w-[440px]" data-remove-workspace>
        <DialogTitle>Remove “{workspace?.title}” from this computer?</DialogTitle>
        <DialogDescription>
          Its board here is deleted{tiles ? `, with its ${tiles === 1 ? "tile" : `${tiles} tiles`} and their notes` : ""}. The folder <span className="font-mono">{workspace?.repo}</span> and its files stay; opening it again starts a new board.
        </DialogDescription>
        {error && <p className="text-label text-[var(--color-err)]" role="alert" data-remove-workspace-error>{error}</p>}
        <DialogFooter>
          <Button variant="ghost" autoFocus onClick={() => onClose(false)}>Cancel</Button>
          <Button variant="destructive" disabled={busy} data-remove-workspace-confirm onClick={remove}>Remove</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Which view draws the workspace, here as well as in the toolbar: a view may hide the toolbar. */
function ViewChoices() {
  const views = useViews();
  const current = resolveViewId(useViewMode());
  return (
    <>
      <DropdownMenuLabel>Show as</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={current ?? undefined} onValueChange={(id) => setViewMode(id)}>
        {views.map((v) => <DropdownMenuRadioItem key={v.id} value={v.id} data-layers-show-as={v.id}>{v.label}</DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
    </>
  );
}

/** The panel's View menu: which tiles (status, last activity, machines), grouped and ordered how,
 *  and which rows say more under their names. */
function ViewMenu({ prefs, setPref, machines, hideAsleep, setHideAsleep, onFoldAll }: {
  prefs: LayersPrefs; setPref: (k: keyof LayersPrefs, v: unknown) => void; machines: MachineGroup[]; hideAsleep: boolean; setHideAsleep: (on: boolean) => void;
  /** Fold every group in the list, or open every one; absent where the list has no groups. */
  onFoldAll?: (fold: boolean) => void;
}) {
  const radio = <K extends "status" | "activity" | "groupBy" | "sortBy" | "lines">(key: K, label: string) => (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger data-layers-view={key}>
        <span className="flex-1">{label}</span>
        <span className="text-count text-[var(--color-fg2)]">{choiceLabel(key, prefs[key])}</span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-[170px]">
        <DropdownMenuRadioGroup value={prefs[key]} onValueChange={(v) => setPref(key, v)}>
          {VIEW_CHOICES[key].map(([id, text]) => <DropdownMenuRadioItem key={id} value={id} data-layers-choice={`${key}:${id}`}>{text}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
  const chosen = prefs.machines;
  const toggleMachine = (key: string) => setPref("machines", chosen.includes(key) ? chosen.filter((m) => m !== key) : [...chosen, key]);
  // The tiles' choices only: how Recents groups is its own menu's, and a reset here keeps it.
  const tilesDefault = { ...DEFAULT_LAYERS_PREFS, recentsBy: prefs.recentsBy };
  const altered = hideAsleep || JSON.stringify(prefs) !== JSON.stringify(tilesDefault);
  const filtered = hideAsleep || prefs.status !== "all" || prefs.activity !== "all" || prefs.machines.length > 0;
  const [open, setOpen] = useState(false);
  // Opened by the button, anchored under it: the app's menus open from code, as the row menus do.
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <span className="relative inline-flex">
        <Button variant="ghost" size="2xs" aria-label="View options" title="What is listed, grouped and ordered how" data-layers-view-menu aria-expanded={open} className="relative" onClick={() => setOpen(true)}>
          {prefs.groupBy === "none" ? "Not grouped" : `By ${choiceLabel("groupBy", prefs.groupBy).toLowerCase()}`}
          {filtered && <span className="text-[var(--color-fg2)]">· filtered</span>}
          <ChevronDown size={11} />
        </Button>
        <DropdownMenuTrigger asChild><span aria-hidden className="absolute bottom-0 right-0 size-0" /></DropdownMenuTrigger>
      </span>
      <DropdownMenuContent align="end" className="w-[220px]">
        {radio("status", "Status")}
        {radio("activity", "Last activity")}
        <DropdownMenuSub>
          <DropdownMenuSubTrigger data-layers-view="machines">
            <span className="flex-1">Machines</span>
            <span className="text-count text-[var(--color-fg2)]">{chosen.length === 0 ? "All" : `${chosen.length} selected`}</span>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-[200px]">
            <DropdownMenuCheckboxItem checked={chosen.length === 0} onCheckedChange={() => setPref("machines", [])} onSelect={(e) => e.preventDefault()} data-layers-machine="all">All machines</DropdownMenuCheckboxItem>
            <DropdownMenuSeparator />
            {machines.map((g) => (
              <DropdownMenuCheckboxItem key={g.key} checked={chosen.includes(g.key)} onCheckedChange={() => toggleMachine(g.key)} onSelect={(e) => e.preventDefault()} data-layers-machine={g.key}>
                <span className="truncate">{g.label}</span>
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuCheckboxItem checked={hideAsleep} onCheckedChange={(on) => setHideAsleep(on === true)} onSelect={(e) => e.preventDefault()} checkSide="end" data-layers-hide-asleep>Hide asleep</DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        {radio("groupBy", "Group by")}
        {radio("sortBy", "Sort by")}
        <DropdownMenuSeparator />
        {radio("lines", "Lines")}
        <DropdownMenuSeparator />
        {onFoldAll && (
          <>
            <DropdownMenuItem onSelect={() => onFoldAll(true)} data-layers-fold-all>Collapse all</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onFoldAll(false)} data-layers-unfold-all>Expand all</DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem disabled={!altered} onSelect={() => { patchSettings("views.layers", tilesDefault); setHideAsleep(false); }} data-layers-reset>Reset to defaults</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** What a row is, on hover: its name, when it last changed, where it runs, and a terminal's whole
 *  line, or the whole of what its agent waits on. */
function HoverCard({ tile, top, left, now, frame, agent, failed }: { tile: ModelTile; top: number; left: number; now: number; frame?: LayerFrame; agent: string; failed: boolean }) {
  const when = ago(tile.activity, now);
  return (
    // `.hm-popover` brings its own 4px padding; the card's spacing is on the inner box.
    <div role="tooltip" data-layers-card className="hm-popover pointer-events-none fixed z-50 w-[256px] animate-in fade-in-0 slide-in-from-left-1 duration-150 ease-out" style={{ top, left }}>
      <div className="px-3 pt-2.5 pb-3">
        <p className="truncate text-row font-semibold leading-5 text-[var(--color-fg)]">{tile.name}</p>
        <p className="mt-1 text-label leading-4 text-[var(--color-fg2)]">{[when, tile.needsYou ? LOOKS.needs.word : statusWord(tile.status, { failed })].filter(Boolean).join(" · ")}</p>
        <div className="mt-3 flex flex-wrap gap-1.5 text-count leading-4 text-[var(--color-fg2)]">
          <span className="rounded-md bg-[var(--color-bg3)] px-2 py-0.5">{agent}</span>
          {frame && <span className="max-w-full truncate rounded-md bg-[var(--color-bg3)] px-2 py-0.5">{frame.title}</span>}
          {frame?.branch && <span className="max-w-full truncate rounded-md bg-[var(--color-bg3)] px-2 py-0.5 font-mono">{frame.branch}</span>}
        </div>
        {isTerminalKind(tile.kind) && <CardLine tileId={tile.id} />}
      </div>
    </div>
  );
}

interface MachineGroup { key: string; label: string; hostId?: string; machine?: MachineInfo; frames: LayerFrame[] }

/** A tile row's menu (its ⋮, or a right-click): pin, rename, close, each with its key while open. */
function TileRailMenu({ tile, x, y, pinned, onPin, onUnread, onSnooze, onMoveUp, onMoveDown, onCloseTile, onRequestRename, onSleep, onWake, close }: {
  tile: ModelTile;
  x: number;
  y: number;
  pinned: boolean;
  onPin: () => void;
  /** Mark it unread (true) or read; absent when nothing it did is known yet. */
  onUnread?: (unread: boolean) => void;
  /** Snooze it until then, or wake it (null). */
  onSnooze: (until: number | null) => void;
  /** One place up or down among the rows beside it, as Alt+↑/↓ does. */
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  onCloseTile?: (id: string) => void;
  onRequestRename?: (id: string, draft: string) => void;
  /** Put its agent to sleep, or wake it: one or the other, on an agent's row. */
  onSleep?: () => void;
  onWake?: () => void;
  close: () => void;
}) {
  const run = (fn?: () => void) => { close(); fn?.(); };
  const unread = isUnread(tile);
  const keys: Record<string, (() => void) | undefined> = {
    p: onPin,
    u: onUnread && (() => onUnread(!unread)),
    r: onRequestRename && (() => onRequestRename(tile.id, tile.name)),
    d: onCloseTile && (() => onCloseTile(tile.id)),
  };
  return (
    <DropdownMenu open onOpenChange={(o) => { if (!o) close(); }}>
      <DropdownMenuTrigger asChild>
        <span aria-hidden style={{ position: "fixed", left: x, top: y, width: 0, height: 0 }} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="bottom" sideOffset={2} className="w-[190px]" data-layers-tile-actions
        onKeyDown={(e) => { const fn = keys[e.key.toLowerCase()]; if (fn && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); run(fn); } }}>
        <DropdownMenuItem onSelect={() => run(onPin)} data-layers-pin>
          <span className="shrink-0 grid place-items-center size-4 text-[var(--color-fg3)]">{pinned ? <PinOff size={13} /> : <Pin size={13} />}</span>
          <span className="truncate">{pinned ? "Unpin" : "Pin"}</span>
          <DropdownMenuShortcut>P</DropdownMenuShortcut>
        </DropdownMenuItem>
        {onUnread && (
          <DropdownMenuItem onSelect={() => run(keys.u)} data-layers-unread>
            <span className="shrink-0 grid place-items-center size-4 text-[var(--color-fg3)]">{unread ? <MailOpen size={13} /> : <Mail size={13} />}</span>
            <span className="truncate">{unread ? "Mark as read" : "Mark as unread"}</span>
            <DropdownMenuShortcut>U</DropdownMenuShortcut>
          </DropdownMenuItem>
        )}
        {tile.snoozedUntil ? (
          <DropdownMenuItem onSelect={() => run(() => onSnooze(null))} data-layers-wake>
            <span className="shrink-0 grid place-items-center size-4 text-[var(--color-fg3)]"><AlarmClockOff size={13} /></span>
            <span className="truncate">Wake now</span>
          </DropdownMenuItem>
        ) : (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger data-layers-snooze>
              <span className="shrink-0 grid place-items-center size-4 text-[var(--color-fg3)]"><AlarmClock size={13} /></span>
              <span className="truncate flex-1">Snooze</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-[180px]">
              {SNOOZES.map(([label, until]) => (
                <DropdownMenuItem key={label} onSelect={() => run(() => onSnooze(until(Date.now())))} data-layers-snooze-choice={label}>{label}</DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}
        {onMoveUp && (
          <DropdownMenuItem onSelect={() => run(onMoveUp)} data-layers-move-up>
            <span className="shrink-0 grid place-items-center size-4 text-[var(--color-fg3)]"><ArrowUp size={13} /></span>
            <span className="truncate">Move up</span>
            <DropdownMenuShortcut>{NUDGE_KEYS[0]}</DropdownMenuShortcut>
          </DropdownMenuItem>
        )}
        {onMoveDown && (
          <DropdownMenuItem onSelect={() => run(onMoveDown)} data-layers-move-down>
            <span className="shrink-0 grid place-items-center size-4 text-[var(--color-fg3)]"><ArrowDown size={13} /></span>
            <span className="truncate">Move down</span>
            <DropdownMenuShortcut>{NUDGE_KEYS[1]}</DropdownMenuShortcut>
          </DropdownMenuItem>
        )}
        {onSleep && (
          <DropdownMenuItem onSelect={() => run(onSleep)} data-layers-sleep>
            <span className="shrink-0 grid place-items-center size-4 text-[var(--color-fg3)]"><Moon size={13} /></span>
            <span className="truncate">Put to sleep</span>
          </DropdownMenuItem>
        )}
        {onWake && (
          <DropdownMenuItem onSelect={() => run(onWake)} data-layers-resume>
            <span className="shrink-0 grid place-items-center size-4 text-[var(--color-fg3)]"><Play size={13} /></span>
            <span className="truncate">Resume</span>
          </DropdownMenuItem>
        )}
        {onRequestRename && (
          <DropdownMenuItem onSelect={() => run(keys.r)}>
            <span className="shrink-0 grid place-items-center size-4 text-[var(--color-fg3)]"><Pencil size={13} /></span>
            <span className="truncate">Rename</span>
            <DropdownMenuShortcut>R</DropdownMenuShortcut>
          </DropdownMenuItem>
        )}
        {onCloseTile && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => run(keys.d)} variant="destructive">
              <span className="shrink-0 grid place-items-center size-4"><Trash size={13} /></span>
              <span className="truncate">Close tile</span>
              <DropdownMenuShortcut>D</DropdownMenuShortcut>
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const RETRYABLE = new Set(["offline", "reconnecting", "no-hive", "idle"]);
const DOWN = new Set(["offline", "reconnecting", "attention"]);

/** A computer's row in Layers: its link, what needs you there, and what you can do with it. */
/** States the dot says alone in the Machines pane. */
const QUIET = new Set<string>(["online", "offline", "idle"]);

function MachineHeader({ group, needsYou, used }: { group: MachineGroup; needsYou: number; used: boolean }) {
  const snap = useMachines();
  const [menu, setMenu] = useState(false);
  const m = group.machine;
  const s = statusOf(snap, group.hostId ?? null);
  const on = m?.enabled ?? true;
  const act = (fn: () => unknown) => () => { setMenu(false); void fn(); };
  const retry = () => (s.state === "attention" || !m ? openMachines({ kind: "manage" }) : window.hive.machineCheck(m.id).catch(() => {}));
  return (
    <div
      className={`group/mach relative flex items-center pr-2 ${used
        ? `gap-1.5 h-7 pl-5 mt-2 ${LABEL}`
        : "gap-2.5 h-8 pl-3 mx-2 rounded-lg text-row text-[var(--color-fg)] transition-colors duration-150 hover:bg-[var(--surface-3)]"}`}
      data-machine-header={group.key === "local" ? "local" : group.label}
      title={m
        ? [m.target, machineFacts(m.kind, m.platform), s.detail].filter(Boolean).join(" — ")
        : group.key === "local" ? machineFacts(snap.thisComputerKind) || undefined : undefined}
    >
      {/* As a row (the Machines pane): what kind of computer, its link on the icon's corner. */}
      {!used && (
        <>
          <span className="relative size-4 shrink-0 grid place-items-center text-[var(--color-fg2)]" title={group.hostId ? statusWords(s, on) : "online"}>
            <MachineIcon kind={group.key === "local" ? snap.thisComputerKind : m?.kind} thisComputer={group.key === "local"} size={ICON} />
            <span className="absolute -bottom-1 -right-1 grid rounded-full p-[2px] bg-[var(--color-bg2)] group-hover/mach:bg-[var(--surface-3)]">
              <MachineDot status={group.hostId ? s : { state: "online", at: 0 }} enabled={on} size={6} />
            </span>
          </span>
        </>
      )}
      {used && group.hostId && <MachineDot status={s} enabled={on} size={6} />}
      <span className={`truncate min-w-0 ${on && s.state !== "offline" ? "" : "text-[var(--color-fg3)]"}`}>{group.label}</span>
      {group.hostId && (used
        ? <span className="shrink-0 normal-case tracking-normal font-normal text-count tabular-nums font-mono" data-machine-state>{statusWords(s, on)}</span>
        : on && s.state === "attention"
        ? <button type="button" onClick={retry} data-machine-state
            className="shrink-0 rounded px-1 normal-case tracking-normal font-normal text-count text-[var(--color-status-attention-text)] hover:bg-[var(--surface-3)]">Sign in</button>
        // Online or away, the dot says it; words only for what is under way or paused.
        : <span className={`shrink-0 normal-case tracking-normal font-normal text-count text-[var(--color-fg3)] ${on && QUIET.has(s.state) ? "sr-only" : m ? "group-hover/mach:invisible group-focus-within/mach:invisible" : ""}`} data-machine-state>
            {statusWords(s, on)}
          </span>
      )}
      {needsYou > 0 && (
        <span className="shrink-0 flex items-center gap-0.5 font-mono tracking-normal text-[var(--color-status-attention-text)]" title={`${needsYou} need you on ${group.label}`} data-machine-needs-you>
          <span aria-hidden className={`size-1.5 rounded-full ${PULSE}`} style={{ background: "var(--color-status-attention)" }} />
          {needsYou}
        </span>
      )}
      {m && (
        <span className="ml-auto flex items-center gap-0.5 normal-case tracking-normal">
          {/* Only a machine in use that is down keeps a button showing; the rest wait for hover or focus. */}
          {/* Over the row's own ground, which a pane row turns on hover: no box shows round the buttons. */}
          <span className={`absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-0.5 rounded-md ${used ? "bg-[var(--color-bg2)] shadow-[-12px_0_8px_var(--color-bg2)]" : "bg-[var(--surface-3)] shadow-[-12px_0_8px_var(--surface-3)]"} ${menu ? "" : "opacity-0 group-hover/mach:opacity-100 focus-within:opacity-100"}`}>
          {(on && RETRYABLE.has(s.state)) || s.state === "attention" ? (
            <Button variant="ghost" size="icon-2xs" onClick={retry} title={s.state === "attention" ? "Sign in…" : "Retry now"} aria-label={`retry ${m.label}`}>
              <RefreshCw size={12} />
            </Button>
          ) : null}
          {on && (
            <Button variant="ghost" size="icon-2xs" onClick={() => openMachines({ kind: "pick", frameId: null, machineId: m.id })} title={`Open a folder on ${m.label}`} aria-label={`open folder on ${m.label}`}>
              <Plus size={12} />
            </Button>
          )}
          <Button variant="ghost" size="icon-2xs" onClick={() => setMenu((x) => !x)} aria-label={`${m.label} actions`}>
            <Ellipsis size={12} />
          </Button>
          </span>
          {used && on && DOWN.has(s.state) && !menu && (
            <Button variant="ghost" size="icon-2xs" onClick={retry} className="group-hover/mach:hidden" title={s.state === "attention" ? "Sign in…" : "Retry now"} aria-hidden tabIndex={-1}>
              <RefreshCw size={12} />
            </Button>
          )}
        </span>
      )}
      {menu && m && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setMenu(false)} />
          <div className="hm-popover absolute right-2 top-7 z-20 w-[180px] flex flex-col text-label normal-case tracking-normal font-normal">
            {on && <MenuItem onClick={act(() => openMachines({ kind: "pick", frameId: null, machineId: m.id }))}>Open folder here…</MenuItem>}
            {on && <MenuItem onClick={act(retry)}>Check now</MenuItem>}
            <MenuItem onClick={act(() => window.hive.machineUpdate(m.id, { enabled: !on }))}
              title={on ? "Stop connecting to it. Nothing on the machine stops." : undefined}>{on ? "Pause" : "Resume"}</MenuItem>
            <MenuItem onClick={act(() => openMachines({ kind: "manage" }))}>Manage machines…</MenuItem>
          </div>
        </>
      )}
    </div>
  );
}
