import { useI18n } from "../i18n/index.js";
import React from "react";
import { SourceActionsMenu, type SourceActionsMenuProps } from "./SourceActionsMenu.js";

interface PdfSlimBarProps {
  pdfViewMode: "original" | "reflow" | "text";
  onSelectMode: (mode: "original" | "reflow") => void;
  returnToSheet: boolean;
  onReturnSheet: () => void;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  currentPage: number;
  pageCount: number;
  onOpenDual: () => void;
  onToolbarSlotChange: (el: HTMLDivElement | null) => void;
  sourceActions: SourceActionsMenuProps;
}

export const PdfSlimBar: React.FC<PdfSlimBarProps> = ({
  pdfViewMode,
  onSelectMode,
  returnToSheet,
  onReturnSheet,
  collapsed,
  onCollapsedChange,
  currentPage,
  pageCount,
  onOpenDual,
  onToolbarSlotChange,
  sourceActions,
}) => {
  const { t: __t } = useI18n();

  if (collapsed) {
    return (
      <button
        type="button"
        className="pdf-collapsed-chip"
        data-testid="pdf-collapsed-chip"
        onClick={() => onCollapsedChange(false)}
        title={__t("k1320", { v0: currentPage, v1: pageCount })}
        aria-label={__t("k1320", { v0: currentPage, v1: pageCount })}
      >
        <span>p.{currentPage}/{pageCount}</span>
        <span aria-hidden="true">▾</span>
      </button>
    );
  }

  return (
    <div className="pdf-slim-bar" data-testid="pdf-slim-bar" aria-label={__t("k1330")}>
      <div className="pdf-slim-left">
        {returnToSheet && (
          <button
            type="button"
            className="pdf-slim-btn"
            data-testid="return-sheet-btn"
            onClick={onReturnSheet}
          >
            {__t("k0140")}
          </button>
        )}
        <div className="pdf-mode-seg" role="group" aria-label={__t("k1332")}>
          <button
            type="button"
            className={`pdf-slim-btn${pdfViewMode === "original" ? " active" : ""}`}
            aria-pressed={pdfViewMode === "original"}
            data-testid="pdf-view-mode-btn"
            onClick={() => onSelectMode("original")}
          >
            {__t("k0141")}
          </button>
          <button
            type="button"
            className={`pdf-slim-btn${pdfViewMode === "reflow" ? " active" : ""}`}
            aria-pressed={pdfViewMode === "reflow"}
            data-testid="pdf-switch-reflow"
            onClick={() => onSelectMode("reflow")}
          >
            {__t("k0142")}
          </button>
        </div>
        {pdfViewMode === "text" && <span className="pdf-text-chip">{__t("k0143")}</span>}
      </div>

      {pdfViewMode === "original" && (
        <div className="pdf-slim-mid" ref={onToolbarSlotChange} />
      )}

      <div className="pdf-slim-right">
        <button
          type="button"
          className="pdf-slim-icon-btn"
          data-testid="pdf-open-dual-btn"
          onClick={onOpenDual}
          title={__t("k0127")}
          aria-label={__t("k0128")}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
            <rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1" />
            <path d="M8 2.8V13.2" />
          </svg>
        </button>
        <SourceActionsMenu {...sourceActions} />
        <button
          type="button"
          className="pdf-slim-icon-btn"
          data-testid="pdf-bar-toggle-btn"
          onClick={() => onCollapsedChange(true)}
          title={__t("k1319")}
          aria-label={__t("k1319")}
        >
          <span aria-hidden="true">▴</span>
        </button>
      </div>
    </div>
  );
};

PdfSlimBar.displayName = "PdfSlimBar";
