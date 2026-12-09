import { useCallback, useEffect, useRef, useState } from "react";
import { loadLocalReadingPosition, saveLocalReadingPosition } from "../utils.js";

/**
 * Local-only Dual Reading Position hook (stored strictly in localStorage, NEVER in OneDrive meta.json).
 * Keeps callback identities permanently stable via refs so TurnRow's React.memo is never invalidated,
 * and avoids React.StrictMode side effects inside state updaters or cross-source stale closures.
 */
export function useReadingPosition(activeSlug: string | null, activeSourceId: string | null) {
  const [focusedTurn, setFocusedTurn] = useState<number>(1);
  const [lastJumpFromTurn, setLastJumpFromTurn] = useState<number | null>(null);

  const slugRef = useRef<string | null>(activeSlug);
  const sourceIdRef = useRef<string | null>(activeSourceId);
  const focusedRef = useRef<number>(1);
  const jumpFromRef = useRef<number | null>(null);

  useEffect(() => {
    slugRef.current = activeSlug;
    sourceIdRef.current = activeSourceId;
  }, [activeSlug, activeSourceId]);

  const persist = useCallback((slug: string | null, sourceId: string | null, readingTurn: number, jumpFrom: number | null) => {
    if (!slug || !sourceId) return;
    saveLocalReadingPosition(slug, sourceId, {
      readingTurn,
      lastJumpFromTurn: jumpFrom,
      updatedAt: Date.now(),
    });
  }, []);

  const restoreForSource = useCallback(
    (slug: string, sourceId: string, validTurns: ReadonlySet<number>, fallbackTurn: number, forcedTurn?: number | null) => {
      slugRef.current = slug;
      sourceIdRef.current = sourceId;
      const saved = loadLocalReadingPosition(slug, sourceId);
      const restoredTurn = saved && validTurns.has(saved.readingTurn) ? saved.readingTurn : null;
      const targetTurn = forcedTurn ?? restoredTurn ?? fallbackTurn;
      const nextJumpFrom =
        saved?.lastJumpFromTurn && validTurns.has(saved.lastJumpFromTurn) && saved.lastJumpFromTurn !== targetTurn
          ? saved.lastJumpFromTurn
          : null;
      focusedRef.current = targetTurn;
      jumpFromRef.current = nextJumpFrom;
      setFocusedTurn(targetTurn);
      setLastJumpFromTurn(nextJumpFrom);
      return { targetTurn, shouldScroll: Boolean(forcedTurn || (restoredTurn && restoredTurn !== fallbackTurn)) };
    },
    [],
  );

  const focusTurn = useCallback(
    (turnIdx: number) => {
      focusedRef.current = turnIdx;
      setFocusedTurn(turnIdx);
      persist(slugRef.current, sourceIdRef.current, turnIdx, jumpFromRef.current);
    },
    [persist],
  );

  const jumpToTurn = useCallback(
    (turnIdx: number) => {
      const prev = focusedRef.current;
      const nextJumpFrom = Math.abs(turnIdx - prev) >= 2 ? prev : jumpFromRef.current;
      focusedRef.current = turnIdx;
      jumpFromRef.current = nextJumpFrom;
      setFocusedTurn(turnIdx);
      setLastJumpFromTurn(nextJumpFrom);
      persist(slugRef.current, sourceIdRef.current, turnIdx, nextJumpFrom);
      const el = document.getElementById(`turn-${turnIdx}`);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    },
    [persist],
  );

  const returnToReadingSpot = useCallback(() => {
    const target = jumpFromRef.current;
    if (target === null) return;
    focusedRef.current = target;
    jumpFromRef.current = null;
    setFocusedTurn(target);
    setLastJumpFromTurn(null);
    persist(slugRef.current, sourceIdRef.current, target, null);
    document.getElementById(`turn-${target}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [persist]);

  const dismissJumpPill = useCallback(() => {
    jumpFromRef.current = null;
    setLastJumpFromTurn(null);
    persist(slugRef.current, sourceIdRef.current, focusedRef.current, null);
  }, [persist]);

  return {
    focusedTurn,
    lastJumpFromTurn,
    restoreForSource,
    focusTurn,
    jumpToTurn,
    returnToReadingSpot,
    dismissJumpPill,
  };
}
