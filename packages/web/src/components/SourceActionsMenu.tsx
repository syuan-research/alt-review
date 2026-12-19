import { useI18n } from "../i18n/index.js";
import React, { useEffect, useRef } from "react";
import type { CodeLabelDisplayMode } from "./MarkdownText.js";
import { RoundPanelContent, type ReadingRoundsModel } from "./ReadingRounds.js";

export interface SourceActionsMenuProps {
  sourceId: string;
  reading: ReadingRoundsModel;
  isDocument: boolean;
  isPdf?: boolean;
  pdfViewMode?: "original" | "reflow" | "text";
  primaryWholeQuotationId: string | null;
  onWholeSourceCode: (existingQuotationId: string | null, anchorRect: DOMRect) => void;
  changed?: boolean;
  checkingUpdate?: boolean;
  onCheckUpdate?: () => void;
  onSyncUpdate?: () => void;
  onOpenOriginal?: () => void;
  onCopySourceRef?: () => void;
  canResegment?: boolean;
  resegmenting?: boolean;
  onForkResegment?: () => void;
  scanAllMargin?: boolean;
  showScanMargin?: boolean;
  onToggleScanMargin?: () => void;
  codeLabelMode?: CodeLabelDisplayMode;
  showCodeLabelMode?: boolean;
  onCycleCodeLabelMode?: () => void;
  onSwitchToTextView?: () => void;
  showUpgradeCanonical?: boolean;
  onUpgradeCanonical?: () => void;
  upgradingCanonical?: boolean;
  evalMode?: boolean;
  sourceVerdict?: "pass" | "fail" | null;
  showVerdict?: boolean;
  onUpdateVerdict?: (v: "pass" | "fail" | null) => void;
}

export const SourceActionsMenu: React.FC<SourceActionsMenuProps> = ({
  sourceId,
  reading,
  isDocument,
  isPdf = false,
  pdfViewMode,
  primaryWholeQuotationId,
  onWholeSourceCode,
  changed = false,
  checkingUpdate = false,
  onCheckUpdate,
  onSyncUpdate,
  onOpenOriginal,
  onCopySourceRef,
  canResegment = false,
  resegmenting = false,
  onForkResegment,
  scanAllMargin = false,
  showScanMargin = false,
  onToggleScanMargin,
  codeLabelMode = "none",
  showCodeLabelMode = false,
  onCycleCodeLabelMode,
  onSwitchToTextView,
  showUpgradeCanonical = false,
  onUpgradeCanonical,
  upgradingCanonical = false,
  evalMode = false,
  sourceVerdict = null,
  showVerdict = false,
  onUpdateVerdict,
}: SourceActionsMenuProps) => {
  const { t: __t } = useI18n();
  const detailsRef = useRef<HTMLDetailsElement | null>(null);
  const close = () => {
    if (detailsRef.current) detailsRef.current.open = false;
  };
  const roundMarked = reading.rounds.some((r) => Boolean(r.files[sourceId]));
  const wholeLabel = isDocument || isPdf ? __t("k1289") : __t("k1290");
  const hasDisplaySection =
    (showScanMargin && Boolean(onToggleScanMargin)) ||
    (showCodeLabelMode && Boolean(onCycleCodeLabelMode));

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!detailsRef.current?.open) return;
      if (!detailsRef.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && detailsRef.current?.open) close();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  return (
    <details className="source-actions-menu" ref={detailsRef} onClick={(e) => e.stopPropagation()}>
      <summary
        className="source-actions-btn"
        data-testid="source-actions-btn"
        title={__t("k1324")}
        aria-label={__t("k1325")}
      >
        <span aria-hidden="true">⋯</span>
        {roundMarked && <span className="sa-dot" title={__t("k1327")} aria-hidden="true" />}
      </summary>
      <div className="source-actions-panel">
        <div className="sa-section">
          <div className="sa-section-label">{__t("k1014")}</div>
          <RoundPanelContent model={reading} file={sourceId} />
        </div>
        <div className="sa-sep" />
        <button
          type="button"
          className="sa-item"
          data-testid="whole-source-code-btn"
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            close();
            onWholeSourceCode(primaryWholeQuotationId, rect);
          }}
        >
          {wholeLabel}
        </button>
        {changed && onSyncUpdate ? (
          <button
            type="button"
            className="sa-item"
            onClick={() => {
              close();
              onSyncUpdate();
            }}
          >
            {__t("k0146")}
          </button>
        ) : onCheckUpdate && (
          <button
            type="button"
            className="sa-item"
            data-testid="check-source-update-btn"
            disabled={checkingUpdate}
            onClick={() => {
              close();
              onCheckUpdate();
            }}
          >
            {checkingUpdate ? __t("k0147") : __t("k0148")}
          </button>
        )}
        {onOpenOriginal && (
          <button
            type="button"
            className="sa-item"
            data-testid="open-original-file-btn"
            title={__t("k1291")}
            onClick={() => {
              close();
              onOpenOriginal();
            }}
          >
            {__t("k0904")}
          </button>
        )}
        {onCopySourceRef && (
          <button
            type="button"
            className="sa-item"
            data-testid="copy-source-ref-btn"
            title={__t("k1292")}
            onClick={() => {
              close();
              onCopySourceRef();
            }}
          >
            {__t("k1293")}
          </button>
        )}
        {isDocument && canResegment && onForkResegment && (
          <button
            type="button"
            className="sa-item"
            data-testid="resegment-doc-btn"
            disabled={resegmenting}
            title={__t("k1294")}
            onClick={() => {
              close();
              onForkResegment();
            }}
          >
            {resegmenting ? __t("k1295") : __t("k1296")}
          </button>
        )}
        {isPdf && pdfViewMode !== "text" && onSwitchToTextView && (
          <button
            type="button"
            className="sa-item"
            data-testid="pdf-switch-text-btn"
            onClick={() => {
              close();
              onSwitchToTextView();
            }}
          >
            {__t("k0149")}
          </button>
        )}
        {showUpgradeCanonical && onUpgradeCanonical && (
          <button
            type="button"
            className="sa-item"
            data-testid="pdf-upgrade-canonical-btn"
            disabled={upgradingCanonical}
            title={__t("k0993")}
            onClick={() => {
              close();
              onUpgradeCanonical();
            }}
          >
            {upgradingCanonical ? __t("k0994") : __t("k0995")}
          </button>
        )}
        {evalMode && showVerdict && onUpdateVerdict && (
          <>
            <div className="sa-sep" />
            <div className="sa-verdict-row">
              <button
                type="button"
                className={`sa-item sa-verdict${sourceVerdict === "pass" ? " active" : ""}`}
                data-testid="pdf-verdict-pass-btn"
                aria-pressed={sourceVerdict === "pass"}
                title={__t("k1284")}
                onClick={() => {
                  close();
                  onUpdateVerdict(sourceVerdict === "pass" ? null : "pass");
                }}
              >
                Pass
              </button>
              <button
                type="button"
                className={`sa-item sa-verdict${sourceVerdict === "fail" ? " active" : ""}`}
                data-testid="pdf-verdict-fail-btn"
                aria-pressed={sourceVerdict === "fail"}
                title={__t("k1285")}
                onClick={() => {
                  close();
                  onUpdateVerdict(sourceVerdict === "fail" ? null : "fail");
                }}
              >
                Fail
              </button>
            </div>
          </>
        )}
        {hasDisplaySection && (
          <>
            <div className="sa-sep" />
            <div className="sa-section-label">{__t("k1326")}</div>
            {showScanMargin && onToggleScanMargin && (
              <button
                type="button"
                className={`sa-item${scanAllMargin ? " active" : ""}`}
                data-testid="toggle-scan-margin"
                title={__t("k0150")}
                aria-pressed={scanAllMargin}
                onClick={() => {
                  close();
                  onToggleScanMargin();
                }}
              >
                {__t("k0151")}
              </button>
            )}
            {showCodeLabelMode && onCycleCodeLabelMode && (
              <button
                type="button"
                className={`sa-item${codeLabelMode !== "none" ? " active" : ""}`}
                data-testid="code-label-mode-btn"
                title={__t("k0152")}
                onClick={() => {
                  close();
                  onCycleCodeLabelMode();
                }}
              >
                {codeLabelMode === "none"
                  ? __t("k0153")
                  : codeLabelMode === "short"
                    ? __t("k0154")
                    : __t("k0155")}
              </button>
            )}
          </>
        )}
      </div>
    </details>
  );
};

SourceActionsMenu.displayName = "SourceActionsMenu";
