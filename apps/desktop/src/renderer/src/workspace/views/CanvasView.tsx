/**
 * CanvasView — the infinite-canvas view plugin (xyflow). The Layers rail on the
 * left, react-flow in the middle, the Excalidraw-style islands floating over it.
 *
 * This is the PRESENTATION that used to be the bottom half of Canvas.tsx. It
 * builds react-flow nodes from the workspace model + the runtime-hosted canvas
 * geometry (`useCanvasRuntime` — see canvas-runtime.ts for why the geometry is
 * not local yet), owns the camera feel (pan momentum, crisp snapping, motion
 * compositing classes) and the canvas-only chrome (islands, minimap, zen,
 * theme customizer, pinned layer). Tile BODIES are not here: each tile node is a
 * `<TileSlot>` the shared TileHost fills, so react-flow may mount/unmount nodes
 * freely without touching a live session.
 */
import { isRemote } from "@hivemind/core/remote-uri";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  MiniMap,
  Panel,
  ReactFlow,
  applyNodeChanges,
  type Node,
  type NodeMouseHandler,
  type OnSelectionChangeFunc,
  type NodeChange,
} from "@xyflow/react";
import { Eye, EyeOff, LayoutGrid } from "../../components/icons";
import { Button } from "../../components/ui/button";
import { LayersPanel } from "../../LayersPanel";
import { ZoomIsland } from "../../canvas-islands";
import { setChromeSuppressed } from "../chrome-store";
import { CanvasEmptyState } from "../../canvas-overlays";
import { useNodeTypes, PinnedLayerContext } from "../../canvas-nodes";
import { ArrowDraft, BoardArrows, BoardPointer } from "../../board-objects/Arrows";
import { PresenceLayer, followPerson, onHost, useFollowing, usePeopleHere } from "../../multiplayer/presence";
import { BoardContext } from "../../board-objects/board-context";
import { isBoxType } from "../../board-objects/board-model";
import { useOnViewportChange, useReactFlow, useStore } from "@xyflow/react";
import { tileScaleMayHaveChanged } from "../tile-scale";
import { snapViewportCrisp, CameraMoves, FocusMode, FocusOnTile, PanMomentum, ViewportSnap } from "../../canvas-camera";
import { buildBaseNodes, reuseNodes } from "../../canvas-node-build";
import type { WorkspaceViewPlugin, WorkspaceViewProps } from "../workspace-view";
import { useCanvasRuntime } from "./canvas-runtime";
import { MAX_ZOOM, MIN_ZOOM, panKeyHeld, WHEEL_PAN_SPEED } from "../../canvas-wheel";
import { CanvasDots } from "../../canvas-dots";
import { tileKind, useTilesVersion } from "../../tiles";
import { agentById, useAgents } from "../../agents";
import { notReady, useAgentPresence } from "../../agent-plugins";

// Stable references for props passed to <ReactFlow>. The xyflow perf guide
// (reactflow.dev/learn/advanced-use/performance) flags unmemoized object/array
// props as the #1 cause of re-renders during node movement — an inline
// `panOnDrag={[1,2]}` every render makes react-flow re-process its
// internal state each frame. Hoisting them to module scope makes the ref constant.
const PAN_ON_DRAG = [1, 2];
const PRO_OPTIONS = { hideAttribution: true };

/** Keeps the runtime's viewport ref equal to react-flow's ACTUAL viewport —
 *  every change, user or programmatic (the crisp snap, focus flights, momentum),
 *  via `useOnViewportChange`; `onMove` alone misses programmatic moves. A
 *  remount (view round trip, crash fallback, Retry) reads the ref as
 *  `defaultViewport`, so the camera resumes exactly where it was. Deliberately
 *  NO read-back on unmount: react-flow resets its store in its own (parent,
 *  earlier) cleanup, so a read there yields the identity viewport. */
function ViewportMirror({ target }: { target: { current: { x: number; y: number; zoom: number } } }) {
  // Stable: the hook writes these into react-flow's store whenever they change.
  const mirror = useCallback((vp: { x: number; y: number; zoom: number }) => { target.current = vp; }, [target]);
  // onStart too: a wheel pan's first notch reaches only the start, so a one-notch pan has no change.
  // Not onEnd: a scroll's end carries the viewport from before it, and the crisp snap would stand down.
  useOnViewportChange({ onStart: mirror, onChange: mirror });
  return null;
}

/** Ctrl (⌘ on a Mac) + left drag on the empty canvas, or a frame's, pans; over a tile the tile pans it.
 *  Not react-flow's pan key: held, it would keep a tile's Ctrl+click from its links. */
function CtrlDragPan({ wrapRef, onPanned }: { wrapRef: RefObject<HTMLDivElement | null>; onPanned: (at: { x: number; y: number; zoom: number }) => void }) {
  const camera = useReactFlow();
  const pannedRef = useRef(onPanned); pannedRef.current = onPanned;
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    let from: { id: number; x: number; y: number } | null = null;
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.button !== 0 || !panKeyHeld(e) || !wrap.contains(t) || !t?.closest(".react-flow__pane")) return;
      const node = t.closest(".react-flow__node, .react-flow__edge, .react-flow__nodesselection");
      if (node && !node.classList.contains("react-flow__node-frame")) return;
      e.preventDefault();
      e.stopPropagation();
      from = { id: e.pointerId, x: e.clientX, y: e.clientY };
      try { wrap.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    };
    // The whole gesture is the pan's: react-flow sees none of it, the click that ends it included.
    const onMove = (e: PointerEvent) => {
      if (!from || e.pointerId !== from.id) return;
      e.stopPropagation();
      const { x, y, zoom } = camera.getViewport();
      void camera.setViewport({ x: x + e.clientX - from.x, y: y + e.clientY - from.y, zoom });
      from = { id: from.id, x: e.clientX, y: e.clientY };
    };
    const swallow = (c: MouseEvent) => { c.stopPropagation(); c.preventDefault(); };
    const onUp = (e: PointerEvent) => {
      if (!from || e.pointerId !== from.id) return;
      e.stopPropagation();
      from = null;
      try { wrap.releasePointerCapture(e.pointerId); } catch { /* already released */ }
      pannedRef.current(camera.getViewport());
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, { capture: true }));
    };
    // On the window: react-flow hears a press in the page's capture phase, before the canvas, and
    // would start a drag selection that the pan then never lets it end.
    window.addEventListener("pointerdown", onDown, { capture: true });
    wrap.addEventListener("pointermove", onMove, { capture: true });
    wrap.addEventListener("pointerup", onUp, { capture: true });
    wrap.addEventListener("pointercancel", onUp, { capture: true });
    return () => {
      window.removeEventListener("pointerdown", onDown, { capture: true });
      wrap.removeEventListener("pointermove", onMove, { capture: true });
      wrap.removeEventListener("pointerup", onUp, { capture: true });
      wrap.removeEventListener("pointercancel", onUp, { capture: true });
    };
  }, [camera, wrapRef]);
  return null;
}

function FollowCamera({ repo }: { repo: string }) {
  const person = useFollowing(repo);
  const people = usePeopleHere(repo);
  const flow = useReactFlow();
  const viewport = person ? people.find((p) => p.person === person && onHost(p))?.viewport : null;
  const dom = useStore((s) => s.domNode);
  useEffect(() => {
    if (viewport) void flow.setViewport(viewport, { duration: 80 });
  }, [flow, viewport?.x, viewport?.y, viewport?.zoom]);
  // The guest's own pan or zoom on the canvas ends following; a wheel over a tile scrolls the tile.
  useEffect(() => {
    if (!person || !dom) return;
    const stop = (e: Event) => { if (!(e.target as Element | null)?.closest?.(".react-flow__node")) followPerson(repo, null); };
    dom.addEventListener("wheel", stop, { capture: true, passive: true });
    dom.addEventListener("pointerdown", stop, { capture: true });
    return () => { dom.removeEventListener("wheel", stop, { capture: true }); dom.removeEventListener("pointerdown", stop, { capture: true }); };
  }, [dom, person, repo]);
  return null;
}

export function CanvasView({ model, commands }: WorkspaceViewProps) {
  const rt = useCanvasRuntime();
  const presence = useAgentPresence();
  // Unknown until the first PATH check, which counts as ready.
  const anyAgentReady = useAgents().some((a) => a.enabled && !notReady(presence, a.id));
  const {
    repoPath, tiles, frames, frameOf, selectedTileId,
    layerTiles, layerFrames, frameActions,
  } = model;
  const { selectTile, focusTile, closeTile, spawnVis, spawnClaude, addFrame } = commands;

  // Keyboard gate: a tile only takes input while selected. `tile-locked`'s
  // pointer-events:none blocks the mouse but NOT the keyboard, so a focused
  // input (CodeMirror, an issue field, …) keeps eating keystrokes after its
  // tile is deselected. Blur whatever's focused inside a now-unselected tile.
  // (Terminals also self-gate via xterm disableStdin.)
  useEffect(() => {
    const active = document.activeElement as HTMLElement | null;
    if (!active || active === document.body) return;
    // A board object is written in by double-click, not by selection: its focus is its own.
    if (active.closest("[data-board-object], [data-arrow-label]")) return;
    const node = active.closest(".react-flow__node");
    if (!node) return;
    if (!selectedTileId || node.getAttribute("data-id") !== selectedTileId) active.blur();
  }, [selectedTileId]);

  // Camera requests live in the runtime and outlive this view. The ones that
  // already existed when we mounted were consumed by a PREVIOUS canvas mount —
  // replaying them would fly the camera back to an old tile right after a
  // view round trip and undo the viewport we just restored. Only react to
  // requests issued after mount.
  const [mountFocusReq] = useState(() => rt.focusReq);
  const [mountFocusModeReq] = useState(() => rt.focusModeReq);
  const focusReq = rt.focusReq === mountFocusReq ? null : rt.focusReq;
  const focusModeReq = rt.focusModeReq === mountFocusModeReq ? null : rt.focusModeReq;

  // The fixed full-window layer pinned tiles portal their floating panels into.
  // A ref-callback captures the DOM node into state so the context re-renders the
  // node wrappers once it mounts (portals need a live target). See the render.
  const [pinnedLayer, setPinnedLayer] = useState<HTMLDivElement | null>(null);

  const focusTileFromPanel = useCallback((id: string) => {
    selectTile(id);
    // Clicking a tile in the Layers panel must focus it EXACTLY like clicking it
    // on the canvas (onNodeClick) — not the older fit-to-screen zoom-out. Text
    // tiles (terminal/shell/diff/editor) snap to 100% with the content-corner
    // clamp; the rest get the framed focus. Mirrors the onNodeClick decision.
    const kind = tiles.find((x) => x.id === id)?.kind;
    const exact = !!kind && !!tileKind(kind).pixelExact;
    focusTile(id, { exact });
  }, [selectTile, focusTile, tiles]);
  const focusFrameFromPanel = useCallback((id: string) => {
    commands.selectFrame(id);
    selectTile(null);
    focusTile(id);
  }, [commands, selectTile, focusTile]);

  // baseNodes: built WITHOUT selectedTileId. Rebuilds whenever any layout /
  // frame / size / position state changes; the selection-derived `nodes` memo
  // below shallow-clones only the selected node so a click doesn't churn
  // React.memo on the heavy wrappers. Pure — see canvas-node-build.ts.
  const lastBuiltRef = useRef<ReadonlyMap<string, Node>>(new Map());
  const nodeTypes = useNodeTypes();
  const tilesVersion = useTilesVersion();
  const baseNodes: Node[] = useMemo(() => {
    const built = reuseNodes(lastBuiltRef.current, buildBaseNodes({
    repoPath, tiles, frames, frameOf, pins: rt.pins, sizes: rt.sizes, positions: rt.positions,
    objects: rt.board.objects, frameTiles: rt.frameTiles,
    updateFrameTitle: rt.updateFrameTitle, bringFrameToFront: rt.bringFrameToFront, frameActions: model.frameActions,
    closeTile, onNodeResizeCommit: rt.onNodeResizeCommit, onTogglePin: rt.togglePin, onPinChange: rt.onPinChange,
    }));
    lastBuiltRef.current = new Map(built.map((n) => [n.id, n]));
    return built;
  }, [
    repoPath, tiles, frames, frameOf, rt.pins, rt.sizes, rt.positions, rt.board.objects, rt.frameTiles,
    rt.updateFrameTitle, rt.bringFrameToFront, model.frameActions,
    closeTile, rt.onNodeResizeCommit, rt.togglePin, rt.onPinChange, tilesVersion,
  ]);
  // Derive selection-aware nodes from baseNodes. Shallow-clones ONLY the
  // currently-selected tile so other nodes keep their object identity →
  // React.memo skips them. Frames keep their own z stacking.
  const selectedObjectId = rt.board.selectedId;
  const nodes: Node[] = useMemo(() => {
    // No selection (the common case): baseNodes already carries every node's
    // zIndex (tiles 100 via mkTile, frames their own), so return it VERBATIM —
    // same array + node refs, zero allocation, no memo break. Pinned tiles need
    // NO special node treatment here: their content is portaled out to the fixed
    // pinned layer by the node wrapper, so the in-canvas node is just an inert,
    // empty bookkeeping node at its normal position.
    if (!selectedTileId && !selectedObjectId) return baseNodes;
    return baseNodes.map((n) => {
      if (n.type === "frame" || (n.id !== selectedTileId && n.id !== selectedObjectId)) return n;
      return { ...n, selected: true, style: { ...(n.style ?? {}), zIndex: 1000 } };
    });
  }, [baseNodes, selectedTileId, selectedObjectId]);
  // The committed layout is `nodes`. While a tile is dragged or resized, xyflow's
  // per-move changes land in this local copy, so the tile follows the pointer and
  // only that node re-renders; the drop / resize-end commit rebuilds `nodes`, which
  // replaces the copy (the snap to grid is then the only travel left to animate).
  // Selection and every other change stay with the app.
  // xyflow hides a node object that carries no `measured` size until it re-measures
  // it, so the sizes it reports are stamped onto every node handed back — otherwise
  // each move frame's fresh object blinks the tile out for a frame.
  const sizesRef = useRef(new Map<string, { src: Node; out: Node }>());
  const withSizes = useCallback((list: Node[]) => {
    const cache = sizesRef.current;
    return list.map((n) => {
      const hit = cache.get(n.id);
      if (n.measured || !hit?.out.measured) return n;
      if (hit.src === n) return hit.out;
      const out = { ...n, measured: hit.out.measured };
      cache.set(n.id, { src: n, out });
      return out;
    });
  }, []);
  const [live, setLive] = useState(() => ({ from: nodes, list: withSizes(nodes) }));
  if (live.from !== nodes) setLive({ from: nodes, list: withSizes(nodes) });
  const liveNodes = live.from === nodes ? live.list : withSizes(nodes);
  const onNodesChange = useCallback((changes: NodeChange[]) => {
    const moving = changes.filter((c) => c.type === "position" || c.type === "dimensions");
    if (!moving.length) return;
    setLive((cur) => {
      const list = applyNodeChanges(moving, cur.list);
      for (const n of list) if (n.measured) sizesRef.current.set(n.id, { src: n, out: n });
      return { from: cur.from, list };
    });
  }, []);

  // MiniMap is opt-in — its `pannable zoomable` re-renders every node mini-rect
  // on every pan/zoom frame, a real cost with several live tiles. Off by default.
  const [minimapOn, setMinimapOn] = useState(false);
  const showMinimap = minimapOn && nodes.length > 0;
  // Zen mode — hide ALL canvas chrome (tool island, zoom island, minimap, Layers
  // panel) for a clean full-canvas view. The eye toggle stays so you can restore.
  const [zen, setZen] = useState<boolean>(() => localStorage.getItem("hivemind:zen") === "1");
  useEffect(() => { localStorage.setItem("hivemind:zen", zen ? "1" : "0"); }, [zen]);
  // Zen hides the host chrome (island + drawer) too; restore it on unmount.
  useEffect(() => { setChromeSuppressed(zen); return () => setChromeSuppressed(false); }, [zen]);
  // Appearance customizer (glass / wallpaper / accent).

  const isEmpty = nodes.length === 0;

  // While the viewport pans/zooms, a class stops heavy tiles taking the pointer, so a
  // wheel pan is not caught by a tile sliding under the cursor. See styles.css `.canvas-moving`.
  const flowWrapRef = useRef<HTMLDivElement>(null);
  const moveEndTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Pan momentum: react-flow's pan stops DEAD on release, which reads as
  // "lifeless." Sample the viewport during a pan, and on release fling it with
  // velocity decay (like a slippy map). `inMomentumRef` guards our own
  // programmatic setViewport calls from re-feeding the sampler.
  const panSamplesRef = useRef<{ t: number; x: number; y: number }[]>([]);
  const inMomentumRef = useRef(false);
  const momentumNonce = useRef(0);
  const [momentumReq, setMomentumReq] = useState<{ vx: number; vy: number; n: number } | null>(null);
  // Bumped by every move start. A camera flight (focus, fit) interrupted by the next one
  // still emits its move-end; settling work checks this so it never acts on a move that
  // has already been superseded.
  const moveSeqRef = useRef(0);
  // The count when the move now under way began: a move that ends with the count past it was
  // overtaken (a flight is counted when it is asked for, before it begins).
  const moveStartSeqRef = useRef(0);
  // Bumped to snap the LIVE viewport crisp (ViewportSnap child applies it): on
  // pan/zoom settle, on fling settle, and on tile select — the moments a tile is
  // promoted to its own layer and a fractional transform would blur it. It names the
  // move it was asked after, so a flight started before it is applied is left alone.
  // Filled in by ViewportSnap, which keeps the ask itself: a snap re-renders it alone, not the canvas.
  const askSnapRef = useRef<() => void>(() => {});
  const { currentViewportRef, setViewport } = rt;
  // Text is sharp only on whole pixels. The camera can rest on a half pixel (an odd-sized pane,
  // a zoom step), so once it is still at 100% each terminal is nudged by its own remainder —
  // a style on the tile, never a camera move, so no flight or fit can be cut short by it.
  const alignTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const alignText = useCallback(() => {
    if (alignTimerRef.current) clearTimeout(alignTimerRef.current);
    alignTimerRef.current = setTimeout(() => {
      const exact = currentViewportRef.current.zoom === 1;
      const dpr = window.devicePixelRatio || 1;
      const terminals = [...(flowWrapRef.current?.querySelectorAll<HTMLElement>(".react-flow__node .xterm") ?? [])];
      // Every place is read before any nudge is written: one layout, not one per terminal.
      const nudges = terminals.map((el) => {
        if (!exact) return "";
        const [nx = 0, ny = 0] = el.style.translate.split(" ").map((v) => Number.parseFloat(v) || 0);
        const r = el.getBoundingClientRect();
        const x = r.x - nx;
        const y = r.y - ny;
        const dx = Math.round(x * dpr) / dpr - x;
        const dy = Math.round(y * dpr) / dpr - y;
        return dx || dy ? `${dx}px ${dy}px` : "";
      });
      terminals.forEach((el, i) => { if (el.style.translate !== nudges[i]) el.style.translate = nudges[i]!; });
    }, 120);
  }, [currentViewportRef]);
  useEffect(() => () => { if (alignTimerRef.current) clearTimeout(alignTimerRef.current); }, []);
  // A tile added, moved or resized can shift a terminal without a move.
  useEffect(() => { alignText(); }, [liveNodes, alignText]);
  // The camera snapped can too.
  const bumpSnap = useCallback(() => { askSnapRef.current(); alignText(); }, [alignText]);
  const onMove = useCallback((e: unknown, vp: { x: number; y: number; zoom: number }) => {
    currentViewportRef.current = vp;
    alignText();
    tileScaleMayHaveChanged();
    if (inMomentumRef.current) return; // ignore self-generated moves
    if (!e) return; // a programmatic flight is not a flick to fling
    const s = panSamplesRef.current;
    s.push({ t: performance.now(), x: vp.x, y: vp.y });
    if (s.length > 6) s.shift();
  }, [currentViewportRef, alignText]);
  // A pan driven here, not by react-flow, is kept as one of its own is at its end.
  const onPanned = useCallback((at: { x: number; y: number; zoom: number }) => {
    const committed = snapViewportCrisp(at);
    currentViewportRef.current = committed;
    setViewport(committed);
    bumpSnap();
  }, [bumpSnap, currentViewportRef, setViewport]);
  const onMoveStart = useCallback(() => {
    moveStartSeqRef.current = ++moveSeqRef.current;
    // Ignore move-starts emitted by our OWN momentum setViewport calls — only a
    // real user grab should re-add the motion class + cancel the fling.
    if (inMomentumRef.current) return;
    if (moveEndTimer.current) clearTimeout(moveEndTimer.current);
    setMomentumReq(null); // cancel any in-flight fling when the user grabs again
    panSamplesRef.current = [];
    flowWrapRef.current?.classList.add("canvas-moving");
  }, []);
  const onMoveEnd = useCallback(() => {
    if (moveEndTimer.current) clearTimeout(moveEndTimer.current);
    moveEndTimer.current = setTimeout(() => {
      flowWrapRef.current?.classList.remove("canvas-moving");
    }, 120);
    if (inMomentumRef.current) return;
    if (moveSeqRef.current !== moveStartSeqRef.current) { panSamplesRef.current = []; return; }
    // Velocity (px/ms) from the last two recent samples; fling only on a real flick.
    const s = panSamplesRef.current;
    let flung = false;
    if (s.length >= 2) {
      const a = s[s.length - 2]!;
      const b = s[s.length - 1]!;
      const dt = b.t - a.t;
      if (dt > 0 && dt < 80) {
        const vx = (b.x - a.x) / dt;
        const vy = (b.y - a.y) / dt;
        if (Math.abs(vx) > 0.15 || Math.abs(vy) > 0.15) {
          setMomentumReq({ vx, vy, n: ++momentumNonce.current });
          flung = true;
        }
      }
    }
    panSamplesRef.current = [];
    if (flung) {
      setViewport(currentViewportRef.current); // the fling snaps on settle
      return;
    }
    // Commit the post-pan viewport so the layout blob persists it — ONE re-render
    // at the end of the pan (not per pointermove). When the canvas comes to REST,
    // snap it crisp: xterm rasterizes glyphs to a canvas the react-flow viewport
    // then CSS-transforms; a fractional translate lands that bitmap on sub-pixels
    // → fuzzy text. The snap is an instant setViewport, which cancels whatever is
    // animating — so it waits a frame and stands down if the camera has moved since
    // (onMove writes a new object every tick) or another move has started, in either
    // event order: snapping on an interrupted flight's end froze the camera mid-flight.
    const seq = moveSeqRef.current;
    const at = currentViewportRef.current;
    requestAnimationFrame(() => {
      if (moveSeqRef.current !== seq || currentViewportRef.current !== at) return;
      const committed = snapViewportCrisp(currentViewportRef.current);
      currentViewportRef.current = committed;
      setViewport(committed);
      bumpSnap(); // snap the LIVE transform too
    });
  }, [bumpSnap, currentViewportRef, setViewport]);
  // Dragging a TILE is a node drag (not a viewport move) so onMoveStart never
  // fires for it. Use a SEPARATE class with compositing hints only (NOT
  // pointer-events:none, which would drop the drag gesture mid-move).
  const onNodeDragStart = useCallback(() => {
    flowWrapRef.current?.classList.add("canvas-dragging");
  }, []);
  // Remove the class SYNCHRONOUSLY on drop, BEFORE the runtime's drag-stop
  // commits positions (its setState flushes after this handler returns), so
  // the `.react-flow__node` transition is active when xyflow re-syncs the
  // node's transform to the snapped target — that travel is the "smooth land".
  const { handleNodeDragStop } = rt;
  const onNodeDragStop = useCallback((e: unknown, node: Node) => {
    flowWrapRef.current?.classList.remove("canvas-dragging");
    handleNodeDragStop(e, node);
  }, [handleNodeDragStop]);
  // On unmount, capture the viewport react-flow ACTUALLY shows from the DOM
  // transform. xyflow's scroll-pan only reports a move once a second wheel
  // event arrives, so a lone wheel tick changes the transform without any
  // onMove/onMoveEnd/onViewportChange — the ref and the persisted viewport would
  // both miss it and a remount would snap back. Layout-effect cleanup runs
  // before the DOM is removed, and before react-flow resets its own store.
  const { setViewport: commitViewport } = rt;
  useLayoutEffect(() => () => {
    const vp = flowWrapRef.current?.querySelector(".react-flow__viewport") as HTMLElement | null;
    const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/.exec(vp?.style.transform ?? "");
    if (!m) return;
    const live = { x: Number(m[1]), y: Number(m[2]), zoom: Number(m[3]) };
    if (!Number.isFinite(live.x) || !Number.isFinite(live.y) || !Number.isFinite(live.zoom)) return;
    currentViewportRef.current = live;
    commitViewport(live);
  }, [currentViewportRef, commitViewport]);

  // Tile BODIES are portaled from the TileHost and only DOM-reparented into the
  // node, so React synthetic events from inside a body never reach xyflow's
  // NodeWrapper → `onNodeClick` below never fires for a body click. The shared
  // layer already SELECTS on native pointerdown (tile-host.tsx); this native
  // click listener adds the canvas-only part of onNodeClick — seen-tracking,
  // the crisp snap, and the exact 1:1 focus on a NEW selection — and the
  // context-menu suppression that the React handler can't see either. Clicks
  // that travelled >4px (a header drag) are ignored, like nodeClickDistance.
  // Stable handlers: CanvasView re-renders on every drag frame, and a new handler
  // re-renders every node wrapper and re-runs react-flow's selection effect.
  // Handlers read the board through a ref: it changes as you type, and they must not.
  const boardRef = useRef(rt.board);
  boardRef.current = rt.board;
  const onNodeClick = useCallback<NodeMouseHandler>((_e, node) => {
    if (isBoxType(node.type)) {
      boardRef.current.select(node.id);
    } else if (node.type === "frame") {
      selectTile(null);
      boardRef.current.select(null);
    } else {
      // Re-frame only when selecting a DIFFERENT tile — re-clicking the
      // already-selected tile (e.g. to type) must NOT yank the viewport.
      const isNewSelection = !rt.selectedTileIdsRef.current.has(node.id);
      selectTile(node.id);
      rt.selectedTileIdsRef.current = new Set([node.id]);
      rt.markSeen([node.id]);
      // Selecting promotes the tile to its own compositing layer; snap
      // the viewport so that layer lands on whole pixels (sharp, not
      // blurry). See ViewportSnap.
      bumpSnap();
      if (isNewSelection) {
        // Terminals, diff (Pierre) and editor (CodeMirror) all need
        // EXACTLY 100% zoom when focused. xterm maps the mouse to a cell
        // using the UNSCALED cell size, so a drag-selection at any zoom ≠ 1
        // lands on the wrong row; diff/editor render DOM text the browser
        // only rasterizes crisply at 1:1. Snap all of them to 100% AND
        // frame the tile in one move (exact focus recentres on the tile,
        // anchoring the content corner when it's bigger than the viewport).
        const kind = tiles.find((x) => x.id === node.id)?.kind;
        if (kind && tileKind(kind).pixelExact) {
          focusTile(node.id, { exact: true });
        }
      }
    }
  }, [selectTile, focusTile, rt, bumpSnap]);
  const onPaneClick = useCallback(() => {
    selectTile(null);
    boardRef.current.select(null);
    rt.selectedTileIdsRef.current = new Set();
  }, [selectTile, rt]);

  const onSelectionChange = useCallback<OnSelectionChangeFunc>(({ nodes: sel }) => {
    // Track which frame (if any) is the user's current single
    // selection. Drives F2-rename + future bulk frame ops. We only
    // care about single-frame selection; multi-select clears.
    if (sel.length === 1 && sel[0]!.type === "frame") {
      commands.selectFrame(sel[0]!.id);
    } else {
      commands.selectFrame(null);
    }
    // Track selected tiles for agent-awareness: selecting a tile counts
    // as "seeing" it, so a done-unseen tile clears + its toast dismisses.
    const tileIds = sel.filter((n) => n.type !== "frame").map((n) => n.id);
    rt.selectedTileIdsRef.current = new Set(tileIds);
    rt.markSeen(tileIds);
  }, [commands, rt]);
  const selectTileRef = useRef(selectTile); selectTileRef.current = selectTile;
  const focusTileRef = useRef(focusTile); focusTileRef.current = focusTile;
  useEffect(() => {
    const wrap = flowWrapRef.current;
    if (!wrap) return;
    let down: { x: number; y: number } | null = null;
    const onDown = (e: PointerEvent) => { down = { x: e.clientX, y: e.clientY }; };
    const onClick = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (!t?.closest(".hm-tile-surface")) return; // shell parts still reach onNodeClick
      const node = t.closest(".react-flow__node") as HTMLElement | null;
      const id = node?.getAttribute("data-id");
      if (!node || !id || node.classList.contains("react-flow__node-frame")) return;
      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
      const isNewSelection = !rt.selectedTileIdsRef.current.has(id);
      selectTileRef.current(id);
      rt.selectedTileIdsRef.current = new Set([id]);
      rt.markSeen([id]);
      bumpSnap();
      if (isNewSelection && /react-flow__node-(terminal|diff|editor|workbench)/.test(node.className)) {
        focusTileRef.current(id, { exact: true });
      }
    };
    // Double-clicking a tile's title bar zooms the canvas to that tile.
    const onDoubleClick = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (!t?.closest(".tile-drag-handle") || t.closest("input, textarea, select, [contenteditable]")) return;
      const node = t.closest(".react-flow__node") as HTMLElement | null;
      const id = node?.getAttribute("data-id");
      if (!node || !id || node.classList.contains("react-flow__node-frame")) return;
      focusTileRef.current(id);
    };
    const onContextMenu = (e: Event) => e.preventDefault();
    wrap.addEventListener("pointerdown", onDown, { capture: true, passive: true });
    wrap.addEventListener("click", onClick);
    wrap.addEventListener("dblclick", onDoubleClick);
    wrap.addEventListener("contextmenu", onContextMenu);
    return () => {
      wrap.removeEventListener("pointerdown", onDown, { capture: true });
      wrap.removeEventListener("click", onClick);
      wrap.removeEventListener("dblclick", onDoubleClick);
      wrap.removeEventListener("contextmenu", onContextMenu);
    };
  }, [rt.selectedTileIdsRef, rt.markSeen, bumpSnap]);
  // NodeResizer sets body.canvas-resizing on resize start; clear it when the
  // pointer is released (resize ends on pointerup, anywhere).
  useEffect(() => {
    const clear = () => document.body.classList.remove("canvas-resizing");
    document.addEventListener("pointerup", clear);
    return () => document.removeEventListener("pointerup", clear);
  }, []);

  // Compositor layer pre-promotion via MDN's "via_a_script" pattern. On
  // pointerdown over a heavy tile's drag handle, set `will-change: transform`
  // so Blink uploads the layer to the GPU BEFORE xyflow's drag-threshold trips
  // (~50-150ms head start). Cleared on pointerup/cancel. Only ONE element
  // promoted at a time — no layer explosion. Frames excluded (huge surface).
  // https://developer.mozilla.org/en-US/docs/Web/CSS/will-change#via_a_script
  useEffect(() => {
    const wrap = flowWrapRef.current;
    if (!wrap) return;
    let promoted: HTMLElement | null = null;
    const onDown = (e: PointerEvent) => {
      const handle = (e.target as HTMLElement | null)?.closest(".tile-drag-handle");
      if (!handle) return;
      const node = handle.closest(
        ".react-flow__node-terminal, .react-flow__node-diff, .react-flow__node-workbench, .react-flow__node-editor, .react-flow__node-issues",
      ) as HTMLElement | null;
      if (!node) return;
      promoted = node;
      node.style.willChange = "transform";
    };
    const onUp = () => {
      if (promoted) {
        promoted.style.willChange = "";
        promoted = null;
      }
    };
    wrap.addEventListener("pointerdown", onDown, { passive: true });
    document.addEventListener("pointerup", onUp, { passive: true });
    document.addEventListener("pointercancel", onUp, { passive: true });
    return () => {
      wrap.removeEventListener("pointerdown", onDown);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onUp);
    };
  }, []);

  return (
    <PinnedLayerContext.Provider value={pinnedLayer}>
      {/* Screen-fixed layer pinned tiles portal their floating panels into. Fixed
          full-window + pointer-events:none so it never blocks the canvas or the
          tool-island Panels; each floating panel re-enables pointer-events on
          itself. Sits above tiles (z ~55) yet below modal overlays. Because it's
          OUTSIDE react-flow's transformed viewport, its content is inherently
          screen-fixed + constant-size — unaffected by pan/zoom. */}
      <div
        id="hm-pinned-layer"
        ref={setPinnedLayer}
        className="fixed inset-0 pointer-events-none"
        style={{ zIndex: "var(--layer-pinned-tiles)" }}
      />
      {/* t3code-style DOCKED layout: the Layers panel is a flex SIBLING of the
          canvas (not an overlay), so the canvas sits BESIDE it and is never
          occluded. Collapses to a narrow icon rail; both keep the canvas clear. */}
      <div className="flex-1 min-h-0 flex flex-row">
        {/* Always there, empty workspace too: it is where an agent, a project or a machine starts. */}
        {!zen && (
          <LayersPanel
            frames={layerFrames}
            tiles={layerTiles}
            selectedTileId={selectedTileId}
            layoutKey={model.layoutKey}
            canvas
            folder={model.repoPath && !isRemote(model.repoPath) ? model.repoPath : null}
          onResume={(agent, frameId, session) => { commands.spawnAgent(agent, frameId, { resume: session }); }}
            onFocusTile={focusTileFromPanel}
            onFocusFrame={focusFrameFromPanel}
            frameActions={frameActions}
            tileActions={{ onClose: closeTile, onRename: commands.renameTile }}
            sleepActions={model.sleepActions}
          />
        )}
        {/* The native contextmenu listener above suppresses the menu so RIGHT-
            mouse drag pans (panOnDrag=[1,2]) instead of popping a menu that
            aborts the drag — native, so it also covers portaled tile bodies. */}
        <div ref={flowWrapRef} className="relative flex-1 min-h-0">
        <BoardContext.Provider value={rt.board}>
        <CameraMoves.Provider value={moveSeqRef}>
        <ReactFlow
          nodes={liveNodes}
          onNodesChange={onNodesChange}
          nodeTypes={nodeTypes}
          defaultViewport={rt.currentViewportRef.current}
          // Low enough for Fit to view to fit a canvas several screens wide; 0.25 left most of it off-screen.
          minZoom={MIN_ZOOM}
          maxZoom={MAX_ZOOM}
          panOnScroll
          panOnScrollSpeed={WHEEL_PAN_SPEED}
          // Plain left-drag selects; ⌘+left-drag (Ctrl off a Mac) pans, in CtrlDragPan. No Space key:
          // a held Space is a typed one in a terminal.
          panActivationKeyCode={null}
          selectionOnDrag
          panOnDrag={PAN_ON_DRAG}
          zoomOnPinch
          // Both default to 0 → a 1px pointer wobble during a click is read as a
          // drag and the click is swallowed (feels unresponsive). A few px of
          // slack makes clicks land reliably + a tiny jitter doesn't micro-drag.
          paneClickDistance={4}
          nodeClickDistance={4}
          deleteKeyCode={null}
          onMove={onMove}
          onMoveStart={onMoveStart}
          onMoveEnd={onMoveEnd}
          onNodeDragStart={onNodeDragStart}
          // Tiles are HUGE (1200×820 by default) — bigger than typical window.
          // xyflow's default autoPanOnNodeDrag pans the viewport when the
          // DRAGGED NODE's edges approach the viewport edges. With a tile
          // already extending past the window edges, ANY drag triggers
          // continuous auto-pan → tile's screen position barely changes while
          // its internal canvas position moves correctly. Disable so drag is
          // a pure node move; user can pan separately via ⌘/Ctrl+drag.
          autoPanOnNodeDrag={false}
          // Manual selection (react-flow's click-select is dead in our config).
          // Clicking a tile selects it → highlight + handles + front. Clicking a
          // frame or the empty pane clears tile selection.
          onNodeClick={onNodeClick}
          onPaneClick={onPaneClick}
          onSelectionChange={onSelectionChange}
          onNodeDragStop={onNodeDragStop}
          // NEVER cull off-viewport tiles. Culling unmounts a node — harmless
          // for the body now (the TileHost owns it, the slot just parks it), but
          // the node's slot re-adopting on every scroll would refit xterm and
          // flash the tile. Keep every node mounted; the WebGL slot manager
          // already caps GPU contexts on huge boards.
          onlyRenderVisibleElements={false}
          // Perf: skip focus rings + ARIA per tile (we manage focus inside
          // tiles ourselves via xterm/Pierre).
          nodesFocusable={false}
          proOptions={PRO_OPTIONS}
        >
          <CanvasDots gap={22} size={1.5} />
          <FocusOnTile req={focusReq} />
          <FocusMode req={focusModeReq} />
          <PanMomentum req={momentumReq} activeRef={inMomentumRef} onSettle={bumpSnap} />
          <ViewportSnap ask={askSnapRef} moveSeq={moveSeqRef} activeRef={inMomentumRef} />
          <ViewportMirror target={currentViewportRef} />
          <CtrlDragPan wrapRef={flowWrapRef} onPanned={onPanned} />
          {repoPath && <FollowCamera repo={repoPath} />}
          <BoardPointer target={rt.canvasPointRef} pane={flowWrapRef} />
          {repoPath && <PresenceLayer repo={repoPath} pane={flowWrapRef} />}
          <BoardArrows />
          <ArrowDraft />

          {/* The tool island is host chrome now (workspace/host-chrome.tsx),
              drawn by the runtime over every view; zen suppresses it through
              chrome-store (effect above). */}

          {/* Zoom + nav island — bottom-left (Excalidraw footer). The EYE toggle
              is always visible (it restores zen); the zoom island hides in zen. */}
          <Panel position="bottom-left" className="!m-0 !ml-3 !mb-3">
            <div className="flex items-center gap-2 pointer-events-auto">
              <Button
                variant="secondary"
                size="icon"
                onClick={() => setZen((z) => !z)}
                title={zen ? "Show UI" : "Hide UI (zen mode)"}
                aria-label={zen ? "show UI" : "hide UI"}
              >
                {zen ? <EyeOff /> : <Eye />}
              </Button>
              {!zen && (
                <ZoomIsland
                  tileCount={tiles.length}
                  minimapOn={minimapOn}
                  onToggleMinimap={() => setMinimapOn((v) => !v)}
                  onReset={rt.resetCanvas}
                  onFocus={() => {
                    const id = rt.selectedTileIdRef.current ?? rt.selectedFrameIdRef.current;
                    rt.setFocusModeReq({ id, n: ++rt.focusModeNonceRef.current });
                  }}
                />
              )}
            </div>
          </Panel>

          {showMinimap && !zen && (
            <MiniMap
              pannable
              zoomable
              className="!bg-[var(--color-bg3)] !border !border-[var(--color-line2)] !rounded-lg"
              maskColor="var(--color-scrim)"
              nodeColor="var(--color-line2)"
            />
          )}
        </ReactFlow>
        </CameraMoves.Provider>
        </BoardContext.Provider>
        {isEmpty && (
          <CanvasEmptyState
            repoPath={repoPath}
            onShowTree={() => spawnVis("tree")}
            onShowShell={() => spawnVis("shell")}
            agentId={anyAgentReady ? agentById(rt.agentSel)?.id ?? null : null}
            agentLabel={anyAgentReady ? agentById(rt.agentSel)?.label ?? null : null}
            onSpawnAgent={() => {
              const a = anyAgentReady ? agentById(rt.agentSel) : undefined;
              if (a) rt.spawnAgent(a);
              else window.dispatchEvent(new CustomEvent("hivemind:open-settings", { detail: { page: "agents" } }));
            }}
          />
        )}
        </div>
      </div>
    </PinnedLayerContext.Provider>
  );
}

export const canvasViewPlugin: WorkspaceViewPlugin = {
  id: "canvas",
  label: "Canvas",
  hint: "Infinite board of tiles",
  icon: LayoutGrid,
  component: CanvasView,
  chrome: { island: "top", wallpaper: true },
};
