/** Which side of a row a dragged row lands on. */
export type Edge = "before" | "after";

/** `list` with `id` moved just before or just after `target`. The same array when nothing moves. */
export function moveNextTo<T extends { id: string }>(list: T[], id: string, target: string, edge: Edge): T[] {
  const from = list.findIndex((t) => t.id === id);
  if (from < 0 || id === target || !list.some((t) => t.id === target)) return list;
  const rest = list.filter((t) => t.id !== id);
  const at = rest.findIndex((t) => t.id === target) + (edge === "after" ? 1 : 0);
  if (at === from) return list;
  return [...rest.slice(0, at), list[from]!, ...rest.slice(at)];
}
