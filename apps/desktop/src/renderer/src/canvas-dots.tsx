import { useEffect, useRef } from "react";
import { useStoreApi } from "@xyflow/react";

/** The canvas's dot grid. A pan only slides this layer on the GPU (a transform by the pan modulo
 *  one gap), so the window is not repainted every frame; only a zoom redraws the dots. */
export function CanvasDots({ gap, size }: { gap: number; size: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const store = useStoreApi();
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let zoom = Number.NaN;
    let shown: readonly number[] | null = null;
    const apply = (t: readonly [number, number, number]) => {
      if (t === shown) return;
      shown = t;
      const [x, y, k] = t;
      const step = gap * k;
      if (k !== zoom) {
        zoom = k;
        el.style.backgroundSize = `${step}px ${step}px`;
        el.style.setProperty("--dot-radius", `${Math.max((size * k) / 2, 0.5)}px`);
      }
      el.style.transform = `translate3d(${(x % step) - step}px, ${(y % step) - step}px, 0)`;
    };
    apply(store.getState().transform);
    return store.subscribe((s) => apply(s.transform));
  }, [store, gap, size]);
  return <div ref={ref} className="react-flow__background canvas-dots" aria-hidden />;
}
