import type { Terminal } from "@xterm/xterm";

/**
 * A program that reads the wheel itself (Claude Code fullscreen, pi, vim, less) gets one step per
 * wheel event from xterm, however far the wheel turned. Turn each event into as many one-line
 * events as the same wheel scrolls the scrollback, and let xterm encode each of them.
 */
export function attachProgramWheel(term: Terminal): void {
  const replayed = new WeakSet<Event>();
  let partial = 0;
  let direction = 0;

  const linesFor = (ev: WheelEvent): number => {
    const sign = Math.sign(ev.deltaY);
    if (sign !== direction) partial = 0;
    direction = sign;
    const fast = ev.altKey ? term.options.fastScrollSensitivity ?? 5 : 1;
    const amount = Math.abs(ev.deltaY) * (term.options.scrollSensitivity ?? 1) * fast;
    let rows = amount;
    if (ev.deltaMode === WheelEvent.DOM_DELTA_PAGE) rows = amount * term.rows;
    else if (ev.deltaMode === WheelEvent.DOM_DELTA_PIXEL) {
      const screen = term.element?.querySelector<HTMLElement>(".xterm-screen");
      const cell = screen && term.rows > 0 ? screen.clientHeight / term.rows : 0;
      if (cell <= 0) return 0;
      rows = amount / cell;
    }
    partial += rows;
    const whole = Math.trunc(partial);
    partial -= whole;
    return whole * sign;
  };

  term.attachCustomWheelEventHandler((ev) => {
    if (replayed.has(ev)) return true;
    const programReadsWheel = term.modes.mouseTrackingMode !== "none" || term.buffer.active.type === "alternate";
    if (!programReadsWheel || ev.deltaY === 0 || ev.shiftKey || ev.ctrlKey || ev.metaKey) return true;
    ev.preventDefault();
    ev.stopPropagation();
    const lines = linesFor(ev);
    const steps = Math.min(Math.abs(lines), term.rows);
    const target = ev.currentTarget;
    if (!(target instanceof EventTarget)) return false;
    for (let i = 0; i < steps; i++) {
      const one = new WheelEvent("wheel", {
        deltaY: Math.sign(lines),
        deltaMode: WheelEvent.DOM_DELTA_LINE,
        clientX: ev.clientX,
        clientY: ev.clientY,
        screenX: ev.screenX,
        screenY: ev.screenY,
        bubbles: true,
        cancelable: true,
      });
      replayed.add(one);
      target.dispatchEvent(one);
    }
    return false;
  });
}
