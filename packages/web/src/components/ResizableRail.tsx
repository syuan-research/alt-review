import React, { useCallback, useRef, useState } from "react";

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
  children,
}) => {
  const [dragging, setDragging] = useState(false);
  const dragState = useRef<{ startX: number; startWidth: number } | null>(null);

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
      const target = e.target as HTMLElement;
      if (
        target.closest("button, input, textarea, select, a, .f-row, .wc-note, .eg-row, .inline-panel-box")
      ) {
        return;
      }
      onFoldChange(true);
    },
    [onFoldChange],
  );

  return (
    <aside
      data-testid={testId}
      className={`rail-col ${className}${folded ? " folded" : ""}`}
      style={folded ? undefined : { width }}
      onClick={folded ? () => onFoldChange(false) : undefined}
      title={folded ? `展开${foldLabel}` : undefined}
    >
      <div className="fold-strip" aria-label={`展开${foldLabel}`}>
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
            e.stopPropagation();
            onFoldChange(true);
          }}
          title="拖动调整宽度（拖窄或双击即可折叠）"
        />
      )}
    </aside>
  );
};
