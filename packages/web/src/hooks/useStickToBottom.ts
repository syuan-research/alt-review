import { useCallback, useEffect, useRef } from "react";

const NEAR_BOTTOM_PX = 120;

/**
 * Alt Theory-style stick-to-bottom hook for streaming chat containers:
 * - Tracks whether the user is within 120px of the bottom.
 * - Only auto-scrolls when content scrollHeight grows while pinned (never hijacks upward reading
 *   or snaps down when collapsing a thinking block).
 */
export function useStickToBottom(resetKey: string | null) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stuckRef = useRef(true);
  const lastHeightRef = useRef(0);

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    stuckRef.current = true;
    el.scrollTop = el.scrollHeight;
    lastHeightRef.current = el.scrollHeight;
  }, []);

  // Re-pin on thread switch
  useEffect(() => {
    stuckRef.current = true;
    lastHeightRef.current = 0;
  }, [resetKey]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const onScroll = () => {
      const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
      stuckRef.current = dist <= NEAR_BOTTOM_PX;
    };

    const syncIfGrew = () => {
      const h = el.scrollHeight;
      const grew = h > lastHeightRef.current;
      lastHeightRef.current = h;
      if (grew && stuckRef.current) {
        el.scrollTop = h;
      }
    };

    el.addEventListener("scroll", onScroll, { passive: true });
    lastHeightRef.current = el.scrollHeight;

    const mut = new MutationObserver(syncIfGrew);
    mut.observe(el, { childList: true, subtree: true, characterData: true });

    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(syncIfGrew)
        : null;
    ro?.observe(el);

    return () => {
      el.removeEventListener("scroll", onScroll);
      mut.disconnect();
      ro?.disconnect();
    };
  }, [resetKey]);

  return { scrollRef, scrollToBottom };
}
