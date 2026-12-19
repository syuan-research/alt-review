import { useI18n } from "../i18n/index.js";
import React, { useMemo, useRef, useState } from "react";
import type { TurnOutlineEntry } from "@alt-review/core";
import { formatDuration, roleLabel } from "../utils.js";

export type NavSnapSide = "left" | "right";
export type DshDockMode = "collapsed" | "attached" | "top";
export type DshScaleMode = "sequence" | "duration";

interface CoupledNavPairProps {
  turnOutline: TurnOutlineEntry[];
  focusedTurn: number;
  hoveredTurn?: number | null;
  isDocument?: boolean;
  aiEnabled: boolean;
  snapSide: NavSnapSide;
  onToggleSnapSide: () => void;
  dshDock: DshDockMode;
  onChangeDshDock: (dock: DshDockMode) => void;
  dshScale: DshScaleMode;
  onChangeDshScale: (scale: DshScaleMode) => void;
  onJumpTurn: (turnIdx: number) => void;
  rangeFilter: [number, number] | null;
  onSetRangeFilter: (range: [number, number] | null) => void;
}

const RAINBOW_BAR_GRADIENT =
  "linear-gradient(180deg, #b85d56 0%, #c48a3a 25%, #4d8a5e 50%, #4a78a8 75%, #8a639c 100%)";

function scrubBarBackground(colors: readonly string[]): string | null {
  if (colors.length === 0) return null;
  if (colors.length === 1) return colors[0];
  if (colors.length > 4) return RAINBOW_BAR_GRADIENT;
  const step = 100 / colors.length;
  const stops = colors.map((col, idx) => {
    const a = (idx * step).toFixed(1);
    const b = ((idx + 1) * step).toFixed(1);
    return `${col} ${a}%, ${col} ${b}%`;
  });
  return `linear-gradient(180deg, ${stops.join(", ")})`;
}

function segmentColor(t: TurnOutlineEntry): string {
  if (t.tool_error_count > 0) return "#a84a42";
  if (t.code_colors.length > 0) return t.code_colors[0];
  if (t.role === "user") return "#466a94";
  if (t.tool_count > 0) return "#3a7a75";
  return "#a3a3a8";
}

function computeDshSegments(turnOutline: TurnOutlineEntry[], scale: DshScaleMode) {
  if (turnOutline.length === 0) return [];
  const hasRealDuration = turnOutline.some((t) => typeof t.duration_ms === "number" && t.duration_ms > 0);
  const useDuration = scale === "duration" && hasRealDuration;
  const weights = turnOutline.map((t) => {
    if (!useDuration) return 1;
    return typeof t.duration_ms === "number" && t.duration_ms > 0 ? t.duration_ms : 250;
  });
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  let cursor = 0;
  return turnOutline.map((t, idx) => {
    const pct = (weights[idx] / total) * 100;
    const start = cursor;
    cursor += pct;
    return {
      entry: t,
      start,
      size: Math.max(pct, 0.8),
      color: segmentColor(t),
    };
  });
}

/**
 * Bound Navigation Pair:
 * Alt Theory ScrubRail (ticks + code color bars + AI hollow dots)
 * + attached collapsible DSH sequence/duration strip.
 * Snaps together to LEFT edge or RIGHT edge of the center reading column!
 */
export const CoupledNavPair: React.FC<CoupledNavPairProps> = React.memo(
  ({
    turnOutline,
    focusedTurn,
    hoveredTurn = null,
    isDocument = false,
    aiEnabled,
    snapSide,
    onToggleSnapSide,
    dshDock,
    onChangeDshDock,
    dshScale,
    onChangeDshScale,
    onJumpTurn,
    rangeFilter,
    onSetRangeFilter,
  }) => {
  const { t: __t } = useI18n();
    const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
    const lastTipKey = useRef<string>("");

    const segments = useMemo(
      () => computeDshSegments(turnOutline, dshScale),
      [turnOutline, dshScale],
    );

    const showTip = (entry: TurnOutlineEntry, e: React.MouseEvent) => {
      const dur = formatDuration(entry.duration_ms);
      const prefix = isDocument ? `§${entry.turn_idx}` : `#${entry.turn_idx} ${roleLabel(entry.role)}`;
      const colorNote = entry.code_colors.length > 1 ? __t("k0500", { v0: entry.code_colors.length }) : "";
      const text = `${prefix}${dur ? ` (${dur})` : ""}${colorNote} · ${entry.preview_60 || __t("k0501")}`;
      const key = `${entry.turn_idx}`;
      if (lastTipKey.current === key && tip) return;
      lastTipKey.current = key;
      const x = snapSide === "right" ? Math.max(12, e.clientX - 310) : Math.min(window.innerWidth - 312, e.clientX + 16);
      const y = Math.max(12, Math.min(window.innerHeight - 40, e.clientY - 12));
      setTip({ text, x, y });
    };

    const hideTip = () => {
      if (!lastTipKey.current) return;
      lastTipKey.current = "";
      setTip(null);
    };

    if (turnOutline.length === 0) return null;

    return (
      <>
        <div
          className={`nav-pair ${snapSide === "right" ? "snap-right" : "snap-left"}`}
          data-testid="coupled-nav-pair"
          data-snap={snapSide}
        >
          {/* Sleek ScrubRail */}
          <div className="scrub-bar">
            <div className="nav-micro-controls">
              <button
                type="button"
                className="nav-tiny-btn"
                data-testid="nav-snap-toggle"
                onClick={onToggleSnapSide}
                title={snapSide === "right" ? __t("k0502") : __t("k0503")}
              >
                ⇄
              </button>
              <button
                type="button"
                className={`nav-tiny-btn${dshDock === "attached" ? " active" : ""}`}
                data-testid="dsh-toggle-btn"
                onClick={() =>
                  onChangeDshDock(dshDock === "attached" ? "collapsed" : "attached")
                }
                title={dshDock === "attached" ? __t("k0504") : __t("k0505")}
              >
                ▤
              </button>
            </div>

            <div className="scrub-ticks" onMouseLeave={hideTip}>
              {turnOutline.map((t) => {
                const isActive = focusedTurn === t.turn_idx;
                const isHovered = hoveredTurn === t.turn_idx;
                const barBg = scrubBarBackground(t.code_colors);
                const isMultiColor = t.code_colors.length > 1;
                return (
                  <div
                    key={t.turn_idx}
                    className={`s-slot${!isDocument && t.role === "user" ? " is-user" : ""}${isActive ? " active" : ""}${isHovered ? " hovered" : ""}`}
                    onClick={() => onJumpTurn(t.turn_idx)}
                    onMouseEnter={(e) => showTip(t, e)}
                  >
                    {barBg && (
                      <span
                        className={`s-cbar${isMultiColor ? " multi" : ""}`}
                        style={{ background: barBg }}
                      />
                    )}
                    <span className="s-line" />
                    {aiEnabled && t.pending_ai_count > 0 && <span className="s-aidot" />}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Attached collapsible DSH sequence/duration band */}
          {dshDock === "attached" && (
            <div className="dsh-attached" data-testid="dsh-attached">
              <div className="dsh-mini-head">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span>{__t("k0506")}</span>
                  <button
                    type="button"
                    className="micro-btn"
                    style={{ height: 16, fontSize: 10, padding: "0 3px" }}
                    onClick={() => onChangeDshDock("top")}
                    title={__t("k0507")}
                  >
                    {__t("k0508")}
                  </button>
                </div>
                <div className="dsh-mode-row">
                  <button
                    type="button"
                    className={dshScale === "sequence" ? "active" : ""}
                    onClick={() => onChangeDshScale("sequence")}
                  >
                    {__t("k0509")}
                  </button>
                  <button
                    type="button"
                    className={dshScale === "duration" ? "active" : ""}
                    onClick={() => onChangeDshScale("duration")}
                  >
                    {__t("k0510")}
                  </button>
                </div>
              </div>

              <div className="dsh-v-tracks" onMouseLeave={hideTip}>
                <div className="dsh-v-col">
                  {segments.map(({ entry, start, size, color }) => {
                    const inFilter =
                      !rangeFilter ||
                      (entry.turn_idx >= rangeFilter[0] && entry.turn_idx <= rangeFilter[1]);
                    return (
                      <div
                        key={entry.turn_idx}
                        className={`dsh-v-seg${focusedTurn === entry.turn_idx ? " active" : ""}`}
                        style={{
                          top: `${start}%`,
                          height: `calc(${size}% - 1px)`,
                          background: color,
                          opacity: inFilter ? 0.85 : 0.22,
                        }}
                        onClick={(e) => {
                          if (e.shiftKey) {
                            const lo = Math.min(focusedTurn, entry.turn_idx);
                            const hi = Math.max(focusedTurn, entry.turn_idx);
                            onSetRangeFilter([lo, hi]);
                          } else {
                            onJumpTurn(entry.turn_idx);
                          }
                        }}
                        onMouseEnter={(e) => showTip(entry, e)}
                      />
                    );
                  })}
                </div>
              </div>
              {rangeFilter && (
                <button
                  type="button"
                  className="flat-btn"
                  style={{ height: 20, fontSize: 10 }}
                  onClick={() => onSetRangeFilter(null)}
                >
                  {__t("k0511")}
                </button>
              )}
            </div>
          )}
        </div>

        {tip && (
          <div className="scrub-tip" style={{ left: tip.x, top: tip.y }}>
            {tip.text}
          </div>
        )}
      </>
    );
  },
);

CoupledNavPair.displayName = "CoupledNavPair";

/* ==================== OPTIONAL TOP HORIZONTAL DSH DOCK ==================== */

interface TopDshDockProps {
  turnOutline: TurnOutlineEntry[];
  focusedTurn: number;
  dshScale: DshScaleMode;
  onChangeDshScale: (scale: DshScaleMode) => void;
  onChangeDshDock: (dock: DshDockMode) => void;
  onJumpTurn: (turnIdx: number) => void;
}

export const TopDshDock: React.FC<TopDshDockProps> = React.memo(
  ({
    turnOutline,
    focusedTurn,
    dshScale,
    onChangeDshScale,
    onChangeDshDock,
    onJumpTurn,
  }) => {
  const { t: __t } = useI18n();
    const segments = useMemo(
      () => computeDshSegments(turnOutline, dshScale),
      [turnOutline, dshScale],
    );

    return (
      <div className="dsh-top-dock" data-testid="dsh-top-dock">
        <div className="dsh-h-bar">
          <span style={{ fontSize: 11, color: "var(--text-3)", whiteSpace: "nowrap" }}>
            {__t("k0506")}
          </span>
          <div className="dsh-h-track">
            {segments.map(({ entry, size, color }) => (
              <div
                key={entry.turn_idx}
                className={`dsh-h-seg${focusedTurn === entry.turn_idx ? " active" : ""}`}
                style={{ width: `${size}%`, background: color, opacity: 0.85 }}
                title={`#${entry.turn_idx} ${roleLabel(entry.role)}`}
                onClick={() => onJumpTurn(entry.turn_idx)}
              />
            ))}
          </div>
          <button
            type="button"
            className={`filter-chip${dshScale === "sequence" ? " active" : ""}`}
            onClick={() => onChangeDshScale("sequence")}
          >
            {__t("k0509")}
          </button>
          <button
            type="button"
            className={`filter-chip${dshScale === "duration" ? " active" : ""}`}
            onClick={() => onChangeDshScale("duration")}
          >
            {__t("k0510")}
          </button>
          <button
            type="button"
            className="micro-btn"
            onClick={() => onChangeDshDock("attached")}
          >
            {__t("k0512")}
          </button>
          <button
            type="button"
            className="micro-btn"
            onClick={() => onChangeDshDock("collapsed")}
          >
            {__t("k0513")}
          </button>
        </div>
      </div>
    );
  },
);

TopDshDock.displayName = "TopDshDock";
