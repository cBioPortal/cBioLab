// The homepage's query page in cBioPortal's words (issue #518): its heading, counts, buttons and
// their tips, the gene step's box, Submit's refusals in the portal's words, and the check pane's
// buttons that fix a symbol on its own line. scripts/gate.sh runs it against the e2e server; on its own:
//   E2E_PORT=3110 node scripts/e2e-query-pages.cjs
// The study: E2E_PORTAL_STUDY (default brca_tcga).
const { launch } = require("../e2e-browser.cjs");

const BASE = "http://127.0.0.1:" + (process.env.E2E_PORT || 3100);
const STUDY = process.env.E2E_PORTAL_STUDY || "brca_tcga";

async function main() {
  const results = [];
  const ok = (name, cond, extra) => results.push((cond ? "PASS " : "FAIL ") + "query pages: " + name + (extra ? "  [" + extra + "]" : ""));

  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1100 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const dlg = page.locator("[role=dialog].gene-query-dialog");
  /** the homepage with these studies selected, the query dialog open on them */
  const open = async (studies) => {
    await page.goto(BASE + "/?studies=" + studies.join(","), { waitUntil: "domcontentloaded" });
    await page.locator("button.querybygene:not([disabled])").waitFor({ timeout: 120000 });
    for (let i = 0; i < 10 && !(await dlg.count()); i++) { await page.locator("button.querybygene").click(); await page.waitForTimeout(1000); }
    await dlg.locator("[data-test=caseSetSelector]").filter({ hasText: /\(\d+\)/ }).waitFor({ timeout: 60000 });
  };

  // the page in the portal's words (QueryContainer, CancerStudySelector, StudySelectorStats): its
  // heading and Help link, its count of samples (the study list's, unseparated), the buttons and
  // their tips (the count once, under the list, in samples and patients), the row's sample column, and the gene step's box (no OQL hint link: the OQL help tab is beside it)
  const wordsName = "the query page in cBioPortal's words, counting samples";
  try {
    const list = await (await fetch(BASE + "/api/studies")).json();
    const st = (list.studies || list).find((s) => s.id === STUDY);
    await page.goto(BASE + "/?studies=" + STUDY, { waitUntil: "domcontentloaded" });
    await page.locator(".study-row:not(.study-head)").first().waitFor({ timeout: 120000 });
    const head = await page.evaluate(() => {
      const sec = document.querySelector("section[aria-label='choose studies']");
      const h2 = sec?.querySelector("h2")?.textContent, help = [...sec.querySelectorAll("a")].find((a) => /^Help/.test(a.textContent))?.href;
      const bar = sec?.querySelector(".sticky")?.innerText.replace(/\s+/g, " ").trim();
      const tips = [...sec.querySelectorAll(".querybygene, .exploreselected")].map((b) => b.getAttribute("data-tip"));
      return { h2, help, bar, tips, col: sec?.querySelector(".study-head .pts")?.textContent,
        // the count is under the list alone, not beside the heading too
        headCount: /studies? (selected|available)/.test(sec?.querySelector("h2")?.parentElement?.textContent || "") };
    });
    await page.getByRole("button", { name: "Deselect all" }).first().click();
    const empty = await page.evaluate(() => ({ bar: document.querySelector("section[aria-label='choose studies'] .sticky")?.innerText.replace(/\s+/g, " ").trim(),
      tip: document.querySelector(".querybygene")?.getAttribute("data-tip") }));
    await open([STUDY]);
    const gene = await dlg.evaluate((d) => ({ ph: d.querySelector("textarea[aria-label='OQL query']")?.getAttribute("placeholder"),
      hint: [...d.querySelectorAll("a")].find((a) => /^Hint: Learn Onco Query Language/.test(a.textContent))?.href }));
    await page.keyboard.press("Escape");
    ok(wordsName, head.h2 === "Select Studies for Visualization & Analysis:" && head.help === "https://docs.cbioportal.org/user-guide/by-page/#homepage" &&
      head.bar === "1 study selected (" + st.samples + " samples, " + st.patients + " patients) Deselect all Query By Gene OR Explore Selected Studies" && !head.headCount && head.tips[0] === "Continue to query configuration" &&
      head.col === "Samples" && new RegExp("^\\d+ studies available \\(\\d{" + String(st.samples).length + ",} samples, \\d+ patients\\)").test(empty.bar) &&
      empty.tip === "Please select at least one study above" && gene.ph === "Enter HUGO Gene Symbols, Gene Aliases, or OQL" &&
      gene.hint === undefined, JSON.stringify({ head, empty, gene, samples: st?.samples }));
  } catch (e) { ok(wordsName, false, String(e.message).split("\n")[0].slice(0, 200)); }

  // the check pane: each line with a symbol the portal would not take fixes it in a click (an alias
  // replaced by its official symbol, a symbol not found removed), Submit refused in the portal's words
  // meanwhile, and for invalid OQL; GAIN, which the portal reads and cBioLab's pages refuse, has its
  // symbols checked all the same, and Submit says why it is refused
  const validatorName = "the check pane's lines fix their own symbols, and Submit says what is wrong in cBioPortal's words";
  try {
    await open([STUDY]);
    const box = dlg.locator("textarea[aria-label='OQL query']");
    const pane = dlg.locator("[data-test=geneCheck]");
    const submitTip = () => dlg.evaluate((d) => [...d.querySelectorAll("button")].find((b) => b.textContent === "Submit Query")?.getAttribute("data-tip"));
    const tipIs = async (want) => { await page.waitForFunction((w) => [...document.querySelectorAll("[role=dialog] button")].find((b) => b.textContent === "Submit Query")?.getAttribute("data-tip") === w, want, { timeout: 60000 }); };
    const seen = {};
    await box.fill(""); seen.empty = await submitTip();
    await box.fill("TP53 P53 NOTAGENE");
    await pane.getByRole("button", { name: "Remove NOTAGENE" }).waitFor({ timeout: 60000 });
    await tipIs("Please edit the gene symbols."); seen.invalid = await submitTip();
    await pane.getByRole("button", { name: "Use TP53 for P53" }).click();
    await page.waitForFunction(() => document.querySelector("[role=dialog] textarea[aria-label='OQL query']").value === "TP53 TP53 NOTAGENE", null, { timeout: 10000 });
    await pane.getByRole("button", { name: "Remove NOTAGENE" }).click();
    seen.fixed = await box.inputValue();
    seen.validator = await dlg.locator("[data-test=geneValidator]").count();
    await box.fill("KRAS\nTP53: FOO(");
    await tipIs("Cannot validate gene symbols because of invalid OQL."); seen.oql = await submitTip();
    await box.fill("KRAS: GAIN");
    await page.waitForFunction(() => /GAIN/.test([...document.querySelectorAll("[role=dialog] button")].find((b) => b.textContent === "Submit Query")?.getAttribute("data-tip") || ""), null, { timeout: 60000 });
    seen.gain = await submitTip();
    await page.keyboard.press("Escape");
    ok(validatorName, seen.empty === "Please enter one or more gene symbols." && seen.invalid === "Please edit the gene symbols." &&
      seen.fixed === "TP53 TP53" && seen.validator === 0 && seen.oql === "Cannot validate gene symbols because of invalid OQL." &&
      /GAIN/.test(seen.gain || ""), JSON.stringify(seen));
  } catch (e) { ok(validatorName, false, String(e.message).split("\n")[0].slice(0, 200)); }

  // quick select, cbioportal.org's buttons by default (lib/quick-select.ts): "TCGA PanCancer Atlas
  // Studies" selects every listed study whose id holds pan_can_atlas, in place of the selection;
  // the row is hidden while a search narrows the list, as the portal's is
  const quickName = "quick select: cbioportal.org's buttons, a click replaces the selection, hidden while searching";
  try {
    const list = await (await fetch(BASE + "/api/studies")).json();
    const pan = (list.studies || list).map((s) => s.id).filter((id) => id.includes("pan_can_atlas"));
    await page.goto(BASE + "/?studies=" + STUDY, { waitUntil: "domcontentloaded" });
    await page.locator(".study-row:not(.study-head)").first().waitFor({ timeout: 120000 });
    const labels = await page.locator("section[aria-label='choose studies'] button", { hasText: /^(TCGA PanCancer Atlas Studies|Curated set of non-redundant studies)$/ }).allInnerTexts();
    const button = page.getByRole("button", { name: "TCGA PanCancer Atlas Studies", exact: true });
    let picked = null;
    if (pan.length) {
      await button.click();
      await page.waitForFunction(() => /studies=/.test(location.search) && !new URLSearchParams(location.search).get("studies").split(",").some((s) => !s.includes("pan_can_atlas")), null, { timeout: 10000 });
      picked = new URLSearchParams(new URL(page.url()).search).get("studies").split(",");
    }
    await page.getByLabel("search studies").fill("breast");
    await page.waitForTimeout(500);
    const hidden = !(await button.count());
    ok(quickName, labels.length === 2 && hidden && (!pan.length || (picked.length === pan.length && picked.every((id) => pan.includes(id)))),
      JSON.stringify({ labels, pan: pan.length, picked: picked && picked.length, hidden }));
  } catch (e) { ok(quickName, false, String(e.message).split("\n")[0].slice(0, 200)); }

  ok("no JS errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  await browser.close();
  console.log(results.join("\n"));
  process.exit(results.some((x) => x.startsWith("FAIL")) ? 1 : 0);
}
main().catch((e) => { console.error("FATAL", e); process.exit(2); });
