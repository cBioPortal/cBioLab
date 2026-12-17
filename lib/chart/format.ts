// THE number formats for figures and the tables beside them. One rule per kind of number, so a
// p-value, a percentage or a count reads the same in every view, and in the HTML beside it.

/** what a number is; its rule follows from that (KINDS) */
export type NumberKind = "p" | "q";
/**
 * Where it is printed: a table cell or figure label, a tooltip, a sentence (which names it: "p = 0.012"),
 * a downloaded file (full precision), or text a model reads.
 */
export type NumberSurface = "cell" | "tip" | "text" | "file" | "agent";

/** below this a p- or q-value is written as a bound on screen, cBioPortal's 10^-10 */
const P_FLOOR = 1e-10;
/** what a p- or q-value too small for a double (stored as 0) is written as in a file: a number, so the column stays one */
const P_FILE_FLOOR = 1e-300;

/**
 * A p- or q-value. On screen, cBioPortal's toConditionalPrecisionWithMinimum(x, 3, 0.01, -10)
 * (FormatUtils.tsx): three decimals in exponent form from 1e-6 up to 0.01 ("1.235e-4"), else three
 * significant digits ("0.0123", "3.86e-8"), and "< 10⁻¹⁰" for anything smaller. The portal leaves the
 * bound out of some tables, where an underflowed 0 reads "0.00" (cBioPortal/cbioportal#10818); here a
 * p-value never reads as zero. Outside 0–1 it is no p-value: "–".
 */
function pValue(p: number, surface: NumberSurface): string {
  if (!(p >= 0 && p <= 1 + 1e-9)) return surface === "file" ? "" : "–";
  if (surface === "file") return String(p === 0 ? P_FILE_FLOOR : p);
  if (surface === "agent") return p < P_FILE_FLOOR ? "< 1e-300" : p.toPrecision(3);
  if (p < P_FLOOR) return "< 10⁻¹⁰";
  return p >= 1e-6 && p < 0.01 ? p.toExponential(3) : p.toPrecision(3);
}

const named = (name: string, digits: string) => name + (digits.startsWith("<") ? " " : " = ") + digits;

/** each kind's rule, given a number that is there */
const KINDS: Record<NumberKind, (x: number, surface: NumberSurface) => string> = {
  p: (x, s) => s === "text" ? named("p", pValue(x, s)) : pValue(x, s),
  q: (x, s) => s === "text" ? named("q", pValue(x, s)) : pValue(x, s),
};

/** A number as its kind is printed on a surface; a missing one is "–", or empty in a file. */
export function formatNumber(x: number | null | undefined, kind: NumberKind, surface: NumberSurface = "cell"): string {
  if (x == null || Number.isNaN(x)) return surface === "file" ? "" : "–";
  return KINDS[kind](x, surface);
}

/** a count: 12,345 */
export const fmtInt = (n: number): string => Math.round(n).toLocaleString("en-US");

/**
 * A measured value at three significant figures, with thousands separators and no trailing
 * zeros: 44.85 → "44.9", 0.000123 → "0.000123", 1234567 → "1,234,567", 1.2e-7 → "1.2e-7".
 */
export function fmtNum(n: number, sig = 3): string {
  if (!Number.isFinite(n)) return n > 0 ? "∞" : n < 0 ? "−∞" : "–";
  if (n === 0) return "0";
  const a = Math.abs(n);
  if (a >= 10 ** sig) return minus(Math.round(n).toLocaleString("en-US"));
  if (a < 1e-4) return minus(trimExp(n.toExponential(Math.max(0, sig - 2))));
  return minus(trimZeros(n.toPrecision(sig)));
}

/** a percentage given as 0–100: one decimal, "<0.1%" for a sliver, never "0%" for something */
export function fmtPct(pct: number, decimals = 1): string {
  if (!Number.isFinite(pct)) return "–";
  if (pct === 0) return "0%";
  const floor = 10 ** -decimals;
  if (Math.abs(pct) < floor) return (pct < 0 ? "−" : "") + "<" + floor + "%";
  if (pct === 100) return "100%";
  return minus(pct.toFixed(decimals)) + "%";
}

/**
 * A variant allele frequency as cbioportal.org writes it (getFormattedFrequencyValue,
 * TumorAlleleFreqColumnFormatter.tsx): 4 decimals below 0.01, else 2 — 0.0098 → "0.0098", 0.1754 → "0.18".
 */
export function portalVaf(f: number): string {
  return f < 0.01 ? f.toFixed(4) : f.toFixed(2);
}

/**
 * A VAF as the portal's Genomic Evolution tooltip writes it (mutationTooltip,
 * PatientViewMutationsTabUtils.tsx): always 2 decimals — 0.0098 → "0.01", 0.375 → "0.38".
 */
export const portalEvolutionVaf = (f: number): string => f.toFixed(2);

/**
 * A share of a Study View chart (0–100), as cbioportal.org writes it (`getFrequencyStr`,
 * StudyViewUtils.tsx): "0%", one decimal, "99.9%" for anything from 99.9 up to but short of 100,
 * "<0.1%" below a tenth, "NA" when negative or not a number.
 */
export function portalFreq(pct: number): string {
  if (!(pct >= 0)) return "NA";
  if (pct === 0) return "0%";
  if (pct < 100 && pct >= 99.9) return "99.9%";
  return pct >= 0.1 ? pct.toFixed(1) + "%" : "<0.1%";
}

/**
 * An oncoprint track's altered percent, `100 * (altered / profiled)` as the portal computes it, as
 * its gutter and gap labels show it: OncoprintUtils percentAltered writes one decimal below 3%
 * and an integer from there, and the track-info view parses that and
 * rounds it again to an integer, "<1" between 0 and 1 (oncoprinttrackinfoview 80-97). Ours alone:
 * a percent above 0 is never "0%" (the portal prints 1 of 2,500 as "0%"); it is "<1%". Nothing
 * profiled (null) is "N/P".
 */
export function portalTrackPct(pct: number | null | undefined): string {
  if (pct == null || Number.isNaN(pct)) return "N/P";
  const shown = parseFloat(pct < 3 ? pct.toFixed(1) : pct.toFixed());
  return shown < 1 && pct > 0 ? "<1%" : Math.round(shown) + "%";
}

/** a share given as 0–1, as a percentage */
export const fmtShare = (f: number, decimals = 1): string => fmtPct(f * 100, decimals);

/** An altered share (0–1) as cBioPortal's Genomic Alterations table writes it: a percentage to 2 decimals (EnrichmentsUtil, toFixed(2)), "12.28%". */
export const portalAlteredPct = (f: number): string => (f * 100).toFixed(2) + "%";

/**
 * A correlation coefficient as cBioPortal's Plots tab keeps it before showing or testing it: rounded
 * to 5 decimals (cbioportal-frontend ScatterPlot.tsx pearsonCorr / spearmanCorr,
 * `Number(…toFixed(5))`, PLT-STM-4…6).
 */
export const portalR5 = (r: number): number => Number(r.toFixed(5));

/**
 * A correlation coefficient as cBioPortal's Plots tab writes it: `toFixed(2)` of its 5-decimal value,
 * an ASCII hyphen for the sign (ScatterPlot.tsx correlationInfo, PLT-STM-4; −0.05509 → "-0.06").
 */
export const portalCorr = (r: number): string => portalR5(r).toFixed(2);

/**
 * A regression line as cBioPortal's Plots tab labels it (regression@2.0.1 linear's `string`,
 * PLT-STM-7): "y = -0.1x + 11.91", or "y = 0.5x" when the intercept is 0, the numbers as JavaScript
 * prints them after rounding. A negative intercept reads "- 1.2", where the portal prints "+ -1.2".
 */
export function portalEquation(slope: number, intercept: number): string {
  const n = (x: number) => String(x === 0 ? 0 : x);
  if (intercept === 0) return "y = " + n(slope) + "x";
  return "y = " + n(slope) + "x " + (intercept < 0 ? "- " + n(-intercept) : "+ " + n(intercept));
}

/**
 * A Kaplan–Meier median with its 95% interval as cBioPortal's survival summary writes it
 * (SurvivalUtil.getMedian): months to 2 decimals, an end the band never reaches "NA" —
 * "62.79 (56.25 - NA)", "65.85 (51.48 - 80.20)", "NA" when the median is not reached.
 */
export function portalMedianCi(median: number | null, lo: number | null, hi: number | null): string {
  if (median == null) return "NA";
  if (lo == null && hi == null) return median.toFixed(2);
  return median.toFixed(2) + " (" + (lo == null ? "NA" : lo.toFixed(2)) + " - " + (hi == null ? "NA" : hi.toFixed(2)) + ")";
}

/**
 * A value at two significant digits, as cBioPortal's FormatUtils.formatNumberValueInSignificantDigits(x, 2)
 * writes it for the mutation table's SIGNAL and gnomAD frequencies: no exponent, no separators,
 * 0 as "0" (0.0000583 → "0.000058", 0.125 → "0.13", 1234 → "1200").
 */
export const portalSig2 = (x: number): string => x === 0 ? "0" : String(Number(x.toLocaleString("en-US", { maximumSignificantDigits: 2 }).replace(/,/g, "")));

/**
 * A share given as 0–1, as cBioPortal's FormatUtils.formatPercentValue writes it: one decimal and
 * no % sign, "< 0.1" when it rounds to nothing, "-" when missing (0.0234 → "2.3", 0 → "0.0").
 */
export function portalPct(f: number | null): string {
  if (f == null || Number.isNaN(f)) return "-";
  return portalRound1(f * 100);
}

/** A number to one decimal as cbioportal-utils formatPercentValue writes it: "< 0.1" when it rounds to nothing but is not 0. */
export function portalRound1(x: number): string {
  const fixed = x.toFixed(1);
  return x !== 0 && Number(fixed) === 0 ? "< 0.1" : fixed;
}

/**
 * A clinical value in the Patient page's attribute tables (ClinicalInformationPatientTable
 * getDisplayValue): a non-integer number to one decimal (portalRound1: Fraction Genome Altered
 * 0.4881 → "0.5"), anything else as stored.
 */
export function portalClinicalValue(v: string): string {
  if (v.trim() === "" || Number.isNaN(Number(v))) return v;
  const f = parseFloat(v);
  return f !== parseInt(v, 10) ? portalRound1(f) : v;
}

/**
 * A p- or q-value's digits: two decimals at 0.1 and up, two significant figures down to 0.001,
 * then scientific; below the double-precision floor it is "<1e-300", never "0".
 */
export function pDigits(p: number): string {
  if (!Number.isFinite(p)) return "–";
  if (p <= 1e-300) return "<1e-300";
  if (p >= 0.1) return p.toFixed(2);
  if (p >= 0.001) return trimZeros(p.toPrecision(2));
  return trimExp(p.toExponential(1));
}

/** "p = 0.012", "p = 3.4e-7", "p < 1e-300" */
export const fmtP = (p: number, name = "p"): string => {
  const d = pDigits(p);
  return d.startsWith("<") ? name + " < " + d.slice(1) : name + " = " + d;
};
export const fmtQ = (q: number): string => fmtP(q, "q");

/** a ratio (hazard, odds): two decimals, so an estimate and its interval line up */
export const fmtRatio = (r: number): string => Number.isFinite(r) && r >= 0.01 && r < 100 ? r.toFixed(2) : fmtNum(r, 2);

/** a 95% confidence interval, each end in the estimate's own format: "95% CI 1.01–1.50" */
export const fmtCI95 = (lo: number, hi: number, f: (n: number) => string = fmtRatio): string => "95% CI " + f(lo) + "–" + f(hi);

/** an estimate with its 95% interval: "1.23 (95% CI 1.01–1.50)" */
export const fmtEstimateCI = (est: number, lo: number, hi: number, f: (n: number) => string = fmtRatio): string =>
  f(est) + " (" + fmtCI95(lo, hi, f) + ")";

/** months, to one decimal: "37.2 mo" */
export const fmtMonths = (m: number): string => (Math.round(m * 10) / 10).toLocaleString("en-US") + " mo";

/** a confidence interval: "[1.2–3.4]" */
export const fmtCI = (lo: number, hi: number, f: (n: number) => string = fmtNum): string => "[" + f(lo) + "–" + f(hi) + "]";

/** tick labels for one axis: the same number of decimals on every tick, read off the step */
export function tickFormat(step: number): (n: number) => string {
  const dec = step > 0 && step < 1 ? Math.min(6, Math.ceil(-Math.log10(step) - 1e-9)) : 0;
  const big = step >= 1e6;
  return (n: number) => {
    if (big) return minus(trimZeros((n / 1e6).toFixed(Math.max(0, Math.ceil(-Math.log10(step / 1e6) - 1e-9)))) + "M");
    return minus(n.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec }));
  };
}

const minus = (s: string) => s.replace(/^-/, "−");
const trimZeros = (s: string) => s.includes(".") && !s.includes("e") ? s.replace(/\.?0+$/, "") : s;
const trimExp = (s: string) => s.replace(/\.0+e/, "e").replace(/(\.\d*?)0+e/, "$1e").replace("e+", "e");

/**
 * A number in an oncoprint tooltip, as the portal writes it (TooltipUtils): two decimals, with a
 * clinical value's ".00" dropped ("12", "2.45"); a heatmap value keeps them ("1.00").
 */
export function portalTipNumber(x: number, clinical = true): string {
  const s = x.toFixed(2);
  return clinical && s.endsWith(".00") ? s.slice(0, -3) : s;
}

/** a value carried as float32, at the seven significant digits it holds ("2.446799", not 2.4467992782592773) */
export const fmtFloat32 = (x: number): string => String(Number(x.toPrecision(7)));

/** a number to `d` places, as the portal's `toFixed(d)` writes it, with a hyphen for minus ("-0.3317") */
export const portalFixed = (x: number, d: number): string => x.toFixed(d);

/** a number to at most `d` places with trailing zeros dropped, as the portal's toFixedWithoutTrailingZeros ("58.25", "69", "52.5") */
export const portalFixedTrim = (x: number, d: number): string => String(Number(x.toFixed(d)));

/** a number as the portal's bare `toLocaleString()` writes it in an en-US browser: separators, three decimals at most ("1,234.568") */
export const portalLocale = (x: number): string => x.toLocaleString("en-US");

/**
 * A bin's span as the portal's formatRange(min, max) writes it (StudyViewUtils.tsx:649-673): one
 * value when the ends agree, else "(min, max]" ("(3, 4]", "(1.609, 1.792]").
 */
export const portalRange = (min: number, max: number): string =>
  min === max ? portalLocale(min) : "(" + portalLocale(min) + ", " + portalLocale(max) + "]";

/** a MutSig / GISTIC q-value as the portal's gene-table download writes it (getQValue, StudyViewUtils.tsx:2431): 0 as "0", else 3-digit exponential */
export function portalQValue(q: number): string {
  return q === 0 ? "0" : q.toExponential(3);
}

/** a q-value as the portal's MutSig and GISTIC icon tooltips write it: `(q || 0).toExponential(3)` (MutSig.tsx, Gistic.tsx) */
export function portalQTip(q: number): string {
  return (q || 0).toExponential(3);
}

/**
 * A filtered table's samples and patients as the portal's reset panel writes them (PatientSampleSummary):
 * "3 samples / 2 patients", or one count for both when they are equal, "5 samples/patients".
 */
export function portalKeptUnits(samples: number, patients: number): string {
  if (samples !== patients) return samples + (samples === 1 ? " sample" : " samples") + " / " + patients + (patients === 1 ? " patient" : " patients");
  return samples + (samples === 1 ? " sample/patient" : " samples/patients");
}

/**
 * The portal's note on a table's count for one patient's rows repeated across samples, as MutationMapper
 * multipleMutationInfo writes it (the bare number); undefined when there are none.
 */
export const portalDuplicatesNote = (n: number | undefined, one: string, many: string): string | undefined =>
  n ? "includes " + String(n) + " duplicate " + (n === 1 ? one : many) + " in patients with multiple samples" : undefined;

/**
 * A share given as 0–1 as the portal's frequency bars write it (FormatUtils getPercentage): "0%",
 * "<1%" below one percent, else the whole percent, Math.round's (2.5 → "3%").
 */
export function portalPercentage(proportion: number): string {
  const perc = 100 * proportion;
  if (perc === 0) return "0%";
  return perc < 1 ? "<1%" : Math.round(perc) + "%";
}

/**
 * altered ÷ sequenced as the portal's percentAltered writes it (OncoprintUtils 857-876), the value of
 * the Download tab's frequency file: "N/P" when nothing was sequenced; below 3% one decimal, dropped
 * when it is 0 ("2.5%", "2%"); else a whole percent.
 */
export function portalPercentAltered(altered: number, sequenced: number): string {
  if (sequenced === 0) return "N/P";
  const p = altered / sequenced, percent = 100 * p;
  let fixed = p < 0.03 ? percent.toFixed(1) : percent.toFixed();
  if (p < 0.03 && fixed.endsWith("0")) fixed = percent.toFixed();
  return fixed + "%";
}

/**
 * A value rounded to `sig` significant digits, kept a number: what a result's long per-gene columns
 * carry when they need not hold every bit (the page writes p and q to 3 digits). Not finite → as is.
 */
export const roundSig = (x: number, sig: number): number => Number.isFinite(x) && x !== 0 ? Number(x.toPrecision(sig)) : x;
/** A value rounded to `places` decimal places, kept a number (a mean the page writes to 2 places). */
export const roundPlaces = (x: number, places: number): number => Number.isFinite(x) ? Math.round(x * 10 ** places) / 10 ** places : x;
/** A byte count in megabytes, one decimal: "2.5 MB". */
export const fmtMb = (bytes: number): string => (bytes / 1e6).toFixed(1) + " MB";

/**
 * A number rounded to two decimals as lodash's _.round(x, 2) does it, by shifting the exponent so 1.005 rounds
 * to 1.01 (Math.round(1.005 * 100) / 100 gives 1): the Cancer Types Summary popover's percentages
 * (CancerSummaryChart percentageRounder), printed as JavaScript prints the number (90.43, 0.1, 100).
 */
export function portalRound2(x: number): number {
  const [m, e] = (String(x) + "e").split("e");
  const shifted = Math.round(+(m + "e" + (+e + 2)));
  const [m2, e2] = (String(shifted) + "e").split("e");
  return +(m2 + "e" + (+e2 - 2));
}

/**
 * A study-view bar's range as cbioportal.org's bar tooltip writes it (`formatRange`,
 * StudyViewUtils.tsx): "(20, 25]" for an interval, "≤18" / ">90" for an outlier bar, "≤20-25" when
 * one has both ends, "5" for one value, the word itself for a category; numbers by toLocaleString.
 */
export function portalBinRange(b: { start?: number | null; end?: number | null; special?: string | null; value?: string | null }): string {
  if (b.value != null) return b.value;
  const n = (x: number) => x.toLocaleString("en-US");
  if (b.special) {
    const sym = b.special === "<=" ? "≤" : b.special;
    if (b.start != null && b.end != null) return sym + n(b.start) + "-" + n(b.end);
    const at = b.start ?? b.end;
    return sym + (at != null ? n(at) : "");
  }
  if (b.start != null && b.end != null) return b.start === b.end ? n(b.start) : "(" + n(b.start) + ", " + n(b.end) + "]";
  return n((b.start ?? b.end)!);
}

const SUPERSCRIPT: Record<string, string> = { "-": "⁻", "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹" };

/**
 * A log-scale bar chart's tick as cbioportal.org writes it (`formatNumericalTickValues`,
 * StudyViewUtils.tsx): −10, −1, 0, 1 and 10 as themselves; another power of ten as 10ⁿ ("−10⁵"
 * for a negative value); a half-step tick (31, 316, …) blank.
 */
export function portalLogTick(v: number): string {
  if ([-10, -1, 0, 1, 10].includes(v)) return minus(String(v));
  const e = Math.log10(Math.abs(v));
  const k = Math.round(e);
  if (Math.abs(e - k) > 1e-9) return "";
  return (v < 0 ? "−" : "") + "10" + String(k).split("").map((c) => SUPERSCRIPT[c]).join("");
}

/**
 * The Study View's selection as cbioportal.org writes it (`StudyResultsSummary`, STV-AB-1):
 * "Selected: 23 patients | 61 samples", the "Selected:" only while the charts are filtered.
 */
export const portalSelectedInfo = (patients: number, samples: number, filtered: boolean): string =>
  (filtered ? "Selected: " : "") + patients.toLocaleString("en-US") + " patients | " + samples.toLocaleString("en-US") + " samples";
