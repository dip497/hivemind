/**
 * EditorTile — a SINGLE canvas tile with TABS, each tab an editable CodeMirror 6
 * buffer. Modeled on Nyx's one "editor" tile: clicking files in the tree opens
 * them as tabs here instead of spawning a node per file.
 *
 * Canvas owns the open-tab list (`tabs`) + persistence; this component owns
 * active-tab selection, per-tab content/dirty state, load, and save-to-disk
 * (⌘S / Ctrl+S → window.hive.fileWrite).
 *
 * CodeMirror (not Monaco) keeps the bundle light — the app prioritizes perf.
 * Languages lazy-load via @codemirror/language-data so only the extensions a
 * user actually opens get pulled in.
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, GripVertical } from "./components/icons";
import { Button } from "./components/ui/button";
import { useTileFont, FontStepper, handleFontKey } from "./tile-font";
import { FullscreenShell, useReparentFullscreen } from "./tile-fullscreen";
import { EditorState, type Extension, Compartment } from "@codemirror/state";
import {
  EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter,
  drawSelection, rectangularSelection, crosshairCursor, highlightSpecialChars, dropCursor,
} from "@codemirror/view";
import { autocompletion, closeBrackets, closeBracketsKeymap, completeAnyWord, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { search, searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import {
  HighlightStyle,
  syntaxHighlighting,
  indentOnInput,
  bracketMatching,
  foldGutter,
  foldKeymap,
  type LanguageSupport,
} from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { tags as t } from "@lezer/highlight";
// @codemirror/merge: unifiedMergeView is an Extension[] (NOT a separate view
// class), so we toggle it on/off via a Compartment.reconfigure on the same
// EditorView — same tab, same buffer, no new tab. Strongest OSS precedent
// is marimo-team/codemirror-ai + aziis98's review-tool walkthrough. The
// standalone DiffTile stays for browsing branch/commit diffs (no editable
// buffer there).
import { unifiedMergeView } from "@codemirror/merge";
import { resolveActive } from "./editor-active";
import { getTheme, useThemeField } from "./theme-store";
import { htmlFileUrl, isHtmlPath } from "./browser-open";
import { actionKey, keyLabel } from "./shortcut";
import { toast } from "sonner";
import { blameGutter, setBlame } from "./code/blame-gutter";
import { filesHere, fullPath, openInApp, readTab, SHOW_IN_FOLDER, writeTab } from "./file-access";
import { isOutside } from "../../shared/file-path";
import { useShown } from "./multiplayer/shown";
// Lazy: marked + DOMPurify (and, on demand, mermaid) load only when the user
// actually opens Preview — opening an editor tile pulls in zero markdown code.
const MarkdownPreview = lazy(() =>
  import("./markdown-preview").then((m) => ({ default: m.MarkdownPreview })),
);

/** Files that get a Preview (rendered markdown) toggle. */
const isMarkdownPath = (p: string): boolean => /\.(md|markdown|mdown|mkd|mdx)$/i.test(p);

interface Props {
  repoPath: string;
  /** Every open tab (Canvas owns this list): a path in the repo, or the full path of a file outside it. */
  tabs: string[];
  /** Remove a tab from Canvas state. */
  onCloseTab: (path: string) => void;
  /** Activate-this-file request from the host (tree click). The `seq` makes
   *  re-selecting an already-open file a fresh request, so clicking a file that's
   *  already a tab switches back to it instead of being a no-op. */
  activeReq?: { path: string; seq: number; diff?: boolean; line?: number; col?: number } | null;
  /** Open a URL in the frame's browser tile. */
  onOpenInBrowser?: (url: string) => void;
  /** Close the whole tile. Omitted when embedded (the host owns chrome). */
  onClose?: () => void;
  /** When true, render only the tab bar + editor body — no outer tile chrome
   *  (border/shadow/header). Used by WorkbenchTile, which supplies its own
   *  shell. Defaults to false so the standalone tile keeps working. */
  embedded?: boolean;
  /** History in Changes: a file's history, or the commit a blame mark names. */
  onShowHistory?: (req: { file?: string; sha?: string }) => void;
}

// ── theme ─────────────────────────────────────────────────────────────────
// CodeMirror theme bound to the app's --color-* tokens (see styles.css).
const cmThemeSpec: Parameters<typeof EditorView.theme>[0] = {
    "&": {
      height: "100%",
      backgroundColor: "var(--color-bg2)",
      color: "var(--color-fg)",
      // Inherit from the tile root, which carries the per-tile font size (so
      // A−/A+ scales the editor). See useTileFont in EditorTile.
      fontSize: "inherit",
    },
    ".cm-scroller": {
      fontFamily: "var(--font-mono)",
      lineHeight: "1.55",
      overflow: "auto",
      // Mouse cursor: text I-beam over the editor body. react-flow nodes carry
      // a default arrow / grab cursor; without this it leaks onto the editable
      // surface and the editor doesn't feel like a text field.
      cursor: "text",
    },
    ".cm-content": { caretColor: "var(--color-brand)", cursor: "text" },
    "&.cm-focused": { outline: "none" },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--color-brand)" },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
      { backgroundColor: "var(--color-selection)" },
    ".cm-gutters": {
      backgroundColor: "var(--color-bg2)",
      color: "var(--color-fg3)",
      border: "none",
    },
    ".cm-activeLineGutter": { backgroundColor: "var(--color-bg3)" },
    ".cm-activeLine": { backgroundColor: "var(--color-current-line)" },
    ".cm-foldPlaceholder": {
      backgroundColor: "var(--color-bg4)",
      border: "none",
      color: "var(--color-fg3)",
    },
    ".cm-matchingBracket, &.cm-focused .cm-matchingBracket": {
      backgroundColor: "var(--color-bracket-match)",
      outline: "none",
    },
    // Highlight of all matches of the current selection (highlightSelectionMatches).
    ".cm-selectionMatch": { backgroundColor: "var(--color-match)" },
    // Find/replace panel (search({ top: true })) — themed to the app tokens so
    // it doesn't render as the default light-grey browser bar.
    ".cm-panels": {
      backgroundColor: "var(--color-bg3)",
      color: "var(--color-fg)",
      borderBottom: "1px solid var(--color-line2)",
    },
    ".cm-panel.cm-search": { padding: "5px 8px", fontFamily: "var(--font-sans)", fontSize: "var(--text-label)" },
    ".cm-panel.cm-search label": { color: "var(--color-fg2)", fontSize: "var(--text-count)" },
    ".cm-textfield": {
      backgroundColor: "var(--color-bg)",
      color: "var(--color-fg)",
      border: "1px solid var(--color-line2)",
      borderRadius: "4px",
      padding: "2px 6px",
    },
    ".cm-button": {
      backgroundColor: "var(--color-bg4)",
      color: "var(--color-fg)",
      border: "1px solid var(--color-line2)",
      borderRadius: "4px",
      backgroundImage: "none",
    },
    ".cm-button:hover": { backgroundColor: "var(--color-bg2)" },
    ".cm-search .cm-button:active": { backgroundColor: "var(--color-brand)" },
};
/** The colours are tokens either way; `dark` picks CodeMirror's own defaults (panels, tooltips). */
const cmThemes = { dark: EditorView.theme(cmThemeSpec, { dark: true }), light: EditorView.theme(cmThemeSpec, { dark: false }) };
/** One compartment for the editor theme, so a mode change swaps it in an open editor. */
const themeCompartment = new Compartment();
const themeFor = (mode: "dark" | "light") => themeCompartment.of(cmThemes[mode]);

const highlightStyle = HighlightStyle.define([
  { tag: [t.comment, t.lineComment, t.blockComment], color: "var(--color-syntax-comment)", fontStyle: "italic" },
  { tag: [t.keyword, t.modifier, t.controlKeyword, t.operatorKeyword], color: "var(--color-syntax-keyword)" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "var(--color-syntax-string)" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "var(--color-syntax-number)" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "var(--color-syntax-function)" },
  { tag: [t.typeName, t.className, t.namespace], color: "var(--color-syntax-type)" },
  { tag: [t.propertyName, t.attributeName], color: "var(--color-syntax-property)" },
  { tag: [t.tagName], color: "var(--color-syntax-tag)" },
  { tag: [t.variableName, t.definition(t.variableName)], color: "var(--color-fg)" },
  { tag: [t.operator, t.punctuation, t.separator, t.bracket], color: "var(--color-fg2)" },
  { tag: [t.heading], color: "var(--color-syntax-function)", fontWeight: "bold" },
  { tag: [t.link, t.url], color: "var(--color-syntax-function)", textDecoration: "underline" },
  { tag: [t.invalid], color: "var(--color-err)" },
]);

// What CodeMirror's own basicSetup carries, from its official packages, not written here: the
// pieces below and closeBrackets, completion (each language's own source where it has one, else
// the words already in the file), special characters shown, the drop cursor, and the keys for
// brackets, completion and folding.
const baseExtensions: Extension = [
  lineNumbers(),
  highlightSpecialChars(),
  dropCursor(),
  closeBrackets(),
  autocompletion({ activateOnTyping: true, maxRenderedOptions: 50 }),
  EditorState.languageData.of(() => [{ autocomplete: completeAnyWord }]),
  foldGutter(),
  highlightActiveLine(),
  highlightActiveLineGutter(),
  history(),
  indentOnInput(),
  bracketMatching(),
  syntaxHighlighting(highlightStyle),
  // Proper selection rendering + multi-cursor (Alt-drag) + a crosshair while
  // holding Alt, and live highlight of all matches of the current selection.
  drawSelection(),
  rectangularSelection(),
  crosshairCursor(),
  highlightSelectionMatches(),
  // Find/replace panel (Mod-f). `top: true` docks it above the editor body.
  search({ top: true }),
  EditorView.lineWrapping,
  // searchKeymap LAST so Mod-f / Mod-g / etc. win over any default binding.
  keymap.of([...closeBracketsKeymap, ...completionKeymap, ...defaultKeymap, ...historyKeymap, ...searchKeymap, ...foldKeymap, indentWithTab]),
];

/** Resolve a CodeMirror LanguageSupport for a path via @codemirror/language-data.
 *  Lazy — the matching language's grammar is dynamically imported only on open. */
async function languageFor(path: string): Promise<LanguageSupport | null> {
  const desc = languages.find((l) => l.extensions.some((e) => path.toLowerCase().endsWith(`.${e}`)))
    ?? languages.find((l) => l.filename?.test(path.split("/").pop() ?? ""));
  if (!desc) return null;
  try {
    return await desc.load();
  } catch {
    return null;
  }
}

/** A file with edits not yet saved: a 6px dot in the second text colour, never amber, since an
 *  unsaved file does not wait on the person (DESIGN.md, Modified marker). */
function UnsavedMark({ className = "" }: { className?: string }) {
  return <span role="img" aria-label="unsaved changes" title="unsaved changes" data-unsaved className={`size-1.5 shrink-0 rounded-full bg-[var(--color-fg2)] ${className}`} />;
}

interface TabState {
  /** Last-saved content (for dirty comparison + reset). */
  saved: string;
  loaded: boolean;
  /** Why it could not be opened. */
  error: string | null;
  dirty: boolean;
  /** The picture it is, as a `data:` address. */
  image?: string;
  /** The file changed on disk while this tab had UNSAVED edits — set by the fs
   *  watcher so the UI can offer Reload / Keep mine instead of clobbering. */
  diskChanged?: boolean;
}

export function EditorTile({ repoPath, tabs, onCloseTab, onClose, activeReq, onOpenInBrowser, embedded = false, onShowHistory }: Props) {
  // Per-tile font size (A−/A+ + Ctrl/Cmd +/−/0). The CM theme uses fontSize:
  // "inherit", so the size set on the root below flows into the editor.
  const font = useTileFont(`editor:${repoPath}`, 13);
  const [active, setActive] = useState<string | null>(tabs[0] ?? null);
  const { repo: shownRepo } = useShown();
  const here = filesHere(repoPath, shownRepo);
  // The tab whose text the editor holds: none while one loads, or when it could not be opened.
  const inEditor = useRef<string | null>(null);
  // Per-tab metadata. Live document content lives in CodeMirror's state; we
  // keep saved snapshot + dirty/loaded flags here keyed by repo-relative path.
  const [meta, setMeta] = useState<Record<string, TabState>>({});
  const [saving, setSaving] = useState(false);
  // Per-tab diff mode (toggleable). When true the active EditorView wears the
  // `unifiedMergeView` extension comparing the buffer against `HEAD:<path>`.
  // Same tab, same buffer — no DiffTile spawned. Keyed by repo-relative path.
  const [diffMode, setDiffMode] = useState<Record<string, boolean>>({});
  // Per-tab markdown Preview mode (markdown files only). When on, the rendered
  // doc replaces the CodeMirror surface. `previewSource` is the text snapshot
  // shown — captured when preview turns on / the tab changes (you can't edit
  // while previewing, so it needn't track keystrokes live).
  const [previewMode, setPreviewMode] = useState<Record<string, boolean>>({});
  const [previewSource, setPreviewSource] = useState("");

  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  // Fullscreen: move the live CodeMirror .cm-editor node into the shared shell's
  // glass panel and back (state + undo history preserved — we only reparent it).
  const [overlay, setOverlay] = useState(false);
  const overlayHostRef = useRef<HTMLDivElement | null>(null);
  useReparentFullscreen({
    open: overlay,
    node: () => viewRef.current?.dom,
    homeRef: hostRef,
    hostRef: overlayHostRef,
    afterMove: () => viewRef.current?.requestMeasure(),
  });
  const langCompartment = useRef(new Compartment());
  // unifiedMergeView is reconfigured per tab — also a Compartment so we can
  // toggle without rebuilding state.
  const diffCompartment = useRef(new Compartment());
  // Blame, per tab: the gutter, and a refresh 300 ms after the text stops changing while it shows.
  const blameCompartment = useRef(new Compartment());
  const [blameOn, setBlameOn] = useState<Record<string, boolean>>({});
  const blameEdited = useRef<(() => void) | null>(null);
  const showHistoryRef = useRef(onShowHistory);
  showHistoryRef.current = onShowHistory;
  // Bumped each time a tab's state is mounted, which drops what was configured on the one before.
  const [mounted, setMounted] = useState(0);
  // Cache live document text per tab so switching tabs doesn't re-read disk or
  // lose unsaved edits. Keyed by repo-relative path. Updated on every doc change.
  const buffers = useRef<Map<string, string>>(new Map());

  // Resolve which tab is active across all the things that can change it: tabs
  // opening/closing, a newly-opened file (focus it), the active tab being closed
  // elsewhere (repair), and an explicit tree-click request — including a re-click
  // of an ALREADY-OPEN file, which the deduped `tabs` list can't signal on its
  // own (that was the bug: re-clicking an open file did nothing). The decision is
  // a pure function (`resolveActive`) so it's unit-tested without a DOM.
  const prevTabsRef = useRef<string[]>(tabs);
  const lastReqSeqRef = useRef<number>(activeReq?.seq ?? -1);
  useEffect(() => {
    const prev = prevTabsRef.current;
    prevTabsRef.current = tabs;
    const next = resolveActive({ tabs, prevTabs: prev, active, req: activeReq ?? null, lastSeq: lastReqSeqRef.current });
    lastReqSeqRef.current = next.seq;
    if (next.active !== active) setActive(next.active);
  }, [tabs, active, activeReq]);

  // A Changes-panel open requests diff mode for that file (editable inline merge
  // vs HEAD). Independent of activation so re-opening the same file re-arms it.
  useEffect(() => {
    if (activeReq?.diff) setDiffMode((m) => (m[activeReq.path] ? m : { ...m, [activeReq.path]: true }));
  }, [activeReq]);

  // A request at a line (a find result): the cursor there and the line in sight, once that tab's
  // text is in the editor; again for the same file at another line.
  const pendingLine = useRef<{ path: string; line: number; col: number } | null>(null);
  useEffect(() => {
    if (activeReq?.line) pendingLine.current = { path: activeReq.path, line: activeReq.line, col: activeReq.col ?? 0 };
  }, [activeReq]);
  useEffect(() => {
    const view = viewRef.current;
    const want = pendingLine.current;
    if (!view || !want || want.path !== active || !meta[active]?.loaded) return;
    const doc = view.state.doc;
    if (doc.length === 0 && want.line > 1) return;
    pendingLine.current = null;
    const line = doc.line(Math.min(Math.max(1, want.line), doc.lines));
    const at = Math.min(line.from + want.col, line.to);
    view.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: "center" }) });
    view.focus();
  });

  // Drop cached buffers + meta + diffMode for closed tabs (avoid unbounded growth).
  useEffect(() => {
    const set = new Set(tabs);
    for (const k of buffers.current.keys()) if (!set.has(k)) buffers.current.delete(k);
    const prune = <T,>(m: Record<string, T>): Record<string, T> => {
      let changed = false;
      const next: Record<string, T> = {};
      for (const k of Object.keys(m)) {
        if (set.has(k)) next[k] = m[k]!;
        else changed = true;
      }
      return changed ? next : m;
    };
    setMeta(prune);
    setDiffMode(prune);
    setPreviewMode(prune);
  }, [tabs]);

  // Snapshot the doc text for the preview when preview turns on (or the active
  // tab changes while previewing). Read the live CodeMirror doc; fall back to the
  // cached buffer if the view hasn't mounted the tab yet.
  useEffect(() => {
    if (active && previewMode[active]) {
      const txt = inEditor.current === active ? viewRef.current?.state.doc.toString() : buffers.current.get(active);
      setPreviewSource(txt ?? "");
    }
  }, [active, previewMode, mounted]);

  const markDirty = useCallback((path: string, dirty: boolean) => {
    setMeta((m) => {
      const cur = m[path];
      if (cur && cur.dirty === dirty) return m;
      return { ...m, [path]: { ...(cur ?? { saved: "", loaded: true, error: null, dirty }), dirty } };
    });
  }, []);

  const save = useCallback(async () => {
    const path = active;
    const view = viewRef.current;
    if (!path || !view || inEditor.current !== path) return;
    const contents = view.state.doc.toString();
    setSaving(true);
    try {
      await writeTab(repoPath, path, contents, here);
      setMeta((m) => ({
        ...m,
        // What was typed while it saved is still unsaved.
        [path]: { saved: contents, dirty: (buffers.current.get(path) ?? contents) !== contents, loaded: true, error: null },
      }));
    } catch (e) {
      // The text stays in the editor, unsaved.
      toast.error(`Could not save ${path.split("/").pop()}`, { description: (e as Error).message });
    } finally {
      setSaving(false);
    }
  }, [active, repoPath, here]);

  // Stable ref so the CM save keymap always calls the latest `save`.
  const saveRef = useRef(save);
  useEffect(() => { saveRef.current = save; }, [save]);

  // Mirror meta to a ref so the (stable) updateListener reads the latest saved
  // snapshot without rebuilding the editor state on every meta change.
  const metaRef = useRef(meta);
  useEffect(() => { metaRef.current = meta; }, [meta]);
  // Live tabs/active for the fs watcher (so it subscribes once per repo, not on
  // every tab switch).
  const tabsRef = useRef(tabs); tabsRef.current = tabs;
  const activeRef = useRef(active); activeRef.current = active;

  /** Adopt on-disk content into a tab. For the ACTIVE tab, replace the live doc
   *  via a transaction (keeps the editor mounted + undoable); for a background
   *  tab, just refresh its cached buffer so it shows fresh when switched to. We
   *  update metaRef synchronously BEFORE dispatching so the dirty-listener sees
   *  the new `saved` and doesn't mark the reload as a local edit. */
  const adoptDiskContent = useCallback((path: string, disk: string) => {
    buffers.current.set(path, disk);
    const next: TabState = { saved: disk, loaded: true, error: null, dirty: false };
    metaRef.current = { ...metaRef.current, [path]: next };
    setMeta((m) => ({ ...m, [path]: next }));
    if (path === inEditor.current && viewRef.current) {
      const view = viewRef.current;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: disk } });
    }
  }, []);

  // Reload the active tab from disk, discarding local edits (the "Reload" action
  // on the changed-on-disk banner).
  const reloadFromDisk = useCallback(async () => {
    const path = activeRef.current;
    if (!path) return;
    try {
      const disk = await readTab(repoPath, path, here);
      if (disk.text !== undefined) adoptDiskContent(path, disk.text);
    } catch { /* unreadable (deleted?) — leave the buffer as-is */ }
  }, [repoPath, here, adoptDiskContent]);

  // Dismiss the changed-on-disk banner, keeping the local edits.
  const keepMine = useCallback(() => {
    const path = activeRef.current;
    if (!path) return;
    setMeta((m) => (m[path] ? { ...m, [path]: { ...m[path]!, diskChanged: false } } : m));
  }, []);

  /** Bring a tab in line with its file on disk, which may have changed. */
  const syncFromDisk = useCallback(async (tab: string) => {
    const was = metaRef.current[tab];
    // Not read yet, or not readable: opening the tab reads it.
    if (!was?.loaded || was.error) return;
    const disk = await readTab(repoPath, tab, here).catch(() => null);
    if (!disk) return; // deleted / unreadable — leave as-is
    if (disk.image !== undefined) {
      setMeta((m) => (m[tab]?.image && m[tab]!.image !== disk.image ? { ...m, [tab]: { ...m[tab]!, image: disk.image } } : m));
      return;
    }
    const saved = metaRef.current[tab]?.saved ?? "";
    const live = (tab === inEditor.current ? viewRef.current?.state.doc.toString() : buffers.current.get(tab)) ?? saved;
    if (disk.text === live) {
      // The same edit on both sides (or our own save): nothing is unsaved.
      if (live !== saved) setMeta((m) => (m[tab] ? { ...m, [tab]: { ...m[tab]!, saved: live, dirty: false, diskChanged: false } } : m));
    } else if (live !== saved) {
      // unsaved local edits + a different disk version → conflict, don't clobber
      if (disk.text !== saved) setMeta((m) => (m[tab] ? { ...m, [tab]: { ...m[tab]!, diskChanged: true } } : m));
    } else {
      adoptDiskContent(tab, disk.text);
    }
  }, [repoPath, here, adoptDiskContent]);

  // Files outside the repo are not in what it watches: each is followed while it is a tab.
  const outside = JSON.stringify(here ? tabs.filter(isOutside) : []);
  useEffect(() => {
    const stops = (JSON.parse(outside) as string[]).map((tab) => here!.follow(tab, () => void syncFromDisk(tab)));
    return () => { for (const stop of stops) stop(); };
  }, [outside, here, syncFromDisk]);

  // ── filesystem watcher ──────────────────────────────────────────────────
  // Mirror on-disk changes into open tabs (e.g. an agent edits the file, or a
  // git checkout). CLEAN tabs adopt the new content automatically — no more
  // close+reopen to see external edits. A tab with UNSAVED edits is never
  // clobbered: it gets a `diskChanged` flag and a Reload / Keep-mine banner.
  // Debounced against agent write-bursts; our own saves are no-ops (disk already
  // equals the live buffer).
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pending = new Set<string>();
    const flush = async () => {
      timer = undefined;
      const abs = [...pending];
      pending.clear();
      for (const tab of tabsRef.current) {
        if (abs.some((p) => p === `${repoPath}/${tab}` || p.endsWith(`/${tab}`))) await syncFromDisk(tab);
      }
    };
    const unsub = window.hive.onFsChanged(repoPath, ({ paths }) => {
      for (const p of paths) pending.add(p);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void flush(), 200);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsub();
    };
  }, [repoPath, syncFromDisk]);

  // Mount the EditorView once. Tab switches swap state via view.setState.
  useEffect(() => {
    if (!hostRef.current || viewRef.current) return;
    const view = new EditorView({
      parent: hostRef.current,
      state: EditorState.create({
        doc: "",
        extensions: [
          baseExtensions,
          themeFor(getTheme().mode),
          langCompartment.current.of([]),
          diffCompartment.current.of([]),
          keymap.of([
            {
              key: "Mod-s",
              preventDefault: true,
              run: () => {
                void saveRef.current();
                return true;
              },
            },
          ]),
          EditorView.editable.of(false),
        ],
      }),
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  // The theme's mode, applied to the open editor as it changes.
  const mode = useThemeField("mode");
  useEffect(() => {
    viewRef.current?.dispatch({ effects: themeCompartment.reconfigure(cmThemes[mode]) });
  }, [mode]);

  // Load + display the active tab's buffer.
  useEffect(() => {
    const view = viewRef.current;
    const path = active;
    if (!view || !path) return;
    let cancelled = false;
    inEditor.current = null;

    const dirtyListener = EditorView.updateListener.of((u) => {
      if (!u.docChanged) return;
      const text = u.state.doc.toString();
      buffers.current.set(path, text);
      const savedDoc = metaRef.current[path]?.saved ?? "";
      markDirty(path, text !== savedDoc);
    });

    const mountState = (doc: string, lang: LanguageSupport | null) => {
      const state = EditorState.create({
        doc,
        extensions: [
          baseExtensions,
          themeFor(getTheme().mode),
          langCompartment.current.of(lang ? lang : []),
          diffCompartment.current.of([]),
          blameCompartment.current.of([]),
          EditorView.updateListener.of((u) => { if (u.docChanged) blameEdited.current?.(); }),
          keymap.of([
            { key: "Mod-s", preventDefault: true, run: () => { void saveRef.current(); return true; } },
          ]),
          dirtyListener,
          EditorView.editable.of(true),
        ],
      });
      view.setState(state);
      setMounted((n) => n + 1);
    };

    void (async () => {
      try {
        // Use the cached (possibly-edited) buffer when present; else read disk.
        const cached = buffers.current.get(path);
        const [file, lang] = await Promise.all([
          cached != null ? Promise.resolve({ text: cached, image: undefined }) : readTab(repoPath, path, here),
          languageFor(path),
        ]);
        if (cancelled) return;
        if (file.image !== undefined) {
          setMeta((m) => ({ ...m, [path]: { saved: "", loaded: true, error: null, dirty: false, image: file.image } }));
          return;
        }
        const doc = file.text;
        mountState(doc, lang);
        inEditor.current = path;
        setMeta((m) => {
          const cur = m[path];
          // Preserve the saved snapshot/dirty flag for a tab we've seen before.
          if (cur?.loaded && !cur.error) return m;
          return { ...m, [path]: { saved: doc, loaded: true, error: null, dirty: false } };
        });
      } catch (e) {
        if (cancelled) return;
        const msg = (e as Error).message;
        // A tab that can't be read (e.g. a directory slipped through → EISDIR,
        // or a deleted file) must NOT poison the editor: drop it instead of
        // leaving a stuck, selected "failed" tab that blocks focusing others.
        if (/EISDIR|illegal operation on a directory|ENOENT/i.test(msg)) {
          onCloseTab(path);
          return;
        }
        setMeta((m) => ({ ...m, [path]: { saved: "", loaded: true, error: msg, dirty: false } }));
      }
    })();

    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, repoPath, here]);

  // Apply / clear unifiedMergeView when diffMode flips for the active tab.
  // Fetches `HEAD:<path>` via the existing IPC (gitFileContents). Same buffer,
  // same EditorView — no new tab, no DiffTile spawned. Errors quietly drop
  // diff mode back off (e.g. file is untracked → no HEAD blob).
  useEffect(() => {
    const view = viewRef.current;
    const path = active;
    if (!view || !path) return;
    const on = !!diffMode[path];
    let cancelled = false;
    void (async () => {
      if (!on) {
        view.dispatch({ effects: diffCompartment.current.reconfigure([]) });
        return;
      }
      try {
        const original = await window.hive.gitFileContents(repoPath, path, "HEAD");
        if (cancelled || view !== viewRef.current) return;
        view.dispatch({
          effects: diffCompartment.current.reconfigure(
            unifiedMergeView({ original, mergeControls: true, gutter: true }),
          ),
        });
      } catch {
        if (cancelled) return;
        setDiffMode((m) => ({ ...m, [path]: false }));
      }
    })();
    return () => { cancelled = true; };
  }, [diffMode, active, repoPath]);

  // Blame of the text on screen (git.blame with it), so an edited line reads as not committed yet
  // instead of naming the wrong commit; again 300 ms after the text stops changing, never while it
  // does. The host stops the one before when the next of the same file starts.
  useEffect(() => {
    const view = viewRef.current;
    const path = active;
    blameEdited.current = null;
    if (!view || !path) return;
    if (!blameOn[path]) {
      view.dispatch({ effects: blameCompartment.current.reconfigure([]) });
      return;
    }
    view.dispatch({ effects: blameCompartment.current.reconfigure(blameGutter((sha) => showHistoryRef.current?.({ sha }))) });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let gone = false;
    const ask = () => {
      void window.hive.gitBlame(repoPath, path, { contents: view.state.doc.toString() }).then((b) => {
        if (!gone && view === viewRef.current) view.dispatch({ effects: setBlame.of(b.hunks) });
      }).catch((e: Error) => {
        // Superseded by the next blame of this file: that one answers.
        if (gone || /superseded/i.test(e.message)) return;
        toast.error("blame failed", { description: e.message });
        setBlameOn((m) => ({ ...m, [path]: false }));
      });
    };
    ask();
    blameEdited.current = () => { clearTimeout(timer); timer = setTimeout(ask, 300); };
    return () => { gone = true; clearTimeout(timer); blameEdited.current = null; };
  }, [blameOn, active, repoPath, mounted]);

  const activeMeta = active ? meta[active] : undefined;
  const activeDiff = active ? !!diffMode[active] : false;
  const activeMarkdown = active ? isMarkdownPath(active) : false;
  const activeHtml = active ? isHtmlPath(active) : false;
  const activeHtmlUrl = active ? htmlFileUrl(repoPath, active) : null;
  const activePreview = active ? !!previewMode[active] : false;
  const inGit = (path: string) => !isOutside(path) && !meta[path]?.image;

  return (
    <div
      className={
        embedded
          ? "hm-glass-embed flex h-full flex-col bg-[var(--color-bg2)] overflow-hidden min-w-0"
          : "hm-glass-surface flex h-full flex-col rounded-xl border border-[var(--color-line)] bg-[var(--color-bg2)] overflow-hidden shadow-[var(--hm-shadow-float)]"
      }
      style={{ fontSize: `${font.size}px` }}
      onKeyDownCapture={(e) => handleFontKey(e, font)}
    >
      {/* drag handle + tile chrome — only when standalone; embedded host owns chrome */}
      {!embedded && (
        <header className="tile-drag-handle h-8 flex items-center gap-2 px-2.5 bg-[var(--color-bg3)] border-b border-[var(--color-line)] text-count font-mono text-[var(--color-fg2)] cursor-grab active:cursor-grabbing">
          <GripVertical size={13} className="text-[var(--color-fg3)] -ml-1 shrink-0" />
          <span className="font-semibold text-[var(--color-fg)]">Editor</span>
          {activeMeta?.dirty && <UnsavedMark />}
          {saving && <span className="text-chip text-[var(--color-fg3)]">saving…</span>}
          <span className="ml-auto flex items-center gap-2">
            {active && (
              <>
              {activeHtml && activeHtmlUrl && onOpenInBrowser && (
                <Button
                  variant="ghost"
                  size="icon-2xs"
                  onClick={() => onOpenInBrowser(activeHtmlUrl)}
                  className="nodrag"
                  title="Open HTML in browser tile"
                  aria-label="open HTML in browser"
                >
                  <ExternalLink />
                </Button>
              )}
              {inGit(active) && <Button
                variant={activeDiff ? "secondary" : "outline"}
                size="2xs"
                onClick={() => setDiffMode((m) => ({ ...m, [active]: !m[active] }))}
                className="nodrag"
                title="Toggle diff vs HEAD (⇄)"
                aria-label="toggle diff"
              >
                ⇄ {activeDiff ? "diff" : "edit"}
              </Button>}
              </>
            )}
            <span className="text-chip text-[var(--color-fg3)]">{keyLabel("mod+s")} to save</span>
            <FontStepper {...font} />
          </span>
          <Button
            variant="ghost"
            size="icon-micro"
            onClick={onClose}
            className="nodrag"
            aria-label="close tile"
            title="close"
          >×</Button>
        </header>
      )}

      {/* tab bar */}
      <div className="nodrag flex items-stretch overflow-x-auto bg-[var(--color-bg2)] border-b border-[var(--color-line)] min-h-[28px]">
        {tabs.length === 0 ? (
          <span className="px-3 py-1.5 text-count text-[var(--color-fg3)]">no files open</span>
        ) : (
          tabs.map((path) => {
            const isActive = path === active;
            const name = path.split("/").pop() ?? path;
            const dirty = meta[path]?.dirty;
            return (
              <div
                key={path}
                role="tab"
                aria-selected={isActive}
                title={path}
                onClick={() => setActive(path)}
                className={`group flex items-center gap-1.5 px-2.5 max-w-[200px] cursor-pointer border-r border-[var(--color-line)] text-count ${
                  isActive
                    ? "bg-[var(--color-bg2)] text-[var(--color-fg)] border-b-2 border-b-[var(--color-brand)]"
                    : "bg-[var(--color-bg3)] text-[var(--color-fg2)] hover:text-[var(--color-fg)]"
                }`}
              >
                <span className={`truncate font-mono ${isOutside(path) ? "shrink-0 max-w-[130px]" : ""}`}>{name}</span>
                {/* Outside the project: the folder it is in, its full path in the tab's tooltip. */}
                {isOutside(path) && <span className="truncate min-w-0 text-chip text-[var(--color-fg3)]" data-editor-outside>{path.split("/").slice(-2, -1)[0] || "/"}</span>}
                {isActive && isMarkdownPath(path) && (
                  <Button
                    variant={previewMode[path] ? "default" : "ghost"}
                    size="micro"
                    onClick={(e) => {
                      e.stopPropagation();
                      setPreviewMode((m) => ({ ...m, [path]: !m[path] }));
                    }}
                    title={previewMode[path] ? "edit (show source)" : "preview rendered markdown"}
                    aria-label="toggle markdown preview"
                  >◉</Button>
                )}
                {isActive && isHtmlPath(path) && htmlFileUrl(repoPath, path) && onOpenInBrowser && (
                  <Button
                    variant="ghost"
                    size="icon-micro"
                    onClick={(e) => {
                      e.stopPropagation();
                      const url = htmlFileUrl(repoPath, path);
                      if (url) onOpenInBrowser(url);
                    }}
                    title="open HTML in browser tile"
                    aria-label="open HTML in browser"
                  >
                    <ExternalLink />
                  </Button>
                )}
                {/* Git's view of a file is the repo's: one outside it, or a picture, has none here. */}
                {isActive && inGit(path) && (
                  <Button
                    variant={blameOn[path] ? "default" : "ghost"}
                    size="micro"
                    onClick={(e) => { e.stopPropagation(); setBlameOn((m) => ({ ...m, [path]: !m[path] })); }}
                    title={blameOn[path] ? "hide blame" : "blame: who last changed each line"}
                    aria-label="toggle blame"
                    aria-pressed={!!blameOn[path]}
                  >blame</Button>
                )}
                {isActive && inGit(path) && onShowHistory && (
                  <Button
                    variant="ghost"
                    size="micro"
                    onClick={(e) => { e.stopPropagation(); onShowHistory({ file: path }); }}
                    title="this file's history"
                    aria-label="show this file's history"
                  >history</Button>
                )}
                {isActive && inGit(path) && (
                  <Button
                    variant={diffMode[path] ? "default" : "ghost"}
                    size="micro"
                    onClick={(e) => {
                      e.stopPropagation();
                      setDiffMode((m) => ({ ...m, [path]: !m[path] }));
                    }}
                    title={diffMode[path] ? "exit diff (show as editor)" : "show diff vs HEAD"}
                    aria-label="toggle diff"
                  >⇄</Button>
                )}
                <span className="grid place-items-center w-3.5 h-3.5">
                  {dirty ? <UnsavedMark className="group-hover:hidden" /> : null}
                  <Button
                    variant="ghost"
                    size="icon-micro"
                    onClick={(e) => {
                      e.stopPropagation();
                      buffers.current.delete(path);
                      onCloseTab(path);
                    }}
                    className={dirty ? "hidden group-hover:block" : undefined}
                    aria-label={`close ${name}`}
                    title="close tab"
                  >×</Button>
                </span>
              </div>
            );
          })
        )}
        {/* Fullscreen — in the tab bar so it shows even when the editor is
            embedded in the Workbench (which strips the standalone header).
            Sticky so it stays put when the tabs overflow-scroll. Its tooltip names the
            fit-to-screen key, which leaves from anywhere: Esc is the editor's while you type. */}
        <div className="nodrag ml-auto sticky right-0 shrink-0 flex bg-[var(--color-bg2)] border-l border-[var(--color-line)]">
          {here && active && (
            <button
              onClick={() => void openInApp(here, fullPath(repoPath, active))}
              className="px-2 grid place-items-center text-[var(--color-fg3)] hover:text-[var(--color-fg)] hover:bg-[var(--color-bg3)] transition-colors [&_svg]:size-3"
              aria-label="Open in default app"
              title="Open in default app"
            >
              <ExternalLink aria-hidden />
            </button>
          )}
          <button
            onClick={() => setOverlay((v) => !v)}
            className="px-2 grid place-items-center text-[var(--color-fg3)] hover:text-[var(--color-fg)] hover:bg-[var(--color-bg3)] transition-colors text-label leading-none"
            aria-label="fullscreen editor"
            title={`Fullscreen (${actionKey("fit-to-screen")} to leave)`}
          >
            ⤢
          </button>
        </div>
      </div>

      {/* Changed-on-disk banner: the file was edited externally while this tab
          had unsaved changes. Non-destructive — the user picks Reload or Keep. */}
      {activeMeta?.diskChanged && (
        <div className="nodrag flex items-center gap-2 px-3 py-1.5 bg-[var(--color-bg4)] border-b border-[var(--color-warn)] text-count text-[var(--color-fg)]">
          <span className="text-[var(--color-warn)]">●</span>
          <span>This file changed on disk and you have unsaved edits.</span>
          <Button
            variant="outline"
            size="xs"
            onClick={() => void reloadFromDisk()}
            className="ml-auto"
            title="discard your edits and load the version on disk"
          >Reload</Button>
          <Button
            variant="outline"
            size="xs"
            onClick={keepMine}
            title="keep your edits (saving will overwrite the disk version)"
          >Keep mine</Button>
        </div>
      )}
      {/* editor body — nowheel so scrolling doesn't pan the canvas */}
      <div className="relative flex-1 min-h-0">
        {tabs.length === 0 ? (
          <div className="p-4 text-count text-[var(--color-fg3)]">
            Open a file from the tree to start editing{here ? ", or any file on this computer with Open file" : ""}.
          </div>
        ) : activeMeta?.error ? (
          <div className="p-3 text-count text-[var(--color-err)] font-mono">
            <div className="font-semibold mb-1">Could not open this file</div>
            <div className="text-[var(--color-fg3)]">{activeMeta.error}</div>
            {here && active && (
              <div className="mt-3 flex gap-2 font-sans">
                <Button variant="outline" size="xs" className="nodrag" onClick={() => void openInApp(here, fullPath(repoPath, active))}>Open in default app</Button>
                <Button variant="outline" size="xs" className="nodrag" onClick={() => void here.showInFolder(fullPath(repoPath, active))}>{SHOW_IN_FOLDER}</Button>
              </div>
            )}
          </div>
        ) : activeMeta?.image ? (
          <div className="absolute inset-0 overflow-auto grid place-items-center p-4">
            <img src={activeMeta.image} alt={active?.split("/").pop() ?? ""} className="max-w-full max-h-full object-contain" />
          </div>
        ) : null}
        <div
          ref={hostRef}
          className="absolute inset-0 h-full w-full"
          style={{
            visibility:
              tabs.length > 0 && !activeMeta?.error && !activeMeta?.image && !(activeMarkdown && activePreview)
                // inherit, not visible: an explicit `visible` shows through a hidden
                // ancestor (an inactive window tab, a parked surface).
                ? "inherit"
                : "hidden",
          }}
        />
        {/* Markdown preview overlay — replaces the CodeMirror surface for a
            markdown tab in Preview mode. The editor stays mounted (hidden) so
            toggling back is instant and the doc/undo history is preserved. */}
        {activeMarkdown && activePreview && !activeMeta?.error && (
          <Suspense
            fallback={
              <div className="absolute inset-0 grid place-items-center text-count text-[var(--color-fg3)]">
                rendering…
              </div>
            }
          >
            <MarkdownPreview source={previewSource} />
          </Suspense>
        )}
      </div>
      {overlay && (
        <FullscreenShell
          title={active ? (active.split("/").pop() ?? "Editor") : "Editor"}
          font={font}
          hostRef={overlayHostRef}
          onClose={() => setOverlay(false)}
        />
      )}
    </div>
  );
}
