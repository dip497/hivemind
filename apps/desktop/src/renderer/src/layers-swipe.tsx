/**
 * A two-finger swipe sideways over the Layers panel moves between workspaces, as macOS moves
 * between Spaces.
 *
 * The panel's column sits in a native horizontal scroller with the neighbouring workspaces'
 * pages either side of it and CSS scroll snapping. Chromium scrolls that on its compositor
 * thread, so the panel follows the fingers 1:1 even while the page's main thread is busy
 * opening a workspace (a swipe driven from wheel handlers froze until the load was done); it
 * snaps only once the fingers lift, with macOS's own momentum; and with only the two
 * neighbours in it, one swipe can never move two workspaces. Past the first or last there is
 * a dark gap to pull into that snaps back. Script runs only when a snap has settled
 * (`scrollend`): it opens the workspace it settled on and re-centres the strip on it, in the
 * same frame, so what is on screen does not move.
 *
 * A neighbour's page is this panel's own chrome, copied, with that workspace's name and a
 * placeholder row per tile; its real rows arrive a blink after it opens. Until they do, the
 * page stands over the column, and the next swipe goes on from it at once.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { WorkspaceSummary } from "../../shared/ipc";

type SwipeDir = -1 | 1;

/** Where a swipe from `from` lands among `n` workspaces: the neighbour that way, or null
 *  at either end. With none current (-1) there is nowhere to go. */
export function neighbourIndex(from: number, n: number, dir: SwipeDir): number | null {
  if (from < 0) return null;
  const i = from + dir;
  return i >= 0 && i < n ? i : null;
}

/** The neighbour's panel: the column's chrome, copied, with its name and a placeholder per tile. */
function neighbourPage(column: HTMLElement, w: WorkspaceSummary): HTMLElement {
  const page = column.cloneNode(true) as HTMLElement;
  delete page.dataset.layersColumn;
  page.removeAttribute("style");
  page.style.position = "absolute";
  page.style.inset = "0";
  for (const el of page.querySelectorAll("[id]")) el.removeAttribute("id");
  const title = page.querySelector<HTMLElement>("[data-layers-title] .truncate");
  if (title) title.textContent = w.title;
  // What belongs to this workspace, not that one: its bell count, pins and search.
  page.querySelector("[data-layers-bell] > span")?.remove();
  page.querySelector("[data-layers-pinned-pane]")?.remove();
  page.querySelector("[data-layers-search]")?.parentElement?.remove();
  const pane = page.querySelector<HTMLElement>("[data-layers-pane]");
  if (pane) {
    const heading = pane.querySelector("[data-layers-list-heading]");
    pane.replaceChildren(...(heading ? [heading] : []));
    pane.style.overflow = "hidden";
    const widths = [62, 48, 74, 55, 68, 44, 58, 70];
    for (let i = 0; i < Math.min(w.tiles, 14); i++) {
      const row = document.createElement("div");
      row.className = "mx-2 flex h-8 items-center gap-2.5 px-3";
      row.innerHTML = `<span class="size-4 shrink-0 rounded bg-[var(--surface-3)]"></span><span class="h-2.5 rounded bg-[var(--surface-3)]" style="width:${widths[i % widths.length]}%"></span>`;
      pane.appendChild(row);
    }
  }
  return page;
}

/** A workspace's page in the strip, filled from the live column when it changes. */
function Page({ w, strip, over }: { w: WorkspaceSummary; strip: RefObject<HTMLDivElement | null>; over?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const column = strip.current?.querySelector<HTMLElement>("[data-layers-column]");
    if (column && ref.current) ref.current.replaceChildren(neighbourPage(column, w));
  }, [w.repo, w.title, w.tiles, strip]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div ref={ref} aria-hidden inert data-workspace-page={w.title}
      className={over ? "absolute inset-0 z-10 bg-[var(--color-bg2)]" : "relative w-full shrink-0 snap-center [scroll-snap-stop:always]"} />
  );
}

/** Past the first or last workspace: a dark gap to pull into, as past the last Space. Not a
 *  snap point, so letting go snaps back. */
function Gap({ side }: { side: "start" | "end" }) {
  return (
    <div aria-hidden data-workspace-gap={side} className="w-[35%] shrink-0"
      style={{ background: `linear-gradient(to ${side === "start" ? "left" : "right"}, color-mix(in oklab, var(--color-void) 70%, transparent), var(--color-void))` }} />
  );
}

/** The last list known, so a re-render that has not read it yet still has the neighbours. */
let lastList: WorkspaceSummary[] = [];

/** Wraps the panel's column (`children`, which carries `data-layers-column`). `here` is the open
 *  workspace's repo; `open` switches to another. */
export function WorkspaceStrip({ workspaces, here, open, children }: { workspaces: WorkspaceSummary[]; here: string | null; open: (repo: string) => void; children: ReactNode }) {
  const strip = useRef<HTMLDivElement>(null);
  const centre = useRef<HTMLDivElement>(null);
  const hereRef = useRef(here);
  hereRef.current = here;
  if (workspaces.length >= 2) lastList = workspaces;
  const list = workspaces.length >= 2 ? workspaces : lastList;
  // Where the strip is centred: the workspace shown, or one landed on that is still opening.
  const [at, setAt] = useState<string | null>(here);
  const toOpen = useRef<string | null>(null);
  // The last one swiped to, until it shows: a workspace opened on the way is not where to go back to.
  const wanted = useRef<string | null>(null);
  const giveUp = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Switched some other way (the menu, a shortcut), or the one swiped to is open.
  useEffect(() => {
    if (wanted.current !== null && here !== wanted.current) return;
    wanted.current = null;
    clearTimeout(giveUp.current);
    setAt(here);
  }, [here]);

  const i = list.findIndex((w) => w.repo === at);
  // Two each side: a second swipe begun while the first is still settling has somewhere to go.
  // Every page is a stop that a single swipe cannot pass, so one swipe is one workspace.
  const before = i < 0 ? [] : list.slice(Math.max(0, i - 2), i);
  const after = i < 0 ? [] : list.slice(i + 1, i + 3);
  const current = i >= 0 ? list[i]! : null;
  const pending = at !== here && current !== null;

  // Centre on the current page, in the same frame the pages change: nothing on screen moves.
  const recentre = useCallback(() => {
    const s = strip.current, c = centre.current;
    if (s && c) s.scrollLeft = c.offsetLeft;
  }, []);
  const shape = [...before, ...after].map((w) => w.repo).join("|");
  useLayoutEffect(recentre, [recentre, at, shape]);
  useEffect(() => {
    const s = strip.current;
    if (!s) return;
    const ro = new ResizeObserver(recentre);
    ro.observe(s);
    return () => ro.disconnect();
  }, [recentre]);

  // Open the one landed on once the strip is centred on its page.
  useEffect(() => {
    if (toOpen.current && toOpen.current === at) { const repo = toOpen.current; toOpen.current = null; open(repo); }
  }, [at, open]);

  useEffect(() => {
    const s = strip.current;
    if (!s) return;
    // A snap has settled (fingers up, momentum and snap done): where did it land?
    const settled = () => {
      const c = centre.current;
      if (!c) return;
      const d = s.scrollLeft - c.offsetLeft;
      if (Math.abs(d) < 2) return;
      // Settled on a page: how many along (a swipe begun before the last one settled adds one).
      const k = Math.round(d / c.offsetWidth);
      const to = k < 0 ? before.at(k) ?? null : k > 0 ? after[k - 1] ?? null : null;
      if (to && Math.abs(d - k * c.offsetWidth) < 4) {
        toOpen.current = wanted.current = to.repo;
        setAt(to.repo);
        // One that never opens (gone, refused) hands the strip back to the workspace shown.
        clearTimeout(giveUp.current);
        giveUp.current = setTimeout(() => { wanted.current = null; setAt(hereRef.current); }, 5000);
      }
      else s.scrollTo({ left: c.offsetLeft, behavior: "smooth" });
    };
    s.addEventListener("scrollend", settled);
    return () => s.removeEventListener("scrollend", settled);
  }, [shape]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div ref={strip} data-layers-strip
      className="relative flex-1 min-w-0 flex overflow-x-auto overflow-y-hidden snap-x snap-mandatory overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {i >= 0 && i - before.length === 0 && <Gap side="start" />}
      {before.map((w) => <Page key={w.repo} w={w} strip={strip} />)}
      <div ref={centre} data-layers-centre className="relative w-full shrink-0 min-w-0 flex flex-col snap-center [scroll-snap-stop:always]">
        {children}
        {pending && current && <Page w={current} strip={strip} over />}
      </div>
      {after.map((w) => <Page key={w.repo} w={w} strip={strip} />)}
      {i >= 0 && i + after.length === list.length - 1 && <Gap side="end" />}
    </div>
  );
}
