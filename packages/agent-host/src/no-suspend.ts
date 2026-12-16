/** Ctrl+Z: the byte, or the key as the kitty keyboard protocol sends it. */
const SUSPEND = /\x1a|\x1b\[122;5(?::\d)?u/;

/** A session runs its program with no shell in front, so a program that stops itself on Ctrl+Z
 *  has no `fg` to bring it back. Its process group is continued once it has stopped; a shell's
 *  own jobs run in groups of their own and stay the shell's to manage. */
export function continueAfterSuspend(pid: number, data: string, signal: (pid: number, sig: NodeJS.Signals) => void = (p, s) => process.kill(p, s)): void {
  if (process.platform === "win32" || !SUSPEND.test(data)) return;
  for (const ms of [100, 500, 1500]) {
    setTimeout(() => { try { signal(-pid, "SIGCONT"); } catch { /* gone */ } }, ms).unref?.();
  }
}
