// Differential expression figure. Two cohorts: a volcano of every gene (the shared one,
// lib/figures/volcano.ts), and the GSEA gene sets — their normalised scores as bars, the strongest
// set each way as a running-sum curve over the ranking. More cohorts: each cohort's mean of the
// most significant genes, a row per gene.
import type { ViewResultOf, DrawnResultOf } from "../../types.ts";
import {
  palette, frame, caption, label, textWidth, linear, axisLeft, axisBottom, leftAxisWidth, bottomAxisHeight,
  legend, seriesStyle, formatNumber, esc, PORTAL_ENRICHMENT, fmtInt, fmtNum, FS, SW, SERIES, OTHER, type SvgOpts
} from "../../svg-kit.ts";
import { volcano, volcanoPlotH } from "../../figures/volcano.ts";

type Pal = ReturnType<typeof palette>;
type DeResult = NonNullable<ViewResultOf<"diffexpr">["diffexpr"]>;
type GseaSet = NonNullable<DeResult["gsea"]>["sets"][number];

/** below this the volcano and the gene sets stop sharing a row */
const MIN_PANEL = 340;
const GAP = 28;
/** gene sets drawn as bars; the rest are counted */
const SHOWN_SETS = 12;

const setName = (name: string) => name.replace(/^HALLMARK_/, "").replace(/_/g, " ").toLowerCase();

export function diffexprSvg(v: DrawnResultOf<"diffexpr">, o: SvgOpts): string {
  const p = palette(o.theme), d = v.diffexpr;
  const want = o.width || 960, W = Math.max(MIN_PANEL, want);
  const [A, B] = d.groups;
  if (d.groups.length > 2) {
    const mp = meansPanel(d, p, W);
    const cap = caption(v.caveat || "", W, mp.height + 4, p.muted);
    return frame(W, mp.height + 4 + cap.height + 8, mp.svg + cap.svg, p.bg, W > want,
      "Differential expression — " + d.profileType + " — " + d.groups.join(", "));
  }
  const hasGsea = !!(d.gsea && d.gsea.sets.length);
  const side = hasGsea && (W - GAP) / 2 >= MIN_PANEL;
  const vw = side ? Math.round((W - GAP) * 0.5) : W;

  const out: string[] = [];
  const vp = volcanoPanel(d, p, vw, { picked: d.gene });
  out.push(vp.svg);
  let bottom = vp.height;
  if (hasGsea) {
    const gx = side ? vw + GAP : 0, gy = side ? 2 : bottom + GAP;
    const g = gseaPanel(d, p, gx, gy, side ? W - gx : W);
    out.push(g.svg);
    bottom = Math.max(bottom, gy + g.height);
  }
  const cap = caption(v.caveat || "", W, bottom + 4, p.muted);
  return frame(W, bottom + 4 + cap.height + 8, out.join("") + cap.svg, p.bg, W > want,
    "Differential expression — " + d.profileType + " — " + A + " vs " + B);
}

/**
 * The volcano alone, as the page draws it beside the gene's box plot, as cBioPortal's tab draws
 * it: blue at q < 0.05, grey otherwise, the dragged selection orange, no names; "Log2 Ratio"
 * against −log₁₀ p-Value. Each point carries its gene (data-key) so the page can pick one or drag
 * over several; `picked` is ringed. The genes past the listed ones are a density grid behind.
 */
export function diffexprVolcanoSvg(v: DrawnResultOf<"diffexpr">, o: SvgOpts, pick: { selected?: Set<string> | null; picked?: string | null } = {}): string {
  const p = palette(o.theme), d = v.diffexpr;
  const want = o.width || 480, W = Math.max(MIN_PANEL, want);
  const [A, B] = d.groups;
  const sel = pick.selected && pick.selected.size ? pick.selected : null;
  const C = PORTAL_ENRICHMENT;
  const vo = volcano(p, {
    x0: 0, y0: 2, width: W, plotH: volcanoPlotH(W), grid: d.grid!, r: 3, pointOpacity: 0.4, labels: [], keyed: true,
    xTitle: "Log2 Ratio", pName: "p-Value", sides: [A, B],
    cellColor: (cls) => cls ? C.significant : C.other,
    pts: d.points.map((g) => ({ key: g.gene, x: g.effect!, p: g.p, ring: pick.picked === g.gene,
      color: sel?.has(g.gene) ? C.selected : g.q < 0.05 ? C.significant : C.other,
      tip: "Gene: " + g.gene + "\nLog2 Ratio: " + ratioText(g.effect!) + "\np-Value: " + formatNumber(g.p, "p", "tip") + "\nq-Value: " + formatNumber(g.q, "q", "tip") })),
  });
  return frame(W, 2 + vo.height + 8, vo.svg, p.bg, W > want, "Volcano — " + d.profileType + " — " + A + " vs " + B);
}

/** cBioPortal's two-decimal log ratio, past ±10 written as a bound */
const ratioText = (x: number) => x < -10 ? "<-10" : x > 10 ? ">10" : x.toFixed(2);

/** The gene-set panel alone, or null when the view ran no enrichment. */
export function diffexprGseaSvg(v: DrawnResultOf<"diffexpr">, o: SvgOpts): string | null {
  const p = palette(o.theme), d = v.diffexpr;
  if (!(d.gsea && d.gsea.sets.length)) return null;
  const want = o.width || 960, W = Math.max(MIN_PANEL, want);
  const g = gseaPanel(d, p, 0, 2, W);
  return frame(W, g.height + 10, g.svg, p.bg, W > want, "Gene-set enrichment — " + d.groups[0] + " vs " + d.groups[1]);
}

/** rows of the means panel; the rest are counted */
const MEAN_ROWS = 20;

/**
 * Three or more cohorts: the most significant genes, a row each, with every cohort's mean as a dot in
 * its colour on one shared axis, and the gene's q beside it — the picked gene among them, ringed.
 */
function meansPanel(d: DeResult, p: Pal, W: number): { svg: string; height: number } {
  const out: string[] = [];
  const lg = legend(d.groups.map((g, i) => ({ label: g, color: seriesStyle(i).color, kind: "dot" as const })), 8, 2, W - 16, p,
    { size: FS.small, title: fmtInt(d.tested) + " genes, " + fmtInt(d.significant) + " at q < 0.05 · " + d.test + " · mean per cohort:" });
  out.push(lg.svg);
  const picked = d.gene ? d.points.find((g) => g.gene === d.gene) : undefined;
  const rows = [...d.points.slice(0, MEAN_ROWS), ...(picked && d.points.indexOf(picked) >= MEAN_ROWS ? [picked] : [])];
  const ROW = 18, top = 2 + lg.height + 10;
  const nameW = Math.min(160, Math.max(...rows.map((g) => textWidth(g.gene, FS.body, 600))));
  const qOf = (g: typeof rows[number]) => formatNumber(g.q, "q", "text");
  const qW = Math.max(...rows.map((g) => textWidth(qOf(g), FS.small)));
  const L = 8 + nameW + 12, R = W - qW - 16;
  const vals = rows.flatMap((g) => g.mean);
  const xs = linear(Math.min(...vals), Math.max(...vals), L + 6, R - 6);
  const B = top + rows.length * ROW;
  out.push(axisBottom(xs, B, p, { title: "mean " + (d.log2 ? "log2(v + 1)" : /zscore/i.test(d.profileType) ? "z-score" : "value"), minX: 0, maxX: W, gridTo: top }));
  rows.forEach((g, i) => {
    const y = top + i * ROW, cy = y + ROW / 2;
    const ring = g === picked;
    out.push(label(8, cy + FS.body * 0.35, g.gene, { size: FS.body, fill: g.q < 0.05 ? p.ink : p.muted, weight: ring ? 700 : 600, maxW: nameW }));
    const xsOf = g.mean.map((m) => xs(m));
    out.push(`<line x1="${r1(Math.min(...xsOf))}" y1="${r1(cy)}" x2="${r1(Math.max(...xsOf))}" y2="${r1(cy)}" stroke="${p.line}" stroke-width="${SW.line}"/>`);
    g.mean.forEach((m, j) => out.push(`<circle cx="${r1(xs(m))}" cy="${r1(cy)}" r="4" fill="${seriesStyle(j).color}"><title>${esc(g.gene + " in " + d.groups[j] + ": mean " + fmtNum(m) + ", SD " + fmtNum(g.sd[j]) + ", n " + fmtInt(g.n[j]))}</title></circle>`));
    if (ring) out.push(`<rect x="4" y="${y + 1}" width="${W - 8}" height="${ROW - 2}" rx="3" fill="none" stroke="${p.ink}" stroke-width="${SW.line}"/>`);
    out.push(label(W - 8, cy + FS.small * 0.35, qOf(g), { size: FS.small, fill: p.muted, anchor: "end" }));
  });
  let h = B + bottomAxisHeight("mean") + 4;
  if (d.tested > rows.length) {
    h += FS.small + 2;
    out.push(label(8, h, "the " + fmtInt(rows.length) + " most significant of " + fmtInt(d.tested) + " genes tested; every listed gene is in the result and the MCP text", { size: FS.small, fill: p.muted, maxW: W - 16 }));
    h += 4;
  }
  return { svg: out.join(""), height: h };
}

/** the count of genes each way as a legend of the volcano's colours, then the volcano */
function volcanoPanel(d: DeResult, p: Pal, vw: number, o: { keyed?: boolean; selected?: Set<string> | null; picked?: string | null }): { svg: string; height: number } {
  const [A, B] = d.groups;
  const lg = legend([
    { label: fmtInt(d.up ?? 0) + " higher in " + A, color: SERIES[0], kind: "dot" },
    { label: fmtInt(d.down ?? 0) + " higher in " + B, color: SERIES[1], kind: "dot" },
    { label: "not significant", color: OTHER, kind: "dot" },
  ], 8, 2, vw - 16, p, { size: FS.small, title: fmtInt(d.tested) + " genes, q < 0.05:" });
  const y0 = 2 + lg.height + 4;
  const sel = o.selected && o.selected.size ? o.selected : null;
  const vo = volcano(p, {
    x0: 0, y0, width: vw, plotH: volcanoPlotH(vw), grid: d.grid!, r: 2,
    labels: o.picked && !d.labels.includes(o.picked) && d.points.some((g) => g.gene === o.picked) ? [...d.labels, o.picked] : d.labels, keyed: o.keyed,
    xTitle: d.effectLabel + " (" + A + " − " + B + ")", sides: ["higher in " + A, "higher in " + B],
    cellColor: (cls) => cls === 1 ? SERIES[0] : cls === 2 ? SERIES[1] : OTHER,
    pts: d.points.map((g) => ({ key: g.gene, x: g.effect!, p: g.p, ring: o.picked === g.gene,
      color: sel && !sel.has(g.gene) ? OTHER : g.q < 0.05 ? (g.effect! > 0 ? SERIES[0] : SERIES[1]) : OTHER,
      tip: g.gene + ": " + fmtNum(g.effect!) + " · " + formatNumber(g.p, "p", "text") + " · " + formatNumber(g.q, "q", "text") })),
  });
  return { svg: lg.svg + vo.svg, height: y0 + vo.height };
}

/** the gene sets: one bar per set on a shared NES axis, then the strongest set each way as a curve */
function gseaPanel(d: DeResult, p: Pal, x0: number, y0: number, w: number): { svg: string; height: number } {
  const gs = d.gsea!, sets = gs.sets, shown = sets.slice(0, SHOWN_SETS);
  const [A, B] = d.groups;
  const out: string[] = [];
  out.push(label(x0, y0 + FS.title, "Gene-set enrichment", { size: FS.title, fill: p.ink, weight: 600, maxW: w }));
  out.push(label(x0, y0 + FS.title + 4 + FS.small, "preranked GSEA, " + fmtInt(gs.permutations) + " permutations · bars are q < 0.05 when solid",
    { size: FS.small, fill: p.muted, maxW: w }));
  const ROW = 18, top = y0 + FS.title + FS.small + 16;
  // columns: set name | NES bar | "NES · q"
  const val = (x: GseaSet) => fmtNum(x.nes, 2) + " · " + formatNumber(x.q, "q", "text");
  const valW = Math.max(...shown.map((x) => textWidth(val(x), FS.small)));
  const nameW = Math.min(w * 0.42, Math.max(...shown.map((x) => textWidth(setName(x.name), FS.body))));
  const barL = x0 + nameW + 10, barR = x0 + w - valW - 10;
  const m = Math.max(1, ...shown.map((x) => Math.abs(x.nes)));
  const xs = linear(-m, m, barL, barR);
  const plotB = top + shown.length * ROW;
  shown.forEach((x, i) => {
    const y = top + i * ROW, cy = y + ROW / 2;
    const sig = x.q < 0.05;
    out.push(label(x0, cy + FS.body * 0.35, setName(x.name), { size: FS.body, fill: sig ? p.ink : p.muted, maxW: nameW }));
    const a = xs(Math.min(0, x.nes)), b = xs(Math.max(0, x.nes));
    out.push(`<rect x="${r1(a)}" y="${y + 3}" width="${r1(Math.max(0.5, b - a))}" height="${ROW - 6}" rx="2" fill="${x.nes >= 0 ? SERIES[0] : SERIES[1]}" opacity="${sig ? 0.9 : 0.35}"/>`);
    out.push(label(x0 + w, cy + FS.small * 0.35, val(x), { size: FS.small, fill: p.muted, anchor: "end" }));
  });
  out.push(`<line x1="${r1(xs(0))}" y1="${top - 2}" x2="${r1(xs(0))}" y2="${plotB}" stroke="${p.muted}" stroke-width="${SW.line}"/>`);
  const nesTitle = "NES";
  out.push(axisBottom(xs, plotB, p, { title: nesTitle, minX: barL - 20, maxX: x0 + w }));
  let y = plotB + bottomAxisHeight(nesTitle) + FS.small + 4;
  const half = (barR - barL) / 2 - 6;
  out.push(label(barL, y, "← higher in " + B, { size: FS.small, fill: p.muted, maxW: half }));
  out.push(label(barR, y, "higher in " + A + " →", { size: FS.small, fill: p.muted, anchor: "end", maxW: half }));
  y += 4;
  if (sets.length > shown.length) {
    y += FS.small + 2;
    out.push(label(x0, y, "+" + fmtInt(sets.length - shown.length) + " more sets tested (" + fmtInt(sets.filter((x) => x.q < 0.05).length) +
      " of " + fmtInt(sets.length) + " at q < 0.05) — every set is in the result and the MCP text", { size: FS.small, fill: p.muted, maxW: w }));
  }
  y += 14;
  // running-sum curves: the strongest set in each direction
  const best = [sets.find((x) => x.nes > 0), sets.find((x) => x.nes < 0)].filter((x): x is GseaSet => !!x);
  for (const x of best) {
    const c = runningSum(x, d.tested, p, x0, y, w, A, B);
    out.push(c.svg);
    y += c.height + 12;
  }
  return { svg: out.join(""), height: y - y0 };
}

/** one set's running enrichment score along the ranking, its members as ticks under it */
function runningSum(x: GseaSet, n: number, p: Pal, x0: number, y0: number, w: number, A: string, B: string): { svg: string; height: number } {
  const out: string[] = [];
  const col = x.nes >= 0 ? SERIES[0] : SERIES[1];
  const head = setName(x.name) + " — ES " + fmtNum(x.es, 2) + ", " + fmtInt(x.leadingEdge.length) + " leading-edge genes";
  out.push(label(x0, y0 + FS.body, head, { size: FS.body, fill: p.ink, maxW: w }));
  const T = y0 + FS.body + 8, CH = 72;
  const lo = Math.min(0, ...x.curve), hi = Math.max(0, ...x.curve);
  const ys = linear(lo, hi, T + CH, T, { count: 4 });
  const yTitle = "ES";
  const L = x0 + 6 + leftAxisWidth(ys, yTitle), R = x0 + w - 4;
  // ranks run 1…n; members and the curve are given as 0-based positions
  const xs = linear(1, Math.max(2, n), L, R, { nice: false });
  const at = (i: number) => r1(xs(i + 1));
  out.push(axisLeft(ys, L, p, { title: yTitle, gridTo: R }));
  out.push(`<line x1="${L}" y1="${r1(ys(0))}" x2="${R}" y2="${r1(ys(0))}" stroke="${p.muted}" stroke-width="${SW.hair}"/>`);
  out.push(`<path d="M${x.curve.map((v, i) => at(x.curveAt[i]) + " " + r1(ys(v))).join(" L")}" fill="none" stroke="${col}" stroke-width="${SW.series}" stroke-linejoin="round"/>`);
  const tb = T + CH + 4;
  let ticks = "";
  for (const h of x.hits) ticks += `M${at(h)} ${tb}v8`;
  out.push(`<path d="${ticks}" stroke="${p.ink}" stroke-width="${SW.hair}"/>`);
  out.push(axisBottom(xs, tb + 10, p, { fmt: fmtInt, minX: x0, maxX: x0 + w }));
  const ly = tb + 10 + bottomAxisHeight() + FS.small, third = (R - L) / 3 - 6;
  out.push(label(L, ly, "← higher in " + A, { size: FS.small, fill: p.muted, maxW: third }));
  out.push(label((L + R) / 2, ly, "gene rank, of " + fmtInt(n), { size: FS.small, fill: p.muted, anchor: "middle", maxW: third }));
  out.push(label(R, ly, "higher in " + B + " →", { size: FS.small, fill: p.muted, anchor: "end", maxW: third }));
  return { svg: out.join(""), height: ly + 4 - y0 };
}

const r1 = (n: number) => Math.round(n * 10) / 10;
