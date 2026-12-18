// The homepage's query page in cBioPortal's words (issue #518): its heading, counts, buttons and
// their tips, the gene step's box, Submit's refusals in the portal's words, and the check pane's
// buttons that fix a symbol on its own line. scripts/gate.sh runs it against the e2e server; on its own:
//   E2E_PORT=3110 node scripts/e2e-query-pages.cjs
// The studies: E2E_PORTAL_STUDY (default brca_tcga) and, where listed, coadread_tcga_pub.
const { launch } = require("../e2e-browser.cjs");

const BASE = "http://127.0.0.1:" + (process.env.E2E_PORT || 3100);
const PORTAL = "https://www.cbioportal.org";
const STUDY = process.env.E2E_PORTAL_STUDY || "brca_tcga", SECOND = "coadread_tcga_pub";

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

  // the portal's frame (lib/portal-frame.ts, app/_ui/site-header.tsx; #518 design review): cBioPortal's
  // header and links on every page (a dark system shows the page dark), none of cBioLab's own pages
  // or tools (the light/dark switch, Copy link and the sign-in among them) until ?labs=on (remembered in this browser, ?labs=off undoes
  // it), no Example Queries column, and the GENIE notice
  const frameName = "the portal's frame: its header and links on every page, dark mode, cBioLab's own links and a stored light/dark choice only with ?labs=on (remembered, ?labs=off), ?saved= opening the manager, no Example Queries, the GENIE notice";
  try {
    const dark = await browser.newContext({ viewport: { width: 1400, height: 1000 }, colorScheme: "dark" });
    // a light/dark choice stored earlier (with labs on, or before the switch moved behind it) applies only
    // with labs on: without labs the switch is hidden, so the page follows the system (dark here)
    await dark.addInitScript(() => { try { localStorage.setItem("cbiolab-theme", "light"); } catch { /* about:blank has no storage */ } });
    const fp = await dark.newPage();
    const read = () => fp.evaluate(() => ({
      nav: [...document.querySelectorAll("header nav[aria-label=cBioPortal] a")].map((a) => [a.textContent, a.getAttribute("href")]),
      logo: document.querySelector("header img")?.getAttribute("alt"),
      labs: [...document.querySelectorAll("header nav[aria-label=cBioLab] a.toplink")].map((a) => a.textContent),
      own: document.querySelectorAll("header .savedbtn").length + [...document.querySelectorAll("header button")].filter((b) => /Clear cache/i.test(b.textContent)).length,
      toggle: document.querySelectorAll("header button[aria-label^='switch to']").length,
      theme: document.documentElement.getAttribute("data-theme"),
      bg: getComputedStyle(document.body).backgroundColor,
      examples: document.querySelectorAll(".example-queries").length,
      genie: document.querySelector(".genie-notice")?.textContent || "",
      stored: localStorage.getItem("cbiolab-labs"),
      address: location.search,
    }));
    await fp.goto(BASE + "/?studies=" + STUDY, { waitUntil: "domcontentloaded" });
    await fp.locator(".study-row:not(.study-head)").first().waitFor({ timeout: 120000 });
    const got = await read();
    const logo = await (await fetch(BASE + "/cbioportal_logo.png")).arrayBuffer();
    // a page of cBioLab's own wears the same header
    await fp.goto(BASE + "/rationale", { waitUntil: "domcontentloaded" });
    await fp.locator("header nav[aria-label=cBioPortal] a").first().waitFor({ timeout: 60000 });
    const other = await read();
    // labs on: cBioLab's links and tools join the header, the choice kept and the parameter dropped
    await fp.goto(BASE + "/rationale?labs=on", { waitUntil: "domcontentloaded" });
    await fp.locator("header nav[aria-label=cBioLab]").waitFor({ timeout: 60000 });
    const on = await read();
    await fp.goto(BASE + "/", { waitUntil: "domcontentloaded" });
    await fp.locator("header nav[aria-label=cBioLab]").waitFor({ timeout: 60000 });
    const kept = await read();
    await fp.goto(BASE + "/?labs=off", { waitUntil: "domcontentloaded" });
    await fp.waitForFunction(() => localStorage.getItem("cbiolab-labs") === "off", null, { timeout: 60000 });
    const off = await read();
    // ?saved=<tab> opens the saved-work manager, the parameter then dropped
    await fp.goto(BASE + "/?saved=cohorts", { waitUntil: "domcontentloaded" });
    const savedOpen = await fp.locator("[role=tablist][aria-label='saved work']").waitFor({ timeout: 30000 }).then(() => true, () => false);
    const savedDropped = !new URL(fp.url()).searchParams.has("saved");
    await dark.close();
    const labels = got.nav.map((n) => n[0]);
    const want = ["Data Sets", "Web API", "Tutorials/Webinars", "FAQ", "News", "Visualize Your Data", "About", "Roadmap", "cBioPortal Installations", "Chat", "Donate"];
    const labLinks = ["studies", "examples", "paper reproductions", "hypothesis campaigns", "how we verify", "rationale"];
    ok(frameName, got.logo === "cBioPortal for Cancer Genomics" && logo.byteLength > 1000 &&
      JSON.stringify(labels) === JSON.stringify(want) && got.nav[0][1] === PORTAL + "/datasets" &&
      got.toggle === 0 && on.toggle === 1 && got.theme === null && got.bg !== "rgb(255, 255, 255)" &&
      got.labs.length === 0 && got.own === 0 && got.examples === 0 &&
      JSON.stringify(other.nav.map((n) => n[0])) === JSON.stringify(want) && other.labs.length === 0 && other.own === 0 &&
      JSON.stringify(on.labs) === JSON.stringify(labLinks) && on.own === 2 && on.stored === "on" && !/labs=/.test(on.address) && on.theme === "light" &&
      kept.labs.length === labLinks.length && off.labs.length === 0 && off.own === 0 && !/labs=/.test(off.address) && off.theme === null &&
      savedOpen && savedDropped &&
      /^Looking for AACR Project GENIE, the largest public clinicogenomic cancer dataset\? It's available here\./.test(got.genie),
      JSON.stringify({ got: { ...got, nav: got.nav.length }, other: other.labs, on: { labs: on.labs, own: on.own, toggle: on.toggle, stored: on.stored, address: on.address, theme: on.theme }, kept: kept.labs.length, off: { labs: off.labs, address: off.address, theme: off.theme }, logo: logo.byteLength, savedOpen, savedDropped }));
  } catch (e) { ok(frameName, false, String(e.message).split("\n")[0].slice(0, 200)); }

  // the portal's Data type filter (lib/data-type-filter.ts): its rows with the studies and samples
  // the study list's counts give, ticking one keeps the studies that have it and hides the quick
  // select, and a search that lists nothing greys every row
  const typesName = "Data type: each type some study has, with its studies and samples; ticked, it filters the list and hides quick select";
  try {
    const list = await (await fetch(BASE + "/api/studies")).json();
    const all = list.studies || list;
    await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
    await page.locator(".study-row:not(.study-head)").first().waitFor({ timeout: 120000 });
    const filters = await page.getByRole("button", { name: /^Filters/ }).count();
    await page.locator("button.datatypefilter").click();
    const items = page.locator("[role=menuitemcheckbox]");
    await items.first().waitFor({ timeout: 10000 });
    const rowsShown = (await items.allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
    // what the rows should say, from the study list's own counts
    const NAMES = { sequencedSampleCount: "Mutations", cnaSampleCount: "CNA", mrnaRnaSeqV2SampleCount: "RNA-Seq", mrnaMicroarraySampleCount: "RNA (microarray)",
      miRnaSampleCount: "miRNA", rppaSampleCount: "RPPA", massSpectrometrySampleCount: "Protein Mass-Spectrometry", treatmentCount: "Treatment" };
    const want = Object.entries(NAMES).map(([id, name]) => {
      const has = all.filter((s) => (s.dataTypes?.[id] || 0) > 0);
      return { name, studies: has.length, samples: has.reduce((n, s) => n + s.dataTypes[id], 0) };
    }).filter((r) => r.studies > 0).sort((a, b) => b.studies - a.studies || b.samples - a.samples).map((r) => r.name + " " + r.studies + " " + r.samples);
    const withTreatment = all.filter((s) => (s.dataTypes?.treatmentCount || 0) > 0).length;
    await items.filter({ hasText: /^Treatment/ }).click();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    const after = { label: (await page.locator("button.datatypefilter").innerText()).replace(/\s+/g, " "),
      listed: Number((/([\d,]+) of [\d,]+/.exec(await page.locator("section[aria-label='choose studies']").innerText()) || [])[1]?.replace(/,/g, "")),
      quick: await page.getByText("Quick select:").count() };
    ok(typesName, filters === 0 && JSON.stringify(rowsShown) === JSON.stringify(want) && after.listed === withTreatment &&
      new RegExp("^Data type ?1 / " + want.length).test(after.label) && after.quick === 0,
      JSON.stringify({ filters, rowsShown, want, after, withTreatment }));
  } catch (e) { ok(typesName, false, String(e.message).split("\n")[0].slice(0, 200)); }

  // the study list is one plain list (JJ's design review, #518): no priority groups or cancer type
  // headings, and every study drawn, as cBioPortal's query page lists them all
  const plainName = "the study list is one plain list, every study drawn, with no group or cancer type headings";
  try {
    const list = await (await fetch(BASE + "/api/studies")).json();
    const all = list.studies || list;
    await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
    await page.locator(".study-row:not(.study-head)").first().waitFor({ timeout: 120000 });
    const drawn = await page.evaluate(() => ({
      rows: document.querySelectorAll("section[aria-label='choose studies'] .studylist label.study-row:not(.study-head)").length,
      headings: document.querySelectorAll(".studylist [role=group], .studylist .study-group").length,
      note: !!document.querySelector(".studylist .studylist-note"),
    }));
    ok(plainName, drawn.rows === all.length && drawn.headings === 0 && !drawn.note, JSON.stringify({ ...drawn, studies: all.length }));
  } catch (e) { ok(plainName, false, String(e.message).split("\n")[0].slice(0, 200)); }

  // the portal's look on this page alone (data-look="portal" on <html>; the legacy variables.scss,
  // global.scss and query/styles.scss): Helvetica Neue in #333 on white, headings and Query By Gene
  // #3786c2, Explore Selected Studies an outlined button (cBioLab's own style, #518 design review), the
  // side list light blue with #043852 items, its counts' boxes and the picked item's tint, the
  // chooser's grey 1px box, and Submit Query #3786c2 once Query By Gene opens the form; under a dark
  // system the same page is dark, its side list a dark blue
  const lookName = "the portal's look: Helvetica Neue, #3786c2 Query By Gene and headings, a white page, the light blue cancer type panel, and a dark version";
  try {
    await page.goto(BASE + "/?studies=" + STUDY, { waitUntil: "domcontentloaded" });
    await page.locator(".study-row:not(.study-head)").first().waitFor({ timeout: 120000 });   // a study row: the list is one plain list, with no group headings (#528)
    await page.locator("button.querybygene:not([disabled])").waitFor({ timeout: 120000 });
    await page.waitForFunction(() => /^\/lab\?tab=explore/.test(document.querySelector("a.exploreselected")?.getAttribute("href") || ""), null, { timeout: 120000 });
    // nothing hovered, so no hover tint is read
    await page.mouse.move(1, 1);
    await page.waitForTimeout(300);
    const readLook = () => {
      const pick = (e, ...props) => { if (!e) return null; const s = getComputedStyle(e); return Object.fromEntries(props.map((p) => [p, s[p]])); };
      const text = (e) => (e?.innerText || "").replace(/\s+/g, " ").trim();
      const sec = document.querySelector("section[aria-label='choose studies']");
      const h2 = [...document.querySelectorAll("h2")].find((h) => h.textContent.trim() === "Select Studies for Visualization & Analysis:");
      const query = document.querySelector("button.querybygene"), explore = document.querySelector(".exploreselected");
      const nav = document.querySelector("nav[aria-label='cancer types']");
      const off = nav?.querySelector("button[aria-pressed=false]"), on = nav?.querySelector("button[aria-pressed=true]");
      return {
        look: document.documentElement.getAttribute("data-look"),
        body: pick(document.body, "backgroundColor", "fontFamily", "color"),
        h2: pick(h2, "color", "fontSize"),
        query: query && { disabled: query.disabled, ...pick(query, "backgroundColor", "color") },
        explore: explore && { tag: explore.tagName, disabled: !!explore.disabled || explore.getAttribute("aria-disabled") === "true", ...pick(explore, "backgroundColor", "color", "borderTopWidth") },
        list: pick(nav?.querySelector("ul"), "backgroundColor"),
        off: off && { name: text(off), ...pick(off, "color") },
        count: pick(off?.querySelector(".typecount"), "backgroundColor", "width"),
        on: on && { name: text(on), ...pick(on, "backgroundColor") },
        examples: document.querySelectorAll(".example-queries").length,
        chooser: pick(sec, "borderTopColor", "borderTopWidth", "borderTopLeftRadius"),
      };
    };
    const seen = await page.evaluate(readLook);
    // Query By Gene: the form opens in its dialog, its Submit Query the portal's primary button
    await page.locator("button.querybygene").click();
    await page.waitForFunction(() => [...document.querySelectorAll("[role=dialog] button")].some((b) => b.textContent === "Submit Query"), null, { timeout: 60000 });
    seen.submit = await page.evaluate(() => getComputedStyle([...document.querySelectorAll("[role=dialog] button")].find((b) => b.textContent === "Submit Query")).backgroundColor);
    await page.keyboard.press("Escape");
    // the dark version: a dark page, the side list dark blue, the look still on
    const dark = await browser.newContext({ viewport: { width: 1400, height: 1000 }, colorScheme: "dark" });
    const dp = await dark.newPage();
    await dp.goto(BASE + "/?studies=" + STUDY, { waitUntil: "domcontentloaded" });
    await dp.locator(".study-row:not(.study-head)").first().waitFor({ timeout: 120000 });
    seen.dark = await dp.evaluate(() => ({
      look: document.documentElement.getAttribute("data-look"),
      body: getComputedStyle(document.body).backgroundColor,
      list: getComputedStyle(document.querySelector("nav[aria-label='cancer types'] ul")).backgroundColor,
    }));
    await dark.close();
    const BLUE = "rgb(55, 134, 194)", WHITE = "rgb(255, 255, 255)", LIGHT = "rgb(241, 246, 254)";
    const px = (v, want) => Math.abs(parseFloat(v) - want) <= 0.5;
    const brand = (b) => !!b && !b.disabled && b.backgroundColor === BLUE && b.color === WHITE;
    ok(lookName, seen.look === "portal" && seen.body?.backgroundColor === WHITE && /^"?Helvetica Neue\b/.test(seen.body?.fontFamily || "") && seen.body?.color === "rgb(51, 51, 51)" &&
      seen.h2?.color === BLUE && px(seen.h2?.fontSize, 18) && brand(seen.query) &&
      !!seen.explore && !seen.explore.disabled && seen.explore.backgroundColor !== BLUE && px(seen.explore.borderTopWidth, 1) &&
      seen.list?.backgroundColor === LIGHT && seen.off?.color === "rgb(4, 56, 82)" &&
      seen.count?.backgroundColor === "rgb(222, 233, 241)" && px(seen.count?.width, 25) &&
      /^All\b/.test(seen.on?.name || "") && seen.on?.backgroundColor === "rgba(143, 189, 212, 0.42)" &&
      seen.examples === 0 &&
      seen.chooser?.borderTopColor === "rgb(221, 221, 221)" && px(seen.chooser?.borderTopWidth, 1) && px(seen.chooser?.borderTopLeftRadius, 2) &&
      seen.submit === BLUE &&
      seen.dark.look === "portal" && seen.dark.body === "rgb(14, 20, 24)" && seen.dark.list === "rgb(21, 35, 47)",
      JSON.stringify(seen));
  } catch (e) { ok(lookName, false, String(e.message).split("\n")[0].slice(0, 200)); }

  // the count opens the selected studies alone (StudySelectorStats, CancerStudySelector's "Selected
  // Studies" window): a study unticked there stays listed, and its Deselect all clears and closes
  const onlyName = "clicking 'N studies selected' lists the selected studies alone; Deselect all there clears them";
  try {
    // the two studies, or the one where only it is listed (the fixture's own server)
    const ids = new Set(((await (await fetch(BASE + "/api/studies")).json()).studies || []).map((s) => s.id));
    const pair = [STUDY, SECOND].filter((id) => ids.has(id));
    await page.goto(BASE + "/?studies=" + pair.join(","), { waitUntil: "domcontentloaded" });
    await page.locator(".study-row:not(.study-head)").first().waitFor({ timeout: 120000 });
    await page.locator("button.showselected").click();
    const win = page.locator("[data-selected-studies]");
    await win.waitFor({ timeout: 10000 });
    const title = await win.getByRole("heading").innerText();
    const rows = () => win.locator("label.study-row:not(.study-head)").count();
    const before = await rows();
    await win.locator("label.study-row:not(.study-head) [role=checkbox]").first().click();
    const kept = await rows(), count = (await page.locator("section[aria-label='choose studies'] .sticky > span:first-child").innerText()).replace(/\s+/g, " ");
    await win.getByRole("button", { name: "Deselect all" }).click();
    await win.waitFor({ state: "detached", timeout: 10000 });
    const after = { address: new URL(page.url()).searchParams.get("studies"), count: (await page.locator("section[aria-label='choose studies'] .sticky > span:first-child").innerText()).replace(/\s+/g, " ") };
    ok(onlyName, title === "Selected Studies" && before === pair.length && kept === pair.length &&
      (pair.length === 2 ? /^1 study selected/ : /studies available/).test(count) && !after.address && /studies available/.test(after.count),
      JSON.stringify({ pair, title, before, kept, count, after }));
  } catch (e) { ok(onlyName, false, String(e.message).split("\n")[0].slice(0, 200)); }

  // a row's icons are the portal's (StudyList renderStudyLinks): ⓘ the description, read when
  // hovered; the book to PubMed (or none, said so); the pie to the study's summary, here the lab's Explore of it
  const iconsName = "a study row's icons are the portal's: its description on hover, PubMed, its summary in Explore";
  try {
    const about = (await (await fetch(BASE + "/api/studies?about=" + STUDY)).json()).about;
    const st = ((await (await fetch(BASE + "/api/studies")).json()).studies || []).find((s) => s.id === STUDY);
    await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
    await page.locator(".study-row:not(.study-head)").first().waitFor({ timeout: 120000 });
    const cbiolab = await page.getByRole("button", { name: "query genes in " + STUDY, exact: true }).count();
    const info = page.getByRole("button", { name: "study info for " + st.name, exact: true }).first();
    await info.hover();
    await page.waitForFunction((n) => !/^reading /.test([...document.querySelectorAll("button[aria-label]")].find((b) => b.getAttribute("aria-label") === "study info for " + n)?.getAttribute("data-tip") || "reading "), st.name, { timeout: 60000 });
    const tip = await info.getAttribute("data-tip");
    const plain = about.description.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
    const pub = page.getByRole(about.pmid ? "link" : "button", { name: "Open " + st.name + " in PubMed", exact: true }).first();
    const pubmed = about.pmid ? await pub.getAttribute("href") : await pub.isDisabled();
    const summary = await page.getByRole("link", { name: "study summary of " + st.name, exact: true }).first().getAttribute("href");
    ok(iconsName, cbiolab === 0 && !!tip && tip.slice(0, 40) === plain.slice(0, 40) &&
      (about.pmid ? pubmed === "https://www.ncbi.nlm.nih.gov/pubmed/" + about.pmid : pubmed === true) && summary === "/lab?tab=explore&study=" + STUDY,
      JSON.stringify({ cbiolab, tip: (tip || "").slice(0, 60), plain: plain.slice(0, 60), pmid: about.pmid, pubmed, summary }));
  } catch (e) { ok(iconsName, false, String(e.message).split("\n")[0].slice(0, 200)); }

  // a study with no PubMed id (the study list's answer stripped of its id, so the warehouse's own need
  // not lack one): its greyed book says so on hover and a click on it leaves the row alone. It was a
  // disabled <button>, which takes no pointer events: the row's own tip showed, and the click went
  // through to the row's <label> and ticked the study.
  const noPubName = "a study without a PubMed id: its greyed book says so on hover, and a click on it does not tick the row";
  {
    const np = await ctx.newPage();
    try {
      await np.route(/\/api\/studies(\?.*)?$/, async (route) => {
        const r = await route.fetch(), j = await r.json();
        for (const s of j.studies || []) if (s.id === STUDY) s.pmid = null;
        await route.fulfill({ response: r, json: j });
      });
      await np.goto(BASE + "/", { waitUntil: "domcontentloaded" });
      await np.locator(".study-row:not(.study-head)").first().waitFor({ timeout: 120000 });
      const theRow = np.locator(".study-row:not(.study-head)").filter({ has: np.locator("button[aria-label$=' in PubMed']") }).first();
      const book = theRow.locator("button[aria-label$=' in PubMed']");
      const box = await book.boundingBox();
      // the pointer as a reader's: at the icon's place, whatever is on top there
      await np.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      const shown = await np.waitForFunction(() => [...document.body.children].map((e) => e.textContent || "").find((t) => / has no PubMed id$/.test(t)) || null, null, { timeout: 5000 })
        .then((h) => h.jsonValue(), () => null);
      const before = await theRow.getByRole("checkbox").getAttribute("aria-checked");
      await np.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await np.waitForTimeout(300);
      const after = await theRow.getByRole("checkbox").getAttribute("aria-checked");
      ok(noPubName, !!shown && before === "false" && after === "false" && (await book.isDisabled()), JSON.stringify({ shown, before, after }));
    } catch (e) { ok(noPubName, false, String(e.message).split("\n")[0].slice(0, 200)); }
    await np.close();
  }

  // the search in the portal's syntax (QueryParser, StudyListLogic; lib/study-search.ts): the example
  // queries beside the box, one picked replacing the search; a word matches a study's name, id or
  // description or its cancer type; a quoted -"phrase" leaves out every study it matches, by its type too
  const searchName = "the study search: the portal's example queries, a word over name, id, description and cancer type, -\"phrase\" leaving out";
  try {
    const all = ((await (await fetch(BASE + "/api/studies")).json()).studies || []);
    const st = all.find((s) => s.id === STUDY), type = st.cancerType.toLowerCase();
    const holds = (s, w) => [s.name, s.id, s.description, s.cancerType, s.cancerType ? "All" : ""].some((v) => (v || "").toLowerCase().includes(w));
    const listed = async () => { await page.waitForTimeout(300); return Number((/([\d,]+) of [\d,]+/.exec(await page.locator("section[aria-label='choose studies']").innerText()) || [])[1]?.replace(/,/g, "")); };
    const NINE = ["tcga pancancer atlas", "tcga -legacy -pancancer", "tcga or icgc", "msk-impact", "-\"cell line\"", "breast", "esophageal OR stomach", "prostate msk", "serous"];
    await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
    await page.locator(".study-row:not(.study-head)").first().waitFor({ timeout: 120000 });
    const placeholder = await page.getByLabel("search studies").getAttribute("placeholder");
    await page.locator("button.examplequeries").click();
    const offered = (await page.locator("[role=menuitem]").allInnerTexts()).map((t) => t.trim());
    await page.getByRole("menuitem", { name: "breast", exact: true }).click();
    const box = await page.getByLabel("search studies").inputValue();
    const breast = await listed(), wantBreast = all.filter((s) => holds(s, "breast")).length;
    await page.getByLabel("search studies").fill("-\"" + st.cancerType + "\"");
    const without = await listed(), wantWithout = all.filter((s) => !holds(s, type)).length;
    await page.getByLabel("search studies").fill("");
    ok(searchName, placeholder === "Search..." && (process.env.EXAMPLE_STUDY_QUERIES || JSON.stringify(offered) === JSON.stringify(NINE)) && box === "breast" &&
      breast === wantBreast && without === wantWithout && without < all.length,
      JSON.stringify({ placeholder, offered, box, breast, wantBreast, without, wantWithout, studies: all.length }));
  } catch (e) { ok(searchName, false, String(e.message).split("\n")[0].slice(0, 200)); }

  // the Study View's hand-over (the legacy StudyViewUtils submitToPage, QueryStore.initialize and
  // setParamsFromLocalStorage): localStorage.legacyStudySubmission read once and removed, its studies
  // added to the address's, its samples the query form's user-defined case list by sample; an
  // unreadable one said in an alert and removed all the same; with none, nothing said or chosen
  const handoverName = "the Study View's hand-over: its studies selected and its samples as a user-defined case list (theirs alone: not for another selection), read once; an unreadable one said";
  let at = "set-up";   // the step reached, named in a failure
  try {
    const UNREAD = "The query handed over by the Study View could not be read";
    /** set the key (or remove it, for null) on the app's origin, then load `path` afresh and wait for the study list */
    const handOver = async (raw, path) => {
      // set it from a page of the app's origin that does not read it (the logo): set from the homepage, that
      // page's own first render could read and remove it before the reload, when it hydrates after this write
      await page.goto(BASE + "/cbioportal_logo.png", { waitUntil: "domcontentloaded" });
      await page.evaluate((v) => (v === null ? localStorage.removeItem("legacyStudySubmission") : localStorage.setItem("legacyStudySubmission", v)), raw);
      await page.goto(BASE + path, { waitUntil: "domcontentloaded" });
      await page.locator(".study-row:not(.study-head)").first().waitFor({ timeout: 120000 });
    };
    const stored = () => page.evaluate(() => localStorage.getItem("legacyStudySubmission"));
    const unreadable = () => page.evaluate((w) => [...document.querySelectorAll("[role=alert]")].map((a) => a.textContent.trim()).filter((t) => t.startsWith(w)), UNREAD);
    /** Query By Gene, then the case set control's words once it shows a count or the user-defined list */
    const caseSet = async () => {
      // if it never becomes clickable, say what the page shows instead: the button's own reason, the address
      await page.locator("button.querybygene:not([disabled])").waitFor({ timeout: 120000 }).catch(async (e) => {
        const why = await page.locator("button.querybygene").evaluateAll((bs) => bs.map((b) => (b.disabled ? "disabled: " : "enabled: ") + b.dataset.tip));
        throw new Error("Query By Gene not clickable (" + (JSON.stringify(why) || "none shown") + ") at " + page.url() + "; " + String(e.message).split("\n")[0]);
      });
      for (let i = 0; i < 10 && !(await dlg.count()); i++) { await page.locator("button.querybygene").click(); await page.waitForTimeout(1000); }
      await dlg.locator("[data-test=caseSetSelector]").filter({ hasText: /\(\d+\)|User-defined Case List/ }).waitFor({ timeout: 60000 });
      return (await dlg.locator("[data-test=caseSetSelector]").innerText()).replace(/\s+/g, " ").trim();
    };
    at = "H1";
    // H1: a filtered Study View's hand-over, its samples by "study:sample" joined with +
    const ids = [STUDY + ":TCGA-A1-A0SB-01", STUDY + ":TCGA-A1-A0SD-01"];
    await handOver(JSON.stringify({ cancer_study_list: STUDY, case_set_id: "-1", case_ids: ids.join("+") }), "/");
    // read after the first render: give the page its moment to remove the key and write the address, then look
    await page.waitForFunction((s) => localStorage.getItem("legacyStudySubmission") === null && new URLSearchParams(location.search).get("studies") === s, STUDY, { timeout: 30000 }).catch(() => {});
    const one = {
      key: await stored(),
      address: new URL(page.url()).searchParams.get("studies"),
      count: (await page.locator("section[aria-label='choose studies'] .sticky").first().innerText()).replace(/\s+/g, " ").trim(),
      ticked: [...new Set(await page.locator("label.study-row.sel:not(.study-group)").evaluateAll((ls) => ls.map((l) => l.getAttribute("data-tip"))))],
      alerts: await unreadable(),
    };
    one.caseSet = await caseSet();
    one.byPatient = await dlg.getByRole("radio", { name: "By patient ID" }).isChecked({ timeout: 5000 }).catch(() => null);
    one.box = await dlg.getByLabel("Enter case IDs").inputValue({ timeout: 5000 }).catch(() => null);
    // H4: the case list is the hand-over's studies' alone: add another study, and the form
    // starts from that selection's own case set, not from samples of the studies handed over
    const listed = new Set(((await (await fetch(BASE + "/api/studies")).json()).studies || []).map((s) => s.id));
    const other = [SECOND, ...listed].find((id) => id !== STUDY && listed.has(id));
    const four = { other: other || "none: the list holds no second study" };
    if (other) {
      at = "H4";
      // the gene query dialog closed, the other study ticked in the list beside the handed-over one
      await page.keyboard.press("Escape");
      await dlg.waitFor({ state: "detached" });
      await page.getByLabel("search studies").fill(other);
      // a row shows its study's name; its id is in the row's tip, "<name> (<id>)"
      await page.locator(`label.study-row:not(.study-group):not(.study-head)[data-tip$="(${other})"]`).first().locator("[role=checkbox]").click();
      await page.getByLabel("search studies").fill("");
      four.caseSet = await caseSet();
    }
    // H2: a hand-over that is not JSON
    at = "H2";
    await handOver("{", "/");
    await page.waitForFunction((w) => [...document.querySelectorAll("[role=alert]")].some((a) => a.textContent.trim().startsWith(w)), UNREAD, { timeout: 30000 }).catch(() => {});
    const two = { alerts: await unreadable(), key: await stored() };
    // H3: none handed over, the study from the address alone
    at = "H3";
    await handOver(null, "/?studies=" + STUDY);
    await page.locator("button.querybygene:not([disabled])").waitFor({ timeout: 120000 });
    const three = { alerts: await unreadable(), key: await stored() };
    three.caseSet = await caseSet();
    ok(handoverName, one.key === null && one.address === STUDY && /^1 study selected\b/.test(one.count) && one.ticked.length === 1 &&
      (one.ticked[0] || "").endsWith("(" + STUDY + ")") && one.alerts.length === 0 && /User-defined Case List/.test(one.caseSet) &&
      one.byPatient === false && one.box === ids.join("\n") && !!four.caseSet && !/User-defined Case List/.test(four.caseSet) &&
      two.alerts.length > 0 && two.key === null &&
      three.alerts.length === 0 && three.key === null && !/User-defined Case List/.test(three.caseSet),
      JSON.stringify({ one, two, three, four }));
  } catch (e) { ok(handoverName, false, at + ": " + String(e.message).split("\n")[0].slice(0, 400)); }

  ok("no JS errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  await browser.close();
  console.log(results.join("\n"));
  process.exit(results.some((x) => x.startsWith("FAIL")) ? 1 : 0);
}
main().catch((e) => { console.error("FATAL", e); process.exit(2); });
