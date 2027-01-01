/**
 * WorkbenchTile — the Code tile: a left ACTIVITY BAR switches between
 * **Explorer** (the working tree beside the tabbed editor) and **Changes** (the
 * Diff tile itself, with its comments and send-to-agent; opening a file there
 * edits it in the editor, in its inline-diff mode).
 *
 * It COMPOSES existing pieces: `FileTreeTile`, `DiffTile` and `EditorTile`, each
 * `embedded`. The Workbench owns the panel choice + the active-file request;
 * Canvas owns the persisted open-tab list.
 */
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { FolderOpen, GripVertical, Files, GitCompare, Search } from "./components/icons";
import { Button } from "./components/ui/button";
import { HeaderPinButton, type PinRect } from "./canvas-nodes";
import { FileTreeTile } from "./FileTreeTile";
import { EditorTile } from "./EditorTile";
import type { EditorReveal, HistoryRequest } from "./tiles/api";
import { FindPanel } from "./code/FindPanel";
import { QuickOpen } from "./code/QuickOpen";
import { filesHere } from "./file-access";
import { useShown } from "./multiplayer/shown";
import { tabPath } from "../../shared/file-path";
import { keyLabel } from "./shortcut";

const DiffTile = lazy(() => import("./DiffTile").then((m) => ({ default: m.DiffTile })));

interface Props {
  repoPath: string;
  /** The embedded editor's tabs (Canvas owns this): paths in the repo, and full paths of files outside it. */
  tabs: string[];
  /** Open a file as a tab (Canvas dedupes). */
  onOpenFile: (path: string) => void;
  /** Open a URL in the frame's browser tile. */
  onOpenInBrowser?: (url: string) => void;
  /** Close a single editor tab. */
  onCloseTab: (path: string) => void;
  /** Close the whole workbench tile. */
  onClose: () => void;
  /** Pin state + toggle (injected via node data) — docked in the header. */
  pinned?: boolean;
  onTogglePin?: (id: string, rect: PinRect) => void;
  /** Open on Changes rather than the last panel used. */
  startOnChanges?: boolean;
  /** Changes compares these two branches (a hand-off) rather than the working tree. */
  compare?: { base: string; head: string };
  /** A file asked for from outside: the frame's Search tile, a path a terminal printed. */
  reveal?: EditorReveal;
}

type Panel = "explorer" | "search" | "changes";

const SIDEBAR_DEFAULT = 240;
const SIDEBAR_MIN = 140;
const SIDEBAR_MAX = 640;
const SIDEBAR_KEY = "hivemind:workbench-sidebar";
const PANEL_KEY = "hivemind:workbench-panel";
const clampW = (w: number) => Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, w));

export function WorkbenchTile({ repoPath, tabs, onOpenFile, onOpenInBrowser, onCloseTab, onClose, pinned, onTogglePin, startOnChanges, compare, reveal }: Props) {
  const [collapsed, setCollapsed] = useState(false);
  const [panel, setPanel] = useState<Panel>(
    () => startOnChanges || compare ? "changes" : (localStorage.getItem(PANEL_KEY) as Panel) || "explorer",
  );
  useEffect(() => { localStorage.setItem(PANEL_KEY, panel); }, [panel]);

  // Selecting a file must ALWAYS activate it in the editor — even when it's
  // already an open tab (Canvas dedupes the tab list, so re-clicking an open file
  // produced no state change). A monotonic request token carries "activate this
  // path" (+ an optional `diff` flag so a Changes click opens it in inline-diff
  // mode) independently of the deduped tab list; EditorTile honors it.
  // History in this tile's own Changes: a file's history (the tree's menu), a commit (blame).
  const historySeq = useRef(0);
  const [historyReq, setHistoryReq] = useState<HistoryRequest | undefined>(undefined);
  const showHistory = (req: { file?: string; sha?: string }) => {
    setHistoryReq({ ...req, seq: ++historySeq.current });
    setPanel("changes");
    setCollapsed(false);
  };

  const reqSeq = useRef(0);
  const [activeReq, setActiveReq] = useState<{ path: string; seq: number; diff?: boolean; line?: number; col?: number } | null>(null);
  const selectFile = (path: string, opts?: { diff?: boolean; line?: number; col?: number }) => {
    onOpenFile(path); // add as a tab (Canvas dedupes)
    setActiveReq({ path, seq: ++reqSeq.current, ...opts }); // and always focus it
  };

  // A file asked for from outside: bring it forward, at its line when it has one, once per ask.
  useEffect(() => {
    if (!reveal) return;
    setActiveReq({ path: reveal.path, seq: ++reqSeq.current, line: reveal.line, col: reveal.col });
    setPanel((p) => (p === "changes" ? "explorer" : p));
  }, [reveal]);

  // Go to file (Ctrl+P) and Find in files (Ctrl+Shift+F), as in VS Code, while focus is in this tile.
  const [quickOpen, setQuickOpen] = useState(false);
  // Any file on this computer (⌘O / Ctrl+O, as in every editor).
  const { repo: shownRepo } = useShown();
  const here = filesHere(repoPath, shownRepo);
  const pickFile = async () => {
    const file = await here?.pick(repoPath);
    if (!file) return;
    setPanel((p) => (p === "changes" ? "explorer" : p));
    selectFile(tabPath(repoPath, file));
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === "p" && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); setQuickOpen(true); }
    else if (k === "o" && !e.shiftKey && here) { e.preventDefault(); e.stopPropagation(); void pickFile(); }
    else if (k === "f" && e.shiftKey) { e.preventDefault(); e.stopPropagation(); setPanel("search"); setCollapsed(false); }
  };


  // Explorer width is user-resizable via the divider; persisted globally so it
  // survives reopen + applies to every workbench tile.
  const [sidebarW, setSidebarW] = useState<number>(() => {
    const v = Number(localStorage.getItem(SIDEBAR_KEY));
    return Number.isFinite(v) && v > 0 ? clampW(v) : SIDEBAR_DEFAULT;
  });
  useEffect(() => { localStorage.setItem(SIDEBAR_KEY, String(sidebarW)); }, [sidebarW]);
  const dragRef = useRef<{ startX: number; startW: number } | null>(null);
  const repoName = repoPath.split("/").filter(Boolean).pop() ?? "workbench";

  // Activity-bar icon: switch panel; clicking the ALREADY-active panel collapses
  // the side panel (VSCode behavior).
  const pick = (p: Panel) => {
    if (p === panel && !collapsed) { setCollapsed(true); return; }
    setPanel(p);
    setCollapsed(false);
  };

  const railBtn = (p: Panel, label: string, Icon: typeof Files) => (
    <Button
      variant={panel === p && !collapsed ? "secondary" : "ghost"}
      size="icon"
      onClick={() => pick(p)}
      className="nodrag"
      aria-label={label}
      title={label}
      aria-pressed={panel === p && !collapsed}
    >
      <Icon aria-hidden />
    </Button>
  );

  return (
    <div onKeyDown={onKeyDown} className="hm-glass-surface flex h-full flex-col rounded-xl border border-[var(--color-line)] bg-[var(--color-bg2)] overflow-hidden shadow-[var(--hm-shadow-float)]">
      {/* drag handle + tile chrome (the ONE header for the whole workbench) */}
      <header className="tile-drag-handle h-8 flex items-center gap-2 px-2.5 bg-[var(--color-bg3)] border-b border-[var(--color-line)] text-count font-mono text-[var(--color-fg2)] cursor-grab active:cursor-grabbing">
        <GripVertical size={13} className="text-[var(--color-fg3)] -ml-1 shrink-0" />
        <span className="font-semibold text-[var(--color-fg)]">Code</span>
        <span className="text-[var(--color-fg3)] truncate">· {repoName}</span>
        <span className="ml-auto flex items-center gap-1.5">
          {here && (
            <Button variant="ghost" size="micro" className="nodrag" onClick={() => void pickFile()} title={`Open any file on this computer (${keyLabel("mod+o")})`} data-code-open-file>
              <FolderOpen /> Open file
            </Button>
          )}
          <HeaderPinButton pinned={pinned} onToggle={onTogglePin} />
          <Button
            variant="ghost"
            size="icon-micro"
            onClick={onClose}
            className="nodrag"
            aria-label="close tile"
            title="close"
          >×</Button>
        </span>
      </header>

      {/* body: activity rail + side panel + draggable divider + editor */}
      <div className="flex flex-1 min-h-0">
        {/* activity bar — Explorer / Changes (VSCode left rail) */}
        <nav className="nodrag shrink-0 w-10 flex flex-col items-center gap-1 py-1.5 bg-[var(--color-bg3)] border-r border-[var(--color-line)]">
          {railBtn("explorer", "Explorer (files)", Files)}
          {railBtn("search", "Search (Ctrl+Shift+F)", Search)}
          {railBtn("changes", "Changes (source control)", GitCompare)}
        </nav>

        {!collapsed && panel !== "changes" && (
          <>
            <div
              className="shrink-0 min-w-0 border-r border-[var(--color-line)]"
              style={{ width: sidebarW }}
            >
              {/* Keyed on repoPath: moved into a frame of another repo, the tree starts over. */}
              {panel === "search"
                ? <FindPanel key={repoPath} repoPath={repoPath} onOpen={(p, line, col) => selectFile(p, { line, col })} />
                : <FileTreeTile key={repoPath} repoPath={repoPath} onSelectFile={(p) => selectFile(p)} onShowHistory={(file) => showHistory({ file })} embedded />}
            </div>
            {/* Resize handle — a WIDE (8px) grab zone with a thin centered line. */}
            <div
              className="nodrag group shrink-0 w-2 -mx-1 cursor-col-resize relative z-10 flex justify-center"
              role="separator"
              aria-orientation="vertical"
              title="Drag to resize the side panel"
              onPointerDown={(e) => {
                dragRef.current = { startX: e.clientX, startW: sidebarW };
                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                e.preventDefault();
              }}
              onPointerMove={(e) => {
                const d = dragRef.current;
                if (!d) return;
                setSidebarW(clampW(d.startW + (e.clientX - d.startX)));
              }}
              onPointerUp={(e) => {
                dragRef.current = null;
                (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
              }}
            >
              <span className="w-px h-full bg-[var(--color-line)] group-hover:bg-[var(--color-brand)] group-active:bg-[var(--color-brand)] transition-colors" />
            </div>
          </>
        )}
        <div className="relative flex-1 min-w-0">
          <EditorTile
            repoPath={repoPath}
            tabs={tabs}
            onCloseTab={onCloseTab}
            activeReq={activeReq}
            onOpenInBrowser={onOpenInBrowser}
            onShowHistory={showHistory}
            embedded
          />
          <QuickOpen repoPath={repoPath} open={quickOpen} onOpenChange={setQuickOpen} onPick={(p, at) => { setPanel((was) => (was === "changes" ? "explorer" : was)); selectFile(p, at); }} />
          {/* Changes is the Diff tile itself, over the editor (kept mounted, so
              unsaved edits survive); opening a file edits it in the editor. */}
          {panel === "changes" && !collapsed && (
            <div className="absolute inset-0 z-10 bg-[var(--color-bg2)] flex flex-col">
              <Suspense fallback={null}>
                <DiffTile repoPath={repoPath} embedded {...(compare ? { initialMode: "branch" as const, initialBase: compare.base, initialHead: compare.head } : {})} onEditFile={(f) => { setPanel("explorer"); selectFile(f, { diff: true }); }} historyReq={historyReq} />
              </Suspense>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
