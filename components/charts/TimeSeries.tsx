"use client";

import { useEffect, useRef, useState } from "react";
import { formatChartTime, zoneName } from "@/lib/time";
import { useTimePrefs } from "../TimeProvider";
import { formatValue, type Unit } from "./units";

// A time series panel body: lines, areas or bars over the
// Metrics page buckets, with a crosshair tooltip, legend toggles and a table
// view. Drawn as SVG at the measured width so text is never stretched.

export type Tone = "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "good" | "warn" | "poor" | "prev" | "q1" | "q2" | "q3" | "q4";
export type ChartSeries = { name: string; values: (number | null)[]; tone: Tone; dashed?: boolean };

type Mode = "line" | "area" | "stacked-area" | "stacked-bars" | "overlay-bars";

const HEIGHT = 200;
const PAD = { top: 10, right: 10, bottom: 22, left: 46 };
const THRESHOLD_GUTTER = 30;

const axisValue = (unit: Unit, v: number) =>
  unit === "ms" ? (v >= 1000 ? `${+(v / 1000).toFixed(2)} s` : `${Math.round(v)} ms`) : unit === "cls" ? v.toFixed(2) : formatValue(unit, v);

function niceMax(max: number, unit: Unit) {
  if (max <= 0) return unit === "cls" ? 0.1 : unit === "ms" ? 100 : 4;
  const raw = max / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw)!;
  return Math.ceil(max / step) * step;
}


export function TimeSeries({
  times,
  stepMs,
  series,
  mode = "line",
  unit = "count",
  thresholds = [],
  markers = [],
  legend = "list",
  height = HEIGHT,
  label,
}: {
  times: number[];
  stepMs: number;
  series: ChartSeries[];
  mode?: Mode;
  unit?: Unit;
  /** Dashed reference lines, e.g. the "good" and "poor" limits of a vital. */
  thresholds?: { value: number; tone: Tone; label: string }[];
  /** Vertical lines at moments in time, e.g. deploys (ms since 1970). */
  markers?: { t: number; label: string }[];
  /** "table" adds mean, max and last columns to the legend. */
  legend?: "list" | "table" | "none";
  height?: number;
  label: string;
}) {
  const { prefs } = useTimePrefs();
  // "14:05" or "2:05 PM", with the day ("12-15 14:00") over several days, in the viewer's time zone.
  const timeLabel = (t: number, long: boolean) => formatChartTime(t, prefs, long ? "long" : "short");
  const zone = zoneName(prefs.zone, new Date(times[0] ?? Date.now()));
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  const [hover, setHover] = useState<number | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [asTable, setAsTable] = useState(false);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(200, Math.round(entry.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const shown = series.filter((s) => !hidden.has(s.name));
  const stacked = mode === "stacked-area" || mode === "stacked-bars";
  const n = times.length;
  // Room on the right for threshold labels, so they never cover data.
  const right = thresholds.length ? THRESHOLD_GUTTER : PAD.right;
  const plotW = width - PAD.left - right;
  const plotH = height - PAD.top - PAD.bottom;
  const bw = plotW / Math.max(1, n);

  // Stacked charts draw cumulative tops; the tooltip still shows each value.
  const tops = shown.map((s, si) =>
    s.values.map((v, i) =>
      stacked ? shown.slice(0, si + 1).reduce((a, x) => a + (x.values[i] ?? 0), 0) : v,
    ),
  );
  const dataMax = Math.max(0, ...tops.flat().map((v) => v ?? 0));
  const visibleThresholds = thresholds.filter((t) => t.value <= Math.max(dataMax * 1.3, thresholds[0]?.value ?? 0));
  const yMax = niceMax(Math.max(dataMax, ...visibleThresholds.map((t) => t.value)), unit);
  const x = (i: number) => PAD.left + bw * i + bw / 2;
  // Markers sit at their exact time, not at a bucket's centre.
  const xAt = (t: number) => PAD.left + ((t - (times[0] ?? t)) / (stepMs * Math.max(1, n))) * plotW;
  const visibleMarkers = markers.filter((m) => n > 0 && m.t >= times[0] && m.t <= times[n - 1] + stepMs);
  const markersIn = (i: number) => visibleMarkers.filter((m) => m.t >= times[i] && m.t < times[i] + stepMs);
  const y = (v: number) => PAD.top + plotH - (v / yMax) * plotH;
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * yMax);
  const long = n > 0 && times[n - 1] - times[0] > 36 * 3600_000;
  const xTickEvery = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(plotW / 90))));
  const hasData = series.some((s) => s.values.some((v) => v !== null && v !== 0));

  const linePath = (vals: (number | null)[]) => {
    let d = "";
    let open = false;
    vals.forEach((v, i) => {
      if (v === null) return void (open = false);
      d += `${open ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      open = true;
    });
    return d;
  };
  const areaPath = (top: (number | null)[], base: (number | null)[] | null) => {
    if (!n) return "";
    const up = top.map((v, i) => `${x(i).toFixed(1)},${y(v ?? 0).toFixed(1)}`);
    const down = top.map((_, i) => `${x(i).toFixed(1)},${y(base?.[i] ?? 0).toFixed(1)}`).reverse();
    return `M${up.join("L")}L${down.join("L")}Z`;
  };

  const pick = (clientX: number) => {
    const rect = wrap.current?.querySelector("svg")?.getBoundingClientRect();
    if (!rect || !n) return;
    const i = Math.floor((clientX - rect.left - PAD.left) / bw);
    setHover(i >= 0 && i < n ? i : null);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const d = e.key === "ArrowRight" ? 1 : -1;
      setHover((h) => Math.min(n - 1, Math.max(0, (h ?? (d > 0 ? -1 : n)) + d)));
    } else if (e.key === "Escape") setHover(null);
  };
  const toggle = (name: string) =>
    setHidden((h) => {
      const next = new Set(h);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next.size === series.length ? new Set() : next;
    });

  const stats = (s: ChartSeries) => {
    const vals = s.values.filter((v): v is number => v !== null);
    const last = [...s.values].reverse().find((v) => v !== null) ?? null;
    return {
      mean: vals.length ? vals.reduce((a, v) => a + v, 0) / vals.length : null,
      max: vals.length ? Math.max(...vals) : null,
      last,
    };
  };

  const tipLeft = hover === null ? 0 : x(hover) + 12 > width - 190 ? x(hover) - 202 : x(hover) + 12;

  return (
    <div className="ts">
      <button type="button" className="ts-view link-button" onClick={() => setAsTable((v) => !v)} aria-pressed={asTable}>
        {asTable ? "Chart" : "Table"}
      </button>
      {asTable ? (
        <div className="ts-table table-wrap">
          <table>
            <thead>
              <tr>
                <th>Time ({zone})</th>
                {series.map((s) => (
                  <th key={s.name} className="num">
                    {s.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {times
                .map((t, i) => ({ t, i }))
                .filter(({ i }) => series.some((s) => s.values[i] !== null && s.values[i] !== 0))
                .reverse()
                .map(({ t, i }) => (
                  <tr key={t}>
                    <td className="nowrap">{timeLabel(t, true)}</td>
                    {series.map((s) => (
                      <td key={s.name} className="num">
                        {formatValue(unit, s.values[i])}
                      </td>
                    ))}
                  </tr>
                ))}
            </tbody>
          </table>
          {!hasData ? <p className="empty">No data in this range.</p> : null}
        </div>
      ) : (
        <div
          ref={wrap}
          className="ts-plot"
          onPointerMove={(e) => pick(e.clientX)}
          onPointerLeave={() => setHover(null)}
        >
          <svg
            width={width}
            height={height}
            role="img"
            aria-label={`${label}. Use the left and right arrow keys to read values.`}
            tabIndex={0}
            onKeyDown={onKey}
            onBlur={() => setHover(null)}
          >
            {yTicks.map((v) => (
              <g key={v}>
                <line className="ts-grid" x1={PAD.left} x2={width - right} y1={y(v)} y2={y(v)} />
                <text className="ts-tick" x={PAD.left - 6} y={y(v)} dy="0.32em" textAnchor="end">
                  {axisValue(unit, v)}
                </text>
              </g>
            ))}
            {times.map((t, i) =>
              i % xTickEvery === 0 ? (
                <text key={t} className="ts-tick" x={x(i)} y={height - 6} textAnchor="middle">
                  {timeLabel(t, long)}
                </text>
              ) : null,
            )}

            {hasData
              ? shown.map((s, si) => {
                  const cls = `tone-${s.tone}`;
                  if (mode === "stacked-bars" || mode === "overlay-bars") return null;
                  const top = tops[si];
                  const fill =
                    mode === "area" ? areaPath(s.values, null) : mode === "stacked-area" ? areaPath(top, si ? tops[si - 1] : null) : null;
                  return (
                    <g key={s.name} className={cls}>
                      {fill ? <path className="ts-fill" d={fill} /> : null}
                      <path className={`ts-line${s.dashed ? " dashed" : ""}`} d={linePath(top)} />
                    </g>
                  );
                })
              : null}

            {hasData && mode === "stacked-bars"
              ? times.map((t, i) => {
                  const w = Math.max(1, bw * 0.72);
                  return (
                    <g key={t}>
                      {shown.map((s, si) => {
                        const v = s.values[i] ?? 0;
                        if (!v) return null;
                        const yTop = y(tops[si][i] ?? 0);
                        const h = Math.max(1, y(si ? (tops[si - 1][i] ?? 0) : 0) - yTop);
                        return <rect key={s.name} className={`ts-bar tone-${s.tone}`} x={x(i) - w / 2} y={yTop} width={w} height={h} />;
                      })}
                    </g>
                  );
                })
              : null}

            {/* Percentiles: widest (highest) first, so each lower one sits in front. */}
            {hasData && mode === "overlay-bars"
              ? [...shown].reverse().map((s) => (
                  <g key={s.name} className={`tone-${s.tone}`}>
                    {s.values.map((v, i) =>
                      v === null ? null : (
                        <rect key={i} className="ts-bar" x={x(i) - bw * 0.36} y={y(v)} width={Math.max(1, bw * 0.72)} height={Math.max(1, y(0) - y(v))} />
                      ),
                    )}
                  </g>
                ))
              : null}

            {visibleThresholds.map((t) => (
              <g key={t.label} className={`tone-${t.tone}`}>
                <line className="ts-threshold" x1={PAD.left} x2={width - right} y1={y(t.value)} y2={y(t.value)} />
                <text className="ts-threshold-label" x={width - right + 4} y={y(t.value)} dy="0.32em">
                  {t.label}
                </text>
              </g>
            ))}

            {visibleMarkers.map((m, i) => (
              <g key={`${m.t}-${i}`} className="ts-marker">
                <line x1={xAt(m.t)} x2={xAt(m.t)} y1={PAD.top} y2={y(0)} />
                <path d={`M${xAt(m.t) - 4},${PAD.top - 2}h8l-4,6z`} />
                <title>{`Deploy ${m.label} · ${timeLabel(m.t, true)} ${zone}`}</title>
              </g>
            ))}

            <line className="ts-axis" x1={PAD.left} x2={width - right} y1={y(0)} y2={y(0)} />

            {hover !== null ? (
              <>
                <line className="ts-cross" x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={y(0)} />
                {mode === "line" || mode === "area" || mode === "stacked-area"
                  ? shown.map((s, si) =>
                      tops[si][hover] === null ? null : (
                        <circle key={s.name} className={`ts-dot tone-${s.tone}`} cx={x(hover)} cy={y(tops[si][hover] ?? 0)} r={4} />
                      ),
                    )
                  : null}
              </>
            ) : null}

            {!hasData ? (
              <text className="ts-empty" x={PAD.left + plotW / 2} y={PAD.top + plotH / 2} textAnchor="middle">
                No data in this range
              </text>
            ) : null}
          </svg>

          {hover !== null && hasData ? (
            <div className="ts-tip" style={{ left: tipLeft, top: PAD.top }} role="status">
              <div className="ts-tip-time">
                {timeLabel(times[hover], true)}–{timeLabel(times[hover] + stepMs, false)} {zone}
              </div>
              {markersIn(hover).map((m) => (
                <div key={m.t} className="ts-tip-row ts-tip-marker">
                  <span className="ts-key marker" />
                  <strong>Deploy</strong>
                  <span className="muted">{m.label}</span>
                </div>
              ))}
              {shown.map((s) => (
                <div key={s.name} className={`ts-tip-row tone-${s.tone}`}>
                  <span className={`ts-key${s.dashed ? " dashed" : ""}`} />
                  <strong>{formatValue(unit, s.values[hover])}</strong>
                  <span className="muted">{s.name}</span>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      )}

      {legend === "none" || asTable ? null : legend === "table" ? (
        <table className="ts-legend-table">
          <thead>
            <tr>
              <th />
              <th className="num">Mean</th>
              <th className="num">Max</th>
              <th className="num">Last</th>
            </tr>
          </thead>
          <tbody>
            {series.map((s) => {
              const st = stats(s);
              return (
                <tr key={s.name} className={hidden.has(s.name) ? "off" : undefined}>
                  <td>
                    <button type="button" className={`ts-legend-item tone-${s.tone}`} onClick={() => toggle(s.name)} aria-pressed={!hidden.has(s.name)}>
                      <span className={`ts-key${mode.endsWith("bars") || mode.endsWith("area") ? " box" : ""}${s.dashed ? " dashed" : ""}`} />
                      {s.name}
                    </button>
                  </td>
                  <td className="num">{formatValue(unit, st.mean)}</td>
                  <td className="num">{formatValue(unit, st.max)}</td>
                  <td className="num">{formatValue(unit, st.last)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : series.length > 1 ? (
        <div className="ts-legend">
          {series.map((s) => (
            <button
              key={s.name}
              type="button"
              className={`ts-legend-item tone-${s.tone}${hidden.has(s.name) ? " off" : ""}`}
              onClick={() => toggle(s.name)}
              aria-pressed={!hidden.has(s.name)}
            >
              <span className={`ts-key${mode.endsWith("bars") || mode.endsWith("area") ? " box" : ""}${s.dashed ? " dashed" : ""}`} />
              {s.name}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
