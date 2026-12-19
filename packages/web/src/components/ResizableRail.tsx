import { useI18n } from "../i18n/index.js";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { isBlankDoubleClick } from "../lib/blankDoubleClick.js";

const IDLE_DIM_DELAY_MS = 30_000;

interface ResizableRailProps {
  className: string;
  side: "left" | "right";
  folded: boolean;
  onFoldChange: (folded: boolean) => void;
  width: number;
  minWidth?: number;
  maxWidth?: number;
  foldThreshold?: number;
  onWidthChange: (width: number) => void;
  foldLabel: string;
  testId?: string;
  /** Opt-in Alt Theory-style 30s idle dim (used ONLY on leftmost source rail, NEVER on CodeTree). */
  idleDim?: boolean;
  children: React.ReactNode;
}

export const ResizableRail: React.FC<ResizableRailProps> = ({
  className,
  side,
  folded,
  onFoldChange,
  width,
  minWidth = 175,
  maxWidth = 460,
  foldThreshold = 108,
  onWidthChange,
  foldLabel,
  testId,
  idleDim = false,
  children,
}) => {
  const { t: __t } = useI18n();
  const [dragging, setDragging] = useState(false);
  const [dimmed, setDimmed] = useState(false);
  const hoveredRef = useRef(false);
  const focusedRef = useRef(false);
  const dimTimerRef = useRef<number | null>(null);
  const dragState = useRef<{ startX: number; startWidth: number } | null>(null);

  const scheduleIdleDim = useCallback(() => {
    if (dimTimerRef.current) window.clearTimeout(dimTimerRef.current);
    dimTimerRef.current = null;
    if (!idleDim || folded || hoveredRef.current || focusedRef.current) {
      setDimmed(false);
      return;
    }
    dimTimerRef.current = window.setTimeout(() => {
      if (!hoveredRef.current && !focusedRef.current) setDimmed(true);
    }, IDLE_DIM_DELAY_MS);
  }, [idleDim, folded]);

  useEffect(() => {
    scheduleIdleDim();
    return () => {
      if (dimTimerRef.current) window.clearTimeout(dimTimerRef.current);
    };
  }, [scheduleIdleDim]);

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (folded) return;
      e.preventDefault();
      e.stopPropagation();
      dragState.current = { startX: e.clientX, startWidth: width };
      setDragging(true);

      const handleMove = (ev: PointerEvent) => {
        if (!dragState.current) return;
        const dx = ev.clientX - dragState.current.startX;
        const next = side === "left" ? dragState.current.startWidth + dx : dragState.current.startWidth - dx;
        if (next < foldThreshold) {
          onFoldChange(true);
          cleanup();
          return;
        }
        onWidthChange(Math.max(minWidth, Math.min(maxWidth, Math.round(next))));
      };

      const cleanup = () => {
        dragState.current = null;
        setDragging(false);
        window.removeEventListener("pointermove", handleMove);
        window.removeEventListener("pointerup", cleanup);
        window.removeEventListener("pointercancel", cleanup);
      };

      window.addEventListener("pointermove", handleMove);
      window.addEventListener("pointerup", cleanup);
      window.addEventListener("pointercancel", cleanup);
    },
    [folded, width, side, foldThreshold, minWidth, maxWidth, onFoldChange, onWidthChange],
  );

  const onDoubleClickBlank = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!isBlankDoubleClick(e)) return;
      onFoldChange(true);
    },
    [onFoldChange],
  );

  return (
    <aside
      data-testid={testId}
      className={`rail-col ${className}${folded ? " folded" : ""}${idleDim && dimmed && !folded ? " is-idle-dim" : ""}`}
      style={folded ? undefined : { width }}
      onClick={folded ? () => onFoldChange(false) : undefined}
      onMouseEnter={() => {
        hoveredRef.current = true;
        setDimmed(false);
        if (dimTimerRef.current) window.clearTimeout(dimTimerRef.current);
      }}
      onMouseLeave={() => {
        hoveredRef.current = false;
        scheduleIdleDim();
      }}
      onFocusCapture={() => {
        focusedRef.current = true;
        setDimmed(false);
        if (dimTimerRef.current) window.clearTimeout(dimTimerRef.current);
      }}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          focusedRef.current = false;
          scheduleIdleDim();
        }
      }}
      title={folded ? __t("k1019", { v0: foldLabel }) : undefined}
    >
      <div className="fold-strip" aria-label={__t("k1019", { v0: foldLabel })}>
        <span className="fold-vert-label">{foldLabel}</span>
        <div className="fold-pill-bar" />
      </div>
      <div className="rail-inner" onDoubleClick={onDoubleClickBlank}>
        {children}
      </div>
      {!folded && (
        <div
          className={`pane-handle ${side === "left" ? "on-right" : "on-left"}${dragging ? " dragging" : ""}`}
          onPointerDown={onPointerDown}
          onDoubleClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            window.getSelection()?.removeAllRanges();
            onFoldChange(true);
          }}
          title={__t("k1020")}
        />
      )}
    </aside>
  );
};
