// Taking and comparing screenshots, shared by `npm run visual` (scripts/visual.ts) and the pull
// request job (scripts/visual-pr.ts).
//
// The harness finds nothing by CSS class, so restyling the app cannot break it. A page is settled
// when no element is aria-busy, no infinite animation runs (a spinner or a skeleton is one, and
// document.getAnimations() names them without knowing their classes), the network has gone quiet,
// and screenshots taken a moment apart are identical. Text that changes from run to run (query
// timings, the build stamp) is replaced before the shot.
import { writeFileSync } from "node:fs";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";
import type { Shot } from "./shots.ts";

/** a pixel counts as changed past this colour distance (pixelmatch's 0..1 threshold) */
const PIXEL_THRESHOLD = 0.1;
/**
 * At most this many changed pixels, scattered, is reported as NOISE rather than a failure: the
 * oncoprint canvas's anti-aliasing varies by a few dozen pixels between identical renders. A real
 * change (a 1px border moving along one card) is hundreds.
 */
export const NOISE_PX = Number(process.env.VISUAL_NOISE_PX || 50);
export const VIEWPORT = { width: 1360, height: 900 };
export type Scheme = "light" | "dark";
export const SCHEMES: Scheme[] = ["light", "dark"];

/** run-to-run noise, replaced in the DOM before each shot */
async function normalize(page: any) {
  await page.evaluate(() => {
    // a timing is rendered as "<number>ms" or "<number> + <number> draw", often split across text
    // nodes ({ms.toLocaleString()}ms), so numbers are matched by the text that follows them too
    const nodes: Text[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
    const unit = /^\s?(ms|s|draw\))\b/;
    nodes.forEach((n, i) => {
      let t = n.nodeValue || "";
      t = t.replace(/\d[\d,.]*(\s?)(ms|s)\b/g, "0$1$2");
      const after = nodes[i + 1]?.nodeValue || "";
      if (unit.test(after) || /^\s?\+\s?$/.test(after)) t = t.replace(/\d[\d,.]*(\s?)$/, "0$1");
      if (/^\s?\+\s?$/.test(nodes[i - 1]?.nodeValue || "") && /^\s?draw/.test(after)) t = t.replace(/\d[\d,.]*/, "0");
      if (t !== n.nodeValue) n.nodeValue = t;
    });
    for (const a of document.querySelectorAll("footer a[href*='/commit/']")) a.textContent = "build";
    // next dev's own overlay is not part of the app
    for (const el of document.querySelectorAll("nextjs-portal")) (el as HTMLElement).style.display = "none";
  });
}

async function settle(page: any): Promise<Buffer> {
  const deadline = Date.now() + 180000;
  let last: Buffer | null = null;
  while (Date.now() < deadline) {
    // still loading: something is aria-busy, or a spinner or skeleton (an infinite animation) runs
    await page.waitForFunction(() => !document.querySelector("[aria-busy='true']") &&
      !document.getAnimations().some((a) => a.playState === "running" && a.effect?.getTiming().iterations === Infinity),
      null, { timeout: Math.max(1000, deadline - Date.now()), polling: 250 })
      .catch(() => { throw new Error("never settled: still loading after 3 minutes (an element is aria-busy, or a spinner or skeleton still runs)"); });
    await page.waitForLoadState("networkidle", { timeout: Math.max(1000, deadline - Date.now()) }).catch(() => {});
    await page.waitForTimeout(600);
    await normalize(page);
    const buf: Buffer = await page.screenshot({ fullPage: true, caret: "hide" });
    if (last && buf.equals(last)) {
      // a quiet moment between two requests can pass all of the above; it must hold
      await page.waitForTimeout(1500);
      await normalize(page);
      const again: Buffer = await page.screenshot({ fullPage: true, caret: "hide" });
      if (again.equals(buf)) return buf;
      last = again;
      continue;
    }
    last = buf;
  }
  throw new Error("never settled (still changing after 3 minutes)");
}

/** changed pixels between two shots; the diff image is written to `diffPath` when any changed */
export function compare(a: Buffer, b: Buffer, diffPath: string): { changed: number; total: number; note?: string } {
  const A = PNG.sync.read(a), B = PNG.sync.read(b);
  const w = Math.max(A.width, B.width), h = Math.max(A.height, B.height);
  const grow = (p: PNG) => {
    if (p.width === w && p.height === h) return p;
    const out = new PNG({ width: w, height: h, fill: true });
    out.data.fill(255);
    PNG.bitblt(p, out, 0, 0, p.width, p.height, 0, 0);
    return out;
  };
  const diff = new PNG({ width: w, height: h });
  const changed = pixelmatch(grow(A).data, grow(B).data, diff.data, w, h, { threshold: PIXEL_THRESHOLD });
  if (changed) writeFileSync(diffPath, PNG.sync.write(diff));
  const note = A.width !== B.width || A.height !== B.height ? `size ${A.width}x${A.height} → ${B.width}x${B.height}` : undefined;
  return { changed, total: w * h, note };
}

/** a difference small and scattered enough to be anti-aliasing rather than a change */
export const isNoise = (r: { changed: number; note?: string }) => r.changed > 0 && r.changed <= NOISE_PX && !r.note;

/** the dev server restarts itself when it dies (serve-<port>.sh); wait for it rather than failing */
async function serverUp(page: any, base: string) {
  for (let i = 0; i < 60; i++) {
    try { if ((await page.request.get(base + "/api/version", { timeout: 10000 })).ok()) return; } catch {}
    await page.waitForTimeout(5000);
  }
  throw new Error("server at " + base + " did not come back within 5 minutes");
}

export interface Taken { png: Buffer; status: number | null; errors: string[]; text: string }

/** one shot of `base` + its path in one colour scheme, settled; throws when it cannot be taken */
export async function take(browser: any, base: string, s: Shot, scheme: Scheme): Promise<Taken> {
  const ctx = await browser.newContext({ colorScheme: scheme, viewport: VIEWPORT });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e: Error) => errors.push(e.message));
  try {
    let status: number | null = null;
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await page.goto(base + s.path, { waitUntil: "domcontentloaded", timeout: 120000 });
        status = res ? res.status() : null;
        break;
      } catch (e) {
        if (attempt >= 2 || !/ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_EMPTY_RESPONSE/.test(String(e))) throw e;
        await serverUp(page, base);
      }
    }
    if (s.setup) await s.setup(page);
    const png = await settle(page);
    // what the shot can show, for the job's check that no secret is on it: the rendered text, the
    // figures' SVG labels and the fields' values (innerText leaves those out). Not textContent, which
    // also holds the inline scripts' data (Next's payload) and closed panels, none of which is in the image.
    const text: string = await page.evaluate(() => [
      document.body.innerText,
      ...[...document.querySelectorAll("svg text")].map((t) => t.textContent || ""),
      ...[...document.querySelectorAll("input:not([type=hidden]), textarea, select")].map((e) => (e as HTMLInputElement).value || ""),
    ].join("\n"));
    return { png, status, errors, text };
  } finally {
    await ctx.close();
  }
}

/** run `work` over `items`, `n` at a time */
export async function pool<T>(items: T[], n: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.max(1, n) }, async () => {
    while (next < items.length) await work(items[next++]);
  }));
}
