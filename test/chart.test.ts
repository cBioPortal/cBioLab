// The figures' shared layout layer (lib/chart/): measured text, number formats, ticks, axes, legends.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { textWidth, ellipsize, wrapWidth, label } from "../lib/chart/text.ts";
import { portalFreq, fmtNum, fmtPct, fmtP, pDigits, fmtInt, tickFormat, formatNumber, portalCorr, portalAlteredPct, portalMedianCi, portalSig2, portalPct, fmtCI95, fmtEstimateCI, fmtShare, fmtMonths, portalTipNumber, fmtFloat32, portalTrackPct, portalFixed, portalLocale, portalRange, portalRound1, portalClinicalValue, portalPercentage, portalVaf, portalEvolutionVaf } from "../lib/chart/format.ts";

test("an estimate and its 95% interval read alike in every view", () => {
  assert.equal(fmtCI95(1.0123, 1.5), "95% CI 1.01–1.50");
  assert.equal(fmtEstimateCI(1.234, 1.0123, 1.5), "1.23 (95% CI 1.01–1.50)");
  assert.equal(fmtEstimateCI(250, 0.004, 1234), "250 (95% CI 0.004–1,234)", "outside 0.01–100 a ratio keeps two significant digits");
  assert.equal(fmtCI95(0.101, 0.145, fmtShare), "95% CI 10.1%–14.5%", "the ends take the estimate's own format");
  // the shapes the text summaries lean on
  assert.deepEqual([fmtShare(3 / 0), fmtShare(NaN), fmtShare(0), fmtShare(0.4567, 0)], ["–", "–", "0%", "46%"]);
  assert.deepEqual([fmtMonths(12.34), fmtMonths(1234.5)], ["12.3 mo", "1,234.5 mo"]);
});
import { linear, log, symlog, countAxis } from "../lib/chart/scale.ts";
import { axisBottom, bandLabels, leftAxisWidth } from "../lib/chart/axis.ts";
import { legend } from "../lib/chart/legend.ts";
import { seriesStyle, textOn } from "../lib/chart/style.ts";

const pal = { ink: "#000", muted: "#666", line: "#ccc" };

test("text is measured from the font's own advance widths", () => {
  // Plex Sans digits are tabular, 600/1000 em
  assert.equal(textWidth("0123456789", 10), 60);
  assert.ok(textWidth("WWW", 10) > textWidth("iii", 10) * 2);
  assert.ok(textWidth("Breast", 11, 600) > textWidth("Breast", 11));
});

test("a shortened label fits its room and keeps its full text as a tooltip", () => {
  const s = "Non-Small Cell Lung Cancer";
  const cut = ellipsize(s, 60, 10);
  assert.ok(cut.endsWith("…") && textWidth(cut, 10) <= 60, cut);
  assert.equal(ellipsize(s, 1000, 10), s);
  const t = label(0, 0, s, { size: 10, fill: "#000", maxW: 60 });
  assert.match(t, /<title>Non-Small Cell Lung Cancer<\/title>/);
  assert.doesNotMatch(label(0, 0, s, { size: 10, fill: "#000", maxW: 1000 }), /<title>/);
  assert.match(label(0, 0, "A & <B>", { size: 10, fill: "#000" }), /A &amp; &lt;B&gt;/);
});

test("wrapping measures every line against the width", () => {
  const lines = wrapWidth("the quick brown fox jumps over the lazy dog ".repeat(8), 200, 10);
  assert.ok(lines.length > 3);
  for (const l of lines) assert.ok(textWidth(l, 10) <= 200, l);
  for (const l of wrapWidth("Supercalifragilisticexpialidocious-and-then-some-more-words", 80, 10)) assert.ok(textWidth(l, 10) <= 80);
});

test("one rule per kind of number", () => {
  assert.equal(fmtNum(44.85), "44.9");
  assert.equal(fmtNum(0.000123), "0.000123");
  assert.equal(fmtNum(1234567), "1,234,567");
  assert.equal(fmtNum(-3.5), "−3.5");
  assert.equal(fmtNum(1.2e-7), "1.2e-7");
  assert.equal(fmtInt(6322), "6,322");
  assert.equal(fmtPct(5), "5.0%");
  assert.equal(fmtPct(15.66), "15.7%");
  assert.equal(fmtPct(0.04), "<0.1%");
  assert.equal(fmtPct(0), "0%");
  assert.equal(pDigits(0.5), "0.50");
  assert.equal(pDigits(0.012), "0.012");
  assert.equal(pDigits(0.00012), "1.2e-4");
  assert.equal(pDigits(0), "<1e-300");
  assert.equal(fmtP(0), "p < 1e-300");
  assert.equal(fmtP(0.0034), "p = 0.0034");
  assert.equal(tickFormat(0.2)(0.4), "0.4");
  assert.equal(tickFormat(0.05)(0.1), "0.10");
  assert.equal(tickFormat(2000)(10000), "10,000");
});

test("the portal's own number spellings, where a table must read as cBioPortal's does", () => {
  // FormatUtils.formatNumberValueInSignificantDigits(x, 2): no exponent, no separators, 0 as "0"
  assert.deepEqual([0.00005830223880597015, 0.125, 0, 0.5, 1234, 0.995].map(portalSig2), ["0.000058", "0.13", "0", "0.5", "1200", "1"]);
  // FormatUtils.formatPercentValue on a share: one decimal, no % sign; "< 0.1" for a sliver, "-" for nothing
  assert.deepEqual([0.0234, 0.0004, 0, 1, null, NaN].map(portalPct), ["2.3", "< 0.1", "0.0", "100.0", "-", "-"]);
  // the Genomic Alterations table's altered share: MUC16 21 / 171 in Basal
  assert.deepEqual([21 / 171, 0, 1, 0.123456].map(portalAlteredPct), ["12.28%", "0.00%", "100.00%", "12.35%"]);
  // SurvivalUtil.getMedian: the KM median and its 95% interval, 2 decimals, an unreached end "NA"
  assert.deepEqual([[62.79, 56.25, null], [65.85, 51.48, 80.2], [null, null, null], [12, null, null], [30.1, null, 44]].map(([m, l, h]) => portalMedianCi(m, l, h)),
    ["62.79 (56.25 - NA)", "65.85 (51.48 - 80.20)", "NA", "12.00", "30.10 (NA - 44.00)"]);
  // ScatterPlot.tsx correlationInfo: toFixed(2) — audit Q4 Spearman −0.05509 shown "-0.06", Pearson −0.03816 "-0.04"
  assert.deepEqual([-0.05509, -0.03816, 0.50806, 1, 0].map(portalCorr), ["-0.06", "-0.04", "0.51", "1.00", "0.00"]);
});

test("a p- or q-value, on every surface, never reads as zero (cBioPortal/cbioportal#10818)", () => {
  // value: on screen, in a file, to a model
  const cases: [number | null | undefined, string, string, string][] = [
    [0, "< 10⁻¹⁰", "1e-300", "< 1e-300"], [-0, "< 10⁻¹⁰", "1e-300", "< 1e-300"],
    [5e-324, "< 10⁻¹⁰", "5e-324", "< 1e-300"], [1.23e-12, "< 10⁻¹⁰", "1.23e-12", "1.23e-12"],
    [9.99e-11, "< 10⁻¹⁰", "9.99e-11", "9.99e-11"], [1e-10, "1.00e-10", "1e-10", "1.00e-10"],
    [3.86e-8, "3.86e-8", "3.86e-8", "3.86e-8"], [1e-6, "1.000e-6", "0.000001", "0.00000100"],
    [0.0001234, "1.234e-4", "0.0001234", "0.000123"], [0.0099999, "1.000e-2", "0.0099999", "0.0100"],
    [0.01, "0.0100", "0.01", "0.0100"], [0.012345678, "0.0123", "0.012345678", "0.0123"],
    [0.9996, "1.00", "0.9996", "1.00"], [1, "1.00", "1", "1.00"],
    [null, "–", "", "–"], [undefined, "–", "", "–"], [NaN, "–", "", "–"],
    [Infinity, "–", "", "–"], [-Infinity, "–", "", "–"], [-0.001, "–", "", "–"], [1.5, "–", "", "–"],
  ];
  for (const kind of ["p", "q"] as const) for (const [x, screen, file, agent] of cases) {
    const at = kind + " " + String(x);
    assert.equal(formatNumber(x, kind), screen, at);
    assert.equal(formatNumber(x, kind, "tip"), screen, at + ", a tooltip");
    assert.equal(formatNumber(x, kind, "file"), file, at + ", a file");
    assert.equal(formatNumber(x, kind, "agent"), agent, at + ", a model");
  }
  assert.deepEqual([0, 0.0123].map((x) => formatNumber(x, "p", "text")), ["p < 10⁻¹⁰", "p = 0.0123"]);
  assert.deepEqual([0, 0.0123].map((x) => formatNumber(x, "q", "text")), ["q < 10⁻¹⁰", "q = 0.0123"]);
  for (let e = -320; e <= 0; e++) for (const m of [1, 3.7, 9.9996]) {
    const x = Math.min(1, m * 10 ** e);
    assert.ok(/[1-9]/.test(formatNumber(x, "p")), x + " reads as zero");
    if (x > 0) assert.equal(Number(formatNumber(x, "p", "file")), x, "a file keeps every digit");
  }
});

test("linear ticks are round steps; log ticks are powers of ten", () => {
  const s = linear(-1, 90.69, 0, 100);
  assert.deepEqual(s.ticks, [-20, 0, 20, 40, 60, 80, 100]);
  assert.equal(s.domain[0], -20);
  const l = log(3, 9000, 0, 100);
  assert.deepEqual(l.ticks, [1, 10, 100, 1000, 10000]);
  const short = log(1.5, 40, 0, 100);
  assert.ok(short.ticks.includes(2) && short.ticks.includes(5) && short.ticks.includes(20));
  const sl = symlog(0, 760, 0, 100);
  assert.deepEqual(sl.ticks, [0, 1, 10, 100, 1000]);
});

test("a bottom axis never overprints or runs off the figure", () => {
  const s = linear(0, 120, 46, 708, { nice: false, count: 50 });
  const svg = axisBottom(s, 200, pal, { minX: 0, maxX: 720 });
  const xs = [...svg.matchAll(/<text x="([\d.]+)"[^>]*>([^<]+)<\/text>/g)].map((m) => ({ x: Number(m[1]), t: m[2] }));
  for (let i = 1; i < xs.length; i++) assert.ok(xs[i].x >= xs[i - 1].x + textWidth(xs[i - 1].t, 10) + 6, JSON.stringify(xs));
  const last = xs[xs.length - 1];
  assert.ok(last.x + textWidth(last.t, 10) <= 720);
  assert.ok(leftAxisWidth(linear(0, 1e6, 0, 100), "count") > leftAxisWidth(linear(0, 1, 0, 100)));
});

test("category labels go flat when they fit and turn when they do not", () => {
  const flat = bandLabels(["A", "B"], [10, 30], 20, 0, pal);
  assert.doesNotMatch(flat.svg, /rotate/);
  const turned = bandLabels(["Non-Small Cell Lung Cancer", "Breast"], [10, 30], 20, 0, pal, { maxH: 60 });
  assert.match(turned.svg, /rotate\(-45/);
  assert.ok(turned.height <= 60 + 20);
});

test("legend entries wrap at the width and every series keeps a swatch", () => {
  const items = Array.from({ length: 15 }, (_, i) => ({ label: "Cohort number " + i, color: seriesStyle(i).color, kind: "line" as const, dash: seriesStyle(i).dash }));
  const l = legend(items, 0, 0, 400, pal);
  assert.equal((l.svg.match(/<line /g) || []).length, 15);
  assert.ok(l.height > 40);
  assert.equal(seriesStyle(0).dash, "");
  assert.notEqual(seriesStyle(6).dash, "");
  assert.equal(seriesStyle(6).color, seriesStyle(0).color);
});

test("text on a fill takes the ink that contrasts", () => {
  assert.equal(textOn("#0072B2"), "#ffffff");
  assert.equal(textOn("#E69F00"), "#16232b");
  assert.equal(textOn("#f0f0f0"), "#16232b");
});

test("portalFreq: a Study View share as cbioportal.org writes it (getFrequencyStr)", () => {
  assert.equal(portalFreq(0), "0%");
  assert.equal(portalFreq(52.52), "52.5%");
  assert.equal(portalFreq(99.95), "99.9%", "never rounded up to 100 short of it");
  assert.equal(portalFreq(100), "100.0%");
  assert.equal(portalFreq(0.05), "<0.1%");
  assert.equal(portalFreq(-1), "NA");
  assert.equal(portalFreq(Number.NaN), "NA");
});

test("oncoprint tooltip numbers and float32 values, as the portal prints them", () => {
  assert.equal(portalTipNumber(12), "12"); assert.equal(portalTipNumber(2.446799), "2.45"); assert.equal(portalTipNumber(1, false), "1.00");
  assert.equal(fmtFloat32(Math.fround(2.446799244)), "2.446799"); assert.equal(fmtFloat32(61), "61");
});

test("oncoprint tooltip numbers: toFixed(2), and a clinical value loses exactly a trailing \".00\" (TooltipUtils 240-243, 361-363)", () => {
  assert.equal(portalTipNumber(3.0004), "3", "rounds to .00: trimmed");
  assert.equal(portalTipNumber(-0.004), "-0", "toFixed(2) gives \"-0.00\", trimmed to \"-0\"");
  assert.equal(portalTipNumber(10), "10", "only \".00\" goes, not the integer's own zero");
  assert.equal(portalTipNumber(2.5), "2.50", "a single trailing zero stays");
  assert.equal(portalTipNumber(-3), "-3");
  assert.equal(portalTipNumber(0), "0");
  assert.equal(portalTipNumber(1.005), "1", "toFixed's binary rounding: 1.005 is 1.00499…");
  assert.equal(portalTipNumber(0.005), "0.01", "toFixed's binary rounding: 0.005 is 0.005000…01");
  assert.equal(portalTipNumber(10, false), "10.00", "a heatmap value keeps its decimals");
  assert.equal(portalTipNumber(-0.004, false), "-0.00");
  assert.equal(portalTipNumber(3.0004, false), "3.00");
});

test("portalTrackPct: an oncoprint track's % as the portal's gutter shows it, rounded twice under 3% (OncoprintUtils percentAltered, oncoprinttrackinfoview)", () => {
  const pct = (a: number, b: number) => portalTrackPct(100 * (a / b));
  assert.equal(portalTrackPct(null), "N/P");
  assert.equal(pct(0, 50), "0%");
  assert.equal(pct(1, 2500), "<1%", "the portal prints 0%; ours never does above 0");
  assert.equal(pct(24, 2500), "1%", "0.96: \"1.0\", then 1");
  assert.equal(pct(73, 5000), "2%", "1.46: \"1.5\", then rounded again to 2");
  assert.equal(pct(23, 40), "57%", "100 × (23 ÷ 40) is 57.4999… as a double");
  assert.equal(pct(5, 11), "45%");
  assert.equal(pct(40, 40), "100%");
});

test("portalFixed, portalLocale, portalRange: the density chart's numbers as the portal writes them", () => {
  assert.equal(portalFixed(-0.33174, 4), "-0.3317"); assert.equal(portalFixed(1.0e-16, 2), "0.00"); assert.equal(portalFixed(3, 2), "3.00");
  assert.equal(portalLocale(1234), "1,234"); assert.equal(portalLocale(1234.5678), "1,234.568"); assert.equal(portalLocale(Math.log(5)), "1.609");
  assert.equal(portalRange(1234, 1234), "1,234"); assert.equal(portalRange(3, 4), "(3, 4]"); assert.equal(portalRange(Math.log(5), Math.log(6)), "(1.609, 1.792]");
});

test("P1 (PAT-STM-2, PAT-STM-3): portalPercentage is 0%, <1% below 1, else Math.round", () => {
  const cases: [number, string][] = [[0, "0%"], [0.3378, "<1%"], [0.999, "<1%"], [1, "1%"], [72.4719, "72%"], [4.5608, "5%"], [72.5, "73%"], [100, "100%"]];
  // the cases are percents; portalPercentage takes the share (0–1), as the Cohort % cell passes it
  for (const [x, want] of cases) assert.equal(portalPercentage(x / 100), want, String(x));
});

test("R1 (PAT-STM-10): portalRound1 is toFixed(1), '< 0.1' when it rounds to 0 but isn't 0", () => {
  const cases: [number, string][] = [[0.4881, "0.5"], [0.04, "< 0.1"], [0, "0.0"], [12.345, "12.3"], [-0.04, "< 0.1"]];
  for (const [x, want] of cases) assert.equal(portalRound1(x), want, String(x));
});

test("C1 (PAT-STM-10): portalClinicalValue rounds non-integer numbers, returns everything else as written", () => {
  // "1e3": parseFloat 1000 but parseInt 1, so the portal treats it as a non-integer and writes "1000.0"
  const cases: [string, string][] = [["0.4881", "0.5"], ["64", "64"], ["Primary", "Primary"], ["4.0", "4.0"], ["1e3", "1000.0"], ["", ""]];
  for (const [x, want] of cases) assert.equal(portalClinicalValue(x), want, JSON.stringify(x));
});

test("F1: portalVaf gives 4 decimals below 0.01, otherwise 2", () => {
  const cases: [number, string][] = [[0.1754, "0.18"], [0.0098, "0.0098"], [0.005, "0.0050"], [0.01, "0.01"], [0, "0.0000"], [1, "1.00"], [0.38, "0.38"]];
  for (const [f, want] of cases) assert.equal(portalVaf(f), want, String(f));
});

test("F1 (PTB-GE-LC-6): portalEvolutionVaf is toFixed(2)", () => {
  const cases: [number, string][] = [[0.375, "0.38"], [0.0098, "0.01"], [1, "1.00"]];
  for (const [f, want] of cases) assert.equal(portalEvolutionVaf(f), want, String(f));
});

describe("a bar chart's count axis (STS-BAR-2: integer ticks only)", () => {
  const cases: [number, number[], number][] = [
    [219, [0, 100, 200, 300], 300],
    [40, [0, 20, 40], 40],
    [7, [0, 4, 8], 8],
    [13, [0, 5, 10, 15], 15],
    [5, [0, 2, 4, 6], 6],
    [2, [0, 1, 2], 2],
    [1, [0, 1], 1],
  ];
  for (const [max, ticks, top] of cases) test("max " + max + ": ticks " + ticks.join(", ") + ", top " + top, () => {
    const a = countAxis(max);
    assert.deepEqual(a.ticks, ticks);
    assert.equal(a.top, top);
    assert.ok(a.ticks.every(Number.isInteger));
    assert.ok(a.top >= max, "every bar fits under the top");
    assert.ok(a.ticks.length <= 4, "at most four labels on a short chart");
  });
  test("no count: a 0–1 axis, never a division by zero", () => assert.deepEqual(countAxis(0), { top: 1, ticks: [0, 1] }));
});
