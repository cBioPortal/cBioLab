// The homepage's query on today's cBioPortal (issue #518), against a server whose QUERY_PAGES is
// cBioPortal's: "Explore Selected Studies" opens its Study View, "Submit Query" its Results page —
// past cBioLab's 12-gene limit, with the query page's profiles, case set and a user-defined case list
// (by sample and by patient ID) as the portal's own query page sends them, posted to /results when
// the link would be too long — and studies the portal does not hold, or too many samples for its
// Study View, are refused with the reason. No request reaches the portal: the browser's requests to
// it are answered here and recorded. scripts/gate.sh runs it against the same build restarted with
// QUERY_PAGES=cbioportal and STUDYVIEW_MAX_SAMPLES=1000; on its own:
//   QUERY_PAGES=cbioportal STUDYVIEW_MAX_SAMPLES=1000 npx next start -p 3110
//   E2E_PORT=3110 node scripts/e2e-query-pages.cjs
// The studies: E2E_PORTAL_STUDY (default brca_tcga) and coadread_tcga_pub, which the portal holds
// (the primary database's), and the first study /api/studies says it does not (the gate's second
// database holds the fixture study, test/fixtures/peer-study).
const { launch } = require("../e2e-browser.cjs");

const BASE = "http://127.0.0.1:" + (process.env.E2E_PORT || 3100);
const PORTAL = "https://www.cbioportal.org";
const STUDY = process.env.E2E_PORTAL_STUDY || "brca_tcga", SECOND = "coadread_tcga_pub";
const GENES = ["TP53", "KRAS", "PIK3CA", "PTEN", "BRAF", "EGFR", "ERBB2", "CDKN2A", "MYC", "APC", "NRAS", "ATM", "BRCA1"];   // 13, past cBioLab's 12

async function main() {
  const results = [];
  const ok = (name, cond, extra) => results.push((cond ? "PASS " : "FAIL ") + "query pages: " + name + (extra ? "  [" + extra + "]" : ""));
  const listed = await (await fetch(BASE + "/api/studies")).json();
  const notHeld = (listed.studies || []).find((s) => s.portal && "why" in s.portal);

  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1100 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // the portal, answered here: what reached it, and how
  const seen = [];
  await page.route((u) => u.origin === PORTAL, (route) => {
    const r = route.request();
    seen.push({ url: r.url(), method: r.method(), form: r.method() === "POST" ? new URLSearchParams(r.postData() || "") : null });
    return route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>portal</title><p>the portal</p>" });
  });
  const dlg = page.locator(".gene-query-form");
  const submitReady = () => page.waitForFunction(() => { const b = [...document.querySelectorAll(".gene-query-form button")].find((x) => x.textContent === "Submit Query"); return b && !b.disabled; }, null, { timeout: 60000 });
  /** the homepage with these studies selected, the query form open under them (Query By Gene folds the list) */
  const open = async (studies) => {
    await page.goto(BASE + "/?studies=" + studies.join(","), { waitUntil: "domcontentloaded" });
    await page.locator("button.querybygene:not([disabled])").waitFor({ timeout: 120000 });
    for (let i = 0; i < 10 && !(await dlg.count()); i++) { await page.locator("button.querybygene").click(); await page.waitForTimeout(1000); }
    await dlg.locator("[data-test=caseSetSelector]").filter({ hasText: /\(\d+\)/ }).waitFor({ timeout: 60000 });
  };
  const userDefined = async (ids, byPatient = false) => {
    await dlg.locator("[data-test=caseSetSelector]").click();
    await page.getByLabel("filter case sets").fill("user");
    await page.getByRole("option", { name: "User-defined Case List" }).click();
    if (byPatient) await dlg.getByRole("radio", { name: "By patient ID" }).check();
    await dlg.getByLabel("Enter case IDs").fill(ids.join("\n"));
  };
  const submitted = async (genes) => {
    const before = seen.length;
    await dlg.locator("textarea[aria-label='OQL query']").fill(genes.join("\n"));
    await submitReady();
    await dlg.getByRole("button", { name: "Submit Query" }).click();
    for (let i = 0; i < 120 && seen.length === before; i++) await page.waitForTimeout(500);
    return seen[before];
  };

  // Explore Selected Studies: the portal's Study View, its link and words
  const exploreName = "Explore Selected Studies opens cBioPortal's Study View of the selection";
  try {
    await page.goto(BASE + "/?studies=" + STUDY, { waitUntil: "domcontentloaded" });
    const explore = page.locator("a", { hasText: "Explore Selected Studies" });
    await explore.waitFor({ timeout: 120000 });
    await page.waitForFunction(() => /cbioportal\.org/.test(document.querySelector("a.exploreselected")?.getAttribute("href") || ""), null, { timeout: 120000 });
    const href = await explore.getAttribute("href"), tip = await explore.getAttribute("data-tip");
    ok(exploreName, href === PORTAL + "/study?id=" + STUDY && /Open summary of selected studies on cBioPortal \(www\.cbioportal\.org\)/.test(tip || ""), JSON.stringify({ href, tip }));
  } catch (e) { ok(exploreName, false, String(e.message).split("\n")[0].slice(0, 200)); }

  // the page in the portal's words (QueryContainer, CancerStudySelector, StudySelectorStats): its
  // heading and Help link, its count of samples (the study list's, unseparated), the buttons and
  // their tips, the row's sample column, and the gene step's box and OQL hint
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
      return { h2, help, bar, tips, col: sec?.querySelector(".study-head .pts")?.textContent };
    });
    await page.getByRole("button", { name: "Deselect all" }).first().click();
    const empty = await page.evaluate(() => ({ bar: document.querySelector("section[aria-label='choose studies'] .sticky")?.innerText.replace(/\s+/g, " ").trim(),
      tip: document.querySelector(".querybygene")?.getAttribute("data-tip") }));
    await open([STUDY]);
    const gene = await dlg.evaluate((d) => ({ ph: d.querySelector("textarea[aria-label='OQL query']")?.getAttribute("placeholder"),
      hint: [...d.querySelectorAll("a")].find((a) => /^Hint: Learn Onco Query Language/.test(a.textContent))?.href }));
    await page.keyboard.press("Escape");
    ok(wordsName, head.h2 === "Select Studies for Visualization & Analysis:" && head.help === "https://docs.cbioportal.org/user-guide/by-page/#homepage" &&
      head.bar === "1 study selected (" + st.samples + " samples) Query By Gene OR Explore Selected Studies" && head.tips[0] === "Continue to query configuration" &&
      head.col === "Samples" && new RegExp("^\\d+ studies available \\(\\d{" + String(st.samples).length + ",} samples\\)").test(empty.bar) &&
      empty.tip === "Please select at least one study above" && gene.ph === "Enter HUGO Gene Symbols, Gene Aliases, or OQL" &&
      gene.hint === "https://docs.cbioportal.org/user-guide/by-page/#oql", JSON.stringify({ head, empty, gene, samples: st?.samples }));
  } catch (e) { ok(wordsName, false, String(e.message).split("\n")[0].slice(0, 200)); }

  // the gene box's line, as the portal's GeneSymbolValidatorMessage: invalid symbols with a bubble
  // each (an alias replaced, a symbol not found removed, by a click), invalid OQL with the way to it,
  // Submit refused in the portal's words; GAIN, which the portal reads, is not refused on the way there
  const validatorName = "the gene box says what is wrong in cBioPortal's words, and its bubbles fix it";
  try {
    await open([STUDY]);
    const box = dlg.locator("textarea[aria-label='OQL query']");
    const line = dlg.locator("[data-test=geneValidator]");
    const say = async (want) => { await page.waitForFunction((w) => (document.querySelector(".gene-query-form [data-test=geneValidator]")?.textContent || "").includes(w), want, { timeout: 60000 }); };
    const submitTip = () => dlg.evaluate((d) => [...d.querySelectorAll("button")].find((b) => b.textContent === "Submit Query")?.getAttribute("data-tip"));
    const seen = {};
    await box.fill(""); seen.empty = await submitTip();
    await box.fill("TP53 P53 NOTAGENE"); await say("Invalid gene symbols.");
    seen.invalid = [await line.innerText(), await submitTip()];
    await line.locator("button", { hasText: "P53: TP53" }).click(); await page.waitForFunction(() => document.querySelector(".gene-query-form textarea[aria-label='OQL query']").value === "TP53 TP53 NOTAGENE", null, { timeout: 10000 });
    await line.locator("button", { hasText: "NOTAGENE" }).click(); await say("All gene symbols are valid.");
    seen.fixed = await box.inputValue();
    await box.fill("KRAS\nTP53: FOO("); await say("Cannot validate gene symbols because of invalid OQL.");
    await page.waitForFunction(() => !/^waiting/.test([...document.querySelectorAll(".gene-query-form button")].find((b) => b.textContent === "Submit Query")?.getAttribute("data-tip") || "waiting"), null, { timeout: 60000 });
    seen.oql = await submitTip();
    await dlg.getByRole("button", { name: "Click to highlight error" }).click();
    seen.selected = await box.evaluate((t) => t.value.slice(t.selectionStart, t.selectionEnd));
    await box.fill("KRAS: GAIN"); await say("All gene symbols are valid.");
    await submitReady();
    await page.keyboard.press("Escape");
    ok(validatorName, seen.empty === "Please enter one or more gene symbols." && /^Invalid gene symbols\.\s*P53: TP53\s*NOTAGENE$/.test(seen.invalid[0].trim()) &&
      seen.invalid[1] === "Please edit the gene symbols." && seen.fixed === "TP53 TP53" && seen.oql === "Cannot validate gene symbols because of invalid OQL." &&
      seen.selected === "TP53: FOO(", JSON.stringify(seen));
  } catch (e) { ok(validatorName, false, String(e.message).split("\n")[0].slice(0, 200)); }

  // the example gene lists over the box (GeneSetSelector): "User-defined List" and the portal's 34;
  // a list fills the box (past this engine's 30 entries: the portal has no such limit), and an edit
  // turns the choice back to "User-defined List"
  const listsName = "the example gene lists fill the box, past 30 genes, and an edit makes it User-defined";
  try {
    await open([STUDY]);
    const pick = dlg.getByRole("combobox", { name: "example gene lists" });
    const start = await pick.innerText();
    await pick.click();
    const options = await page.getByRole("option").allInnerTexts();
    await page.getByRole("option", { name: "General: Notch signaling (55 genes)" }).click();
    const box = dlg.locator("textarea[aria-label='OQL query']");
    await page.waitForFunction(() => /^ADAM10 ADAM17 /.test(document.querySelector(".gene-query-form textarea[aria-label='OQL query']")?.value || ""), null, { timeout: 10000 });
    const genes = (await box.inputValue()).split(" ").length, chosen = await pick.innerText();
    const capped = /at most 30 entries/.test(await dlg.innerText());
    await box.press("End"); await box.type(" KRAS");
    await page.waitForFunction(() => /^User-defined List/.test(document.querySelector(".gene-query-form [aria-label='example gene lists']")?.textContent || ""), null, { timeout: 10000 });
    await page.keyboard.press("Escape");
    ok(listsName, start.trim() === "User-defined List" && options.length === 35 && options[0] === "User-defined List" &&
      options[1] === "Prostate Cancer: AR Signaling (10 genes)" && options[34] === "General: TGF-β Pathway (43 genes)" &&
      genes === 55 && chosen.trim() === "General: Notch signaling (55 genes)" && !capped, JSON.stringify({ start, n: options.length, genes, chosen, capped }));
  } catch (e) { ok(listsName, false, String(e.message).split("\n")[0].slice(0, 200)); }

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

  // the portal's frame (lib/portal-frame.ts): its header and links, none of cBioLab's own tools, the
  // page held light under a dark system scheme, Example Queries on the portal, and the GENIE notice
  const frameName = "the portal's frame: its header and links, no Saved work, Clear cache or dark mode, Example Queries, the GENIE notice";
  try {
    const dark = await browser.newContext({ viewport: { width: 1400, height: 1000 }, colorScheme: "dark" });
    const fp = await dark.newPage();
    await fp.goto(BASE + "/?studies=" + STUDY, { waitUntil: "domcontentloaded" });
    await fp.locator(".study-row:not(.study-head)").first().waitFor({ timeout: 120000 });
    const got = await fp.evaluate(() => ({
      nav: [...document.querySelectorAll("header nav[aria-label=cBioPortal] a")].map((a) => [a.textContent, a.getAttribute("href")]),
      logo: document.querySelector("header img")?.getAttribute("alt"),
      own: document.querySelectorAll(".savedbtn, header .toplink[href='/rationale']").length + [...document.querySelectorAll("header button")].filter((b) => /Clear cache|dark|light/i.test(b.textContent + (b.getAttribute("aria-label") || ""))).length,
      theme: document.documentElement.getAttribute("data-theme"),
      examples: [...document.querySelectorAll(".example-queries li a")].map((a) => a.getAttribute("href")),
      genie: document.querySelector(".genie-notice")?.textContent || "",
    }));
    const logo = await (await fetch(BASE + "/cbioportal_logo.png")).arrayBuffer();
    await dark.close();
    const labels = got.nav.map((n) => n[0]);
    ok(frameName, got.logo === "cBioPortal for Cancer Genomics" && logo.byteLength > 1000 && got.own === 0 && got.theme === "light" &&
      JSON.stringify(labels) === JSON.stringify(["Data Sets", "Web API", "Tutorials/Webinars", "FAQ", "News", "Visualize Your Data", "About", "Roadmap", "cBioPortal Installations", "Chat", "Donate"]) &&
      got.nav[0][1] === PORTAL + "/datasets" && got.examples.length === 10 && got.examples.every((h) => h.startsWith(PORTAL + "/")) &&
      /^Looking for AACR Project GENIE, the largest public clinicogenomic cancer dataset\? It's available here\./.test(got.genie),
      JSON.stringify({ ...got, examples: got.examples.length, logo: logo.byteLength }));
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

  // the study list as the portal's tree (CancerStudyTreeData, StudyListLogic, StudyList;
  // lib/cancer-type-tree.ts): its priority groups first, in its order, then the top-level OncoTree
  // types sorted by name, each study under its own top-level type once, nested to the portal's depth
  // of three; a heading's Select All selects every study under it and then says Deselect All
  const groupsName = "the study list as the portal's tree: priority groups, then the top-level types, every study under its type, nested to depth 3, each heading with its Select All";
  try {
    const list = await (await fetch(BASE + "/api/studies")).json();
    const all = list.studies || list;
    // the server's PRIORITY_STUDIES when the run says it, else cbioportal.org's groups
    const priority = (process.env.PRIORITY_STUDIES || "PanCancer Studies#;Pediatric Cancer Studies#;Immunogenomic Studies#;Cell lines#;PreCancerous/Healthy Studies#")
      .split(";").map((g) => g.split("#")[0].split("|")[0].trim());
    const pathOf = (s) => (s.typePath && s.typePath.length ? s.typePath : [s.cancerType || "Other"]);
    const tops = [...new Set(all.map((s) => pathOf(s)[0]))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
    await page.locator(".study-group").first().waitFor({ timeout: 120000 });
    const drawn = await page.evaluate(() => [...document.querySelectorAll(".studylist > [role=group]")].map((g) => ({
      name: g.getAttribute("aria-label"),
      ids: [...g.querySelectorAll("label.study-row:not(.study-group)")].map((r) => (/\(([^()]+)\)$/.exec(r.getAttribute("data-tip") || "") || [])[1]),
      depths: [...g.querySelectorAll("[role=group]")].map((x) => Number(x.getAttribute("data-depth"))),
    })));
    const lead = drawn.slice(0, drawn.length - tops.length).map((g) => g.name);
    const tail = drawn.slice(drawn.length - tops.length);
    const leadInOrder = lead.every((n, i) => priority.indexOf(n) >= 0 && (i === 0 || priority.indexOf(n) > priority.indexOf(lead[i - 1])));
    const byId = new Map(all.map((s) => [s.id, s]));
    const underOwn = tail.every((g) => g.ids.every((id) => pathOf(byId.get(id))[0] === g.name));
    const typeRows = tail.flatMap((g) => g.ids);
    const deepest = Math.max(0, ...tail.flatMap((g) => g.depths));
    const st = all.find((s) => s.id === STUDY), top = pathOf(st)[0];
    const ofTop = all.filter((s) => pathOf(s)[0] === top).length;
    const own = pathOf(st)[Math.min(pathOf(st).length, 3) - 1];
    // the study's own type (or its third-level one) is a heading inside its top-level type's, holding the study
    const ownHeading = await page.evaluate(([top, own, id]) => {
      const t = [...document.querySelectorAll(".studylist > [role=group]")].find((g) => g.getAttribute("aria-label") === top);
      const o = top === own ? t : [...(t?.querySelectorAll("[role=group]") || [])].find((g) => g.getAttribute("aria-label") === own);
      return !!o && [...o.querySelectorAll("label.study-row")].some((r) => (r.getAttribute("data-tip") || "").endsWith("(" + id + ")"));
    }, [top, own, STUDY]);
    await page.getByRole("checkbox", { name: "Select All " + top, exact: true }).click();
    const picked = (await page.locator("section[aria-label='choose studies'] h2 + span").innerText()).replace(/\s+/g, " ");
    const word = await page.locator(".studylist > [role=group][aria-label='" + top + "'] > label .selectall").innerText();
    await page.getByRole("checkbox", { name: "Deselect All " + top, exact: true }).click();
    const cleared = (await page.locator("section[aria-label='choose studies'] h2 + span").innerText()).replace(/\s+/g, " ");
    ok(groupsName, JSON.stringify(tail.map((g) => g.name)) === JSON.stringify(tops) && leadInOrder && underOwn && typeRows.length === all.length &&
      new Set(typeRows).size === all.length && deepest <= 3 && ownHeading &&
      picked.startsWith(ofTop + " stud" + (ofTop === 1 ? "y" : "ies") + " selected") && word === "Deselect All" && /studies available/.test(cleared),
      JSON.stringify({ lead, tail: tail.map((g) => g.name).slice(0, 5), tops: tops.slice(0, 5), underOwn, typeRows: typeRows.length, studies: all.length, deepest, ownHeading, ofTop, picked, word, cleared }));
  } catch (e) { ok(groupsName, false, String(e.message).split("\n")[0].slice(0, 200)); }

  // the side list as the portal's (CancerTypeList, QueryStore.selectCancerType): the priority groups
  // then the top-level types with their counts; a click shows that one alone, a Ctrl-click adds
  // another, a click on the only one picked shows them all again; a type holding a selected study is marked
  const navName = "the side list: the tree's top with counts; a click picks one, Ctrl-click adds, a second click clears; a type holding a selected study is marked";
  try {
    const all = ((await (await fetch(BASE + "/api/studies")).json()).studies || []);
    const pathOf = (s) => (s.typePath && s.typePath.length ? s.typePath : [s.cancerType || "Other"]);
    const st = all.find((s) => s.id === STUDY), top = pathOf(st)[0];
    const ofTop = all.filter((s) => pathOf(s)[0] === top).length;
    await page.goto(BASE + "/?studies=" + STUDY, { waitUntil: "domcontentloaded" });
    await page.locator(".study-group").first().waitFor({ timeout: 120000 });
    const nav = page.locator("nav[aria-label='cancer types'] button");
    const items = (await nav.allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
    const topItem = nav.filter({ hasText: new RegExp("^" + top.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*\\d") }).first();
    const marked = await topItem.locator(".typeholds").count();
    const countShown = Number((await topItem.innerText()).replace(/\s+/g, " ").match(/(\d+)$/)?.[1]);
    const initial = await page.locator(".studylist > [role=group]").count();
    await topItem.click();
    const one = await page.evaluate(() => [...document.querySelectorAll(".studylist > [role=group]")].map((g) => g.getAttribute("aria-label")));
    const other = await nav.nth(items.length > 2 ? (items[1].startsWith(top) ? 2 : 1) : 0);
    const otherName = (await other.innerText()).replace(/\s+\d+$/, "").trim();
    await other.click({ modifiers: ["Control"] });
    const two = await page.evaluate(() => [...document.querySelectorAll(".studylist > [role=group]")].map((g) => g.getAttribute("aria-label")));
    await other.click({ modifiers: ["Control"] });
    await topItem.click();
    const back = await page.locator(".studylist > [role=group]").count();
    ok(navName, items[0].startsWith("All") && marked === 1 && countShown === ofTop && JSON.stringify(one) === JSON.stringify([top]) &&
      (items.length > 2 ? two.length === 2 && two.includes(otherName) : true) && back === initial && initial > 1,
      JSON.stringify({ items: items.slice(0, 6), top, marked, countShown, ofTop, one, two, otherName, back, initial }));
  } catch (e) { ok(navName, false, String(e.message).split("\n")[0].slice(0, 200)); }

  // the portal's look on this page alone (data-look="portal" on <html>; the legacy variables.scss,
  // global.scss and query/styles.scss): Helvetica Neue in #333 on white, headings and buttons
  // #3786c2, the side list light blue with #043852 items, its counts' boxes, the picked item's tint
  // and the mark on a type holding a selected study, Example Queries light blue, the chooser's grey
  // 1px box, and Submit Query #3786c2 once Query By Gene opens the form
  const lookName = "the portal's look: Helvetica Neue, #3786c2 buttons and headings, a white page, the light blue cancer type panel";
  try {
    const all = ((await (await fetch(BASE + "/api/studies")).json()).studies || []);
    const pathOf = (s) => (s.typePath && s.typePath.length ? s.typePath : [s.cancerType || "Other"]);
    const top = pathOf(all.find((s) => s.id === STUDY))[0];
    await page.goto(BASE + "/?studies=" + STUDY, { waitUntil: "domcontentloaded" });
    await page.locator(".study-group").first().waitFor({ timeout: 120000 });
    await page.locator("button.querybygene:not([disabled])").waitFor({ timeout: 120000 });
    await page.waitForFunction(() => /cbioportal\.org/.test(document.querySelector("a.exploreselected")?.getAttribute("href") || ""), null, { timeout: 120000 });
    // nothing hovered, so no hover tint is read
    await page.mouse.move(1, 1);
    await page.waitForTimeout(300);
    const seen = await page.evaluate((top) => {
      const pick = (e, ...props) => { if (!e) return null; const s = getComputedStyle(e); return Object.fromEntries(props.map((p) => [p, s[p]])); };
      const text = (e) => (e?.innerText || "").replace(/\s+/g, " ").trim();
      const sec = document.querySelector("section[aria-label='choose studies']");
      const h2 = [...document.querySelectorAll("h2")].find((h) => h.textContent.trim() === "Select Studies for Visualization & Analysis:");
      const query = document.querySelector("button.querybygene"), explore = document.querySelector(".exploreselected");
      const nav = document.querySelector("nav[aria-label='cancer types']");
      const off = nav?.querySelector("button[aria-pressed=false]"), on = nav?.querySelector("button[aria-pressed=true]");
      const named = new RegExp("^" + top.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*\\d+$");
      const topItem = [...(nav?.querySelectorAll("button") || [])].find((b) => named.test(text(b)));
      const holds = topItem?.querySelector(".typecount .typeholds");
      const aside = document.querySelector("aside.example-queries");
      return {
        look: document.documentElement.getAttribute("data-look"),
        body: pick(document.body, "backgroundColor", "fontFamily", "color"),
        h2: pick(h2, "color", "fontSize"),
        query: query && { disabled: query.disabled, ...pick(query, "backgroundColor", "color") },
        explore: explore && { tag: explore.tagName, disabled: !!explore.disabled || explore.getAttribute("aria-disabled") === "true", ...pick(explore, "backgroundColor", "color") },
        list: pick(nav?.querySelector("ul"), "backgroundColor"),
        off: off && { name: text(off), ...pick(off, "color") },
        count: pick(off?.querySelector(".typecount"), "backgroundColor", "width"),
        on: on && { name: text(on), ...pick(on, "backgroundColor") },
        top: topItem ? text(topItem) : null,
        holds: holds && { label: holds.getAttribute("aria-label"), ...pick(holds, "width", "height", "backgroundColor") },
        aside: pick(aside, "backgroundColor"), asideH2: pick(aside?.querySelector("h2"), "color"),
        chooser: pick(sec, "borderTopColor", "borderTopWidth", "borderTopLeftRadius"),
      };
    }, top);
    // Query By Gene: the form opens in the page, its Submit Query the portal's primary button
    for (let i = 0; i < 10 && !(await page.locator(".gene-query-form").count()); i++) { await page.locator("button.querybygene").click(); await page.waitForTimeout(1000); }
    await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent === "Submit Query"), null, { timeout: 60000 });
    seen.submit = await page.evaluate(() => getComputedStyle([...document.querySelectorAll("button")].find((b) => b.textContent === "Submit Query")).backgroundColor);
    const BLUE = "rgb(55, 134, 194)", WHITE = "rgb(255, 255, 255)", LIGHT = "rgb(241, 246, 254)";
    const px = (v, want) => Math.abs(parseFloat(v) - want) <= 0.5;
    const brand = (b) => !!b && !b.disabled && b.backgroundColor === BLUE && b.color === WHITE;
    ok(lookName, seen.look === "portal" && seen.body?.backgroundColor === WHITE && /^"?Helvetica Neue\b/.test(seen.body?.fontFamily || "") && seen.body?.color === "rgb(51, 51, 51)" &&
      seen.h2?.color === BLUE && px(seen.h2?.fontSize, 18) && brand(seen.query) && brand(seen.explore) &&
      seen.list?.backgroundColor === LIGHT && seen.off?.color === "rgb(4, 56, 82)" &&
      seen.count?.backgroundColor === "rgb(222, 233, 241)" && px(seen.count?.width, 25) &&
      /^All\b/.test(seen.on?.name || "") && seen.on?.backgroundColor === "rgba(143, 189, 212, 0.42)" &&
      !!seen.holds && seen.holds.label === "holds selected studies" && px(seen.holds.width, 5) && px(seen.holds.height, 5) && seen.holds.backgroundColor === "rgba(25, 130, 184, 0.5)" &&
      seen.aside?.backgroundColor === LIGHT && seen.asideH2?.color === BLUE &&
      seen.chooser?.borderTopColor === "rgb(221, 221, 221)" && px(seen.chooser?.borderTopWidth, 1) && px(seen.chooser?.borderTopLeftRadius, 2) &&
      seen.submit === BLUE,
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
    await page.locator(".study-group").first().waitFor({ timeout: 120000 });
    await page.locator("button.showselected").click();
    const win = page.locator("[data-selected-studies]");
    await win.waitFor({ timeout: 10000 });
    const title = await win.getByRole("heading").innerText();
    const rows = () => win.locator("label.study-row:not(.study-head)").count();
    const before = await rows();
    await win.locator("label.study-row:not(.study-head) [role=checkbox]").first().click();
    const kept = await rows(), count = (await page.locator("section[aria-label='choose studies'] h2 + span").innerText()).replace(/\s+/g, " ");
    await win.getByRole("button", { name: "Deselect all" }).click();
    await win.waitFor({ state: "detached", timeout: 10000 });
    const after = { address: new URL(page.url()).searchParams.get("studies"), count: (await page.locator("section[aria-label='choose studies'] h2 + span").innerText()).replace(/\s+/g, " ") };
    ok(onlyName, title === "Selected Studies" && before === pair.length && kept === pair.length &&
      (pair.length === 2 ? /^1 study selected/ : /studies available/).test(count) && !after.address && /studies available/.test(after.count),
      JSON.stringify({ pair, title, before, kept, count, after }));
  } catch (e) { ok(onlyName, false, String(e.message).split("\n")[0].slice(0, 200)); }

  // a row's icons are the portal's (StudyList renderStudyLinks): ⓘ the description, read when
  // hovered; the book to PubMed (or none, said so); the pie to the study's summary on the portal
  const iconsName = "a study row's icons are the portal's: its description on hover, PubMed, its summary on cBioPortal";
  try {
    const about = (await (await fetch(BASE + "/api/studies?about=" + STUDY)).json()).about;
    const st = ((await (await fetch(BASE + "/api/studies")).json()).studies || []).find((s) => s.id === STUDY);
    await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
    await page.locator(".study-group").first().waitFor({ timeout: 120000 });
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
      (about.pmid ? pubmed === "https://www.ncbi.nlm.nih.gov/pubmed/" + about.pmid : pubmed === true) && summary === PORTAL + "/study?id=" + STUDY,
      JSON.stringify({ cbiolab, tip: (tip || "").slice(0, 60), plain: plain.slice(0, 60), pmid: about.pmid, pubmed, summary }));
  } catch (e) { ok(iconsName, false, String(e.message).split("\n")[0].slice(0, 200)); }

  // the search in the portal's syntax (QueryParser, StudyListLogic; lib/study-search.ts): the example
  // queries beside the box, one picked replacing the search; a word matches a study's name, id or
  // description or its cancer type; a quoted -"phrase" leaves out every study it matches, by its type too
  const searchName = "the study search: the portal's example queries, a word over name, id, description and cancer type, -\"phrase\" leaving out";
  try {
    const all = ((await (await fetch(BASE + "/api/studies")).json()).studies || []);
    const st = all.find((s) => s.id === STUDY), type = st.cancerType.toLowerCase();
    // a word matches the study or any type on its OncoTree path, and the root "All" of a study with a type
    const types = (s) => (s.typePath && s.typePath.length ? s.typePath : s.cancerType ? [s.cancerType] : []);
    const holds = (s, w) => [s.name, s.id, s.description, ...types(s), types(s).length ? "All" : ""].some((v) => (v || "").toLowerCase().includes(w));
    const listed = async () => { await page.waitForTimeout(300); return Number((/([\d,]+) of [\d,]+/.exec(await page.locator("section[aria-label='choose studies']").innerText()) || [])[1]?.replace(/,/g, "")); };
    const NINE = ["tcga pancancer atlas", "tcga -legacy -pancancer", "tcga or icgc", "msk-impact", "-\"cell line\"", "breast", "esophageal OR stomach", "prostate msk", "serous"];
    await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
    await page.locator(".study-group").first().waitFor({ timeout: 120000 });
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

  // the query form in the page (QueryContainer): Query By Gene folds the list into "Selected Studies:
  // [Modify] <name> (N total samples)" with the form under it; Modify opens the list again, the
  // selection and the typed genes kept, and the selection stays in the address
  const formName = "the query form opens in the page under 'Selected Studies … (N total samples)', and Modify keeps the studies and genes";
  try {
    const list = await (await fetch(BASE + "/api/studies")).json();
    const study = (list.studies || list).find((s) => s.id === STUDY);
    await open([STUDY]);
    const summary = (await page.locator(".selected-studies").innerText()).replace(/\s+/g, " ").trim();
    const noList = !(await page.locator(".study-row").count()) && !(await page.locator("[role=dialog]").count());
    await dlg.locator("textarea[aria-label='OQL query']").fill("TP53\nKRAS");
    await page.locator("button.modifystudies").click();
    await page.locator(".study-row:not(.study-head)").first().waitFor({ timeout: 60000 });
    // a study is drawn under each of its groups (a priority group and its cancer type): count studies, not rows
    const ticked = new Set(await page.locator("label.study-row.sel").evaluateAll((ls) => ls.map((l) => l.getAttribute("data-tip")))).size;
    const address = new URL(page.url()).searchParams.get("studies");
    await page.locator("button.querybygene").click();
    await dlg.waitFor({ timeout: 30000 });
    const genes = await dlg.locator("textarea[aria-label='OQL query']").inputValue();
    const want = "Selected Studies: Modify " + study.name + " (" + study.samples + " total samples)";
    ok(formName, summary === want && noList && ticked === 1 && address === STUDY && genes === "TP53\nKRAS",
      JSON.stringify({ summary, want, noList, ticked, address, genes }));
  } catch (e) { ok(formName, false, String(e.message).split("\n")[0].slice(0, 200)); }

  // Submit Query: 13 genes, the portal's default profiles and case set, as its own link
  const submitName = "Submit Query opens cBioPortal's OncoPrint with 13 genes, the profiles and the case set";
  try {
    await open([STUDY]);
    const about = (/Submit Query opens [^\n]*/.exec(await dlg.innerText()) || [""])[0];
    const s = await submitted(GENES);
    const u = new URL(s.url), q = u.searchParams;
    ok(submitName, s.method === "GET" && u.pathname === "/results/oncoprint" && q.get("cancer_study_list") === STUDY &&
      q.get("gene_list") === GENES.join("\n") && q.get("case_set_id") === STUDY + "_cnaseq" && /(^|,)mutations(,|$)/.test(q.get("profileFilter") || "") &&
      /(^|,)gistic(,|$)/.test(q.get("profileFilter") || "") && !q.has("case_ids") && /Submit Query opens the Results page on cBioPortal \(www\.cbioportal\.org\)/.test(about),
      JSON.stringify({ method: s.method, path: u.pathname, query: q.toString().slice(0, 300), about }));
  } catch (e) { ok(submitName, false, String(e.message).split("\n")[0].slice(0, 200)); }

  // a user-defined case list by sample ID: case_set_id -1, the samples in case_ids
  const samplesName = "a user-defined case list goes out as case_set_id=-1 and case_ids, study:sample joined by +";
  try {
    await open([STUDY]);
    await userDefined(["TCGA-A1-A0SB-01", "TCGA-A1-A0SD-01"]);
    const s = await submitted(["TP53"]);
    const u = new URL(s.url);
    ok(samplesName, s.method === "GET" && u.searchParams.get("case_set_id") === "-1" &&
      u.searchParams.get("case_ids") === STUDY + ":TCGA-A1-A0SB-01+" + STUDY + ":TCGA-A1-A0SD-01" && /case_ids=[^&]*%2B/.test(u.search),
      u.search.slice(0, 300));
  } catch (e) { ok(samplesName, false, String(e.message).split("\n")[0].slice(0, 200)); }

  // by patient ID: the patients' samples, as the portal's link only takes samples; an unknown id refused in the portal's words
  const patientsName = "a case list by patient ID names each patient's samples; an unknown patient is refused";
  try {
    await open([STUDY]);
    await userDefined(["TCGA-A1-A0SB", "NOT-A-PATIENT"], true);
    await dlg.locator("textarea[aria-label='OQL query']").fill("TP53");
    await submitReady();
    await dlg.getByRole("button", { name: "Submit Query" }).click();
    const alert = dlg.locator("[role=alert]");
    await alert.waitFor({ timeout: 60000 });
    const refused = await alert.innerText();
    await dlg.getByLabel("Enter case IDs").fill("TCGA-A1-A0SB");
    const s = await submitted(["TP53"]);
    const ids = new URL(s.url).searchParams.get("case_ids") || "";
    ok(patientsName, refused === "Invalid patient for the selected cancer study: NOT-A-PATIENT" && ids.split("+").includes(STUDY + ":TCGA-A1-A0SB-01") && ids.split("+").every((x) => x.startsWith(STUDY + ":TCGA-A1-A0SB-")),
      JSON.stringify({ refused, ids }));
  } catch (e) { ok(patientsName, false, String(e.message).split("\n")[0].slice(0, 200)); }

  // the Study View's hand-over (the legacy StudyViewUtils submitToPage, QueryStore.initialize and
  // setParamsFromLocalStorage): localStorage.legacyStudySubmission read once and removed, its studies
  // added to the address's, its samples the query form's user-defined case list by sample; an
  // unreadable one said in an alert and removed all the same; with none, nothing said or chosen
  const handoverName = "the Study View's hand-over: its studies selected and its samples as a user-defined case list, read once; an unreadable one said";
  try {
    const UNREAD = "The query handed over by the Study View could not be read";
    /** set the key (or remove it, for null) on the app's origin, then load `path` afresh and wait for the study list */
    const handOver = async (raw, path) => {
      await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
      await page.evaluate((v) => (v === null ? localStorage.removeItem("legacyStudySubmission") : localStorage.setItem("legacyStudySubmission", v)), raw);
      await page.goto(BASE + path, { waitUntil: "domcontentloaded" });
      await page.locator(".study-row:not(.study-head)").first().waitFor({ timeout: 120000 });
    };
    const stored = () => page.evaluate(() => localStorage.getItem("legacyStudySubmission"));
    const unreadable = () => page.evaluate((w) => [...document.querySelectorAll("[role=alert]")].map((a) => a.textContent.trim()).filter((t) => t.startsWith(w)), UNREAD);
    /** Query By Gene, then the case set control's words once it shows a count or the user-defined list */
    const caseSet = async () => {
      await page.locator("button.querybygene:not([disabled])").waitFor({ timeout: 120000 });
      for (let i = 0; i < 10 && !(await dlg.count()); i++) { await page.locator("button.querybygene").click(); await page.waitForTimeout(1000); }
      await dlg.locator("[data-test=caseSetSelector]").filter({ hasText: /\(\d+\)|User-defined Case List/ }).waitFor({ timeout: 60000 });
      return (await dlg.locator("[data-test=caseSetSelector]").innerText()).replace(/\s+/g, " ").trim();
    };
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
    // H2: a hand-over that is not JSON
    await handOver("{", "/");
    await page.waitForFunction((w) => [...document.querySelectorAll("[role=alert]")].some((a) => a.textContent.trim().startsWith(w)), UNREAD, { timeout: 30000 }).catch(() => {});
    const two = { alerts: await unreadable(), key: await stored() };
    // H3: none handed over, the study from the address alone
    await handOver(null, "/?studies=" + STUDY);
    await page.locator("button.querybygene:not([disabled])").waitFor({ timeout: 120000 });
    const three = { alerts: await unreadable(), key: await stored() };
    three.caseSet = await caseSet();
    ok(handoverName, one.key === null && one.address === STUDY && /^1 study selected\b/.test(one.count) && one.ticked.length === 1 &&
      (one.ticked[0] || "").endsWith("(" + STUDY + ")") && one.alerts.length === 0 && /User-defined Case List/.test(one.caseSet) &&
      one.byPatient === false && one.box === ids.join("\n") &&
      two.alerts.length > 0 && two.key === null &&
      three.alerts.length === 0 && three.key === null && !/User-defined Case List/.test(three.caseSet),
      JSON.stringify({ one, two, three }));
  } catch (e) { ok(handoverName, false, String(e.message).split("\n")[0].slice(0, 200)); }
  // no later check sees a hand-over
  await page.evaluate(() => localStorage.removeItem("legacyStudySubmission")).catch(() => {});

  // a case list too long for a link: posted to /results, as the portal takes such a query. The server's
  // matching of the ids is answered here, so the list needs no 400 real samples.
  const postName = "a query too long for a link is posted to cBioPortal's /results";
  try {
    const many = Array.from({ length: 400 }, (_, i) => "E2E-SAMPLE-" + String(i).padStart(4, "0"));
    await page.route("**/api/custom-data/resolve", async (route) => {
      const b = JSON.parse(route.request().postData() || "{}");
      await route.fulfill({ status: 200, contentType: "application/json",
        body: JSON.stringify({ matches: b.ids.map((x) => { const [study, id] = x.split(":"); return [{ study, patient: id, sample: id }]; }), unmatched: 0, multiStudy: 0, refused: [] }) });
    });
    await open([STUDY]);
    await userDefined(many);
    const s = await submitted(["TP53", "KRAS"]);
    await page.unroute("**/api/custom-data/resolve");
    const f = s.form;
    ok(postName, s.method === "POST" && s.url === PORTAL + "/results" && f?.get("cancer_study_list") === STUDY && f.get("case_set_id") === "-1" &&
      (f.get("case_ids") || "").split("+").length === 400 && [...f.keys()][0] === "cancer_study_list" &&
      // a posted form's new lines are CRLF (the HTML form encoding), which the portal's OQL grammar reads as space and break (oql-parser.pegjs sp, ombs)
      f.get("gene_list").replace(/\r\n/g, "\n") === "TP53\nKRAS",
      JSON.stringify({ method: s.method, url: s.url, keys: f && [...f.keys()], n: (f?.get("case_ids") || "").split("+").length }));
  } catch (e) { ok(postName, false, String(e.message).split("\n")[0].slice(0, 200)); }

  // a study the portal does not hold: both ways refused, saying why
  const heldName = "a study cBioPortal does not hold: Query By Gene and Explore are refused with the reason";
  try {
    if (!notHeld) throw new Error("no study in /api/studies that the portal does not hold");
    await page.goto(BASE + "/?studies=" + STUDY + "," + notHeld.id, { waitUntil: "domcontentloaded" });
    await page.locator(".study-row:not(.study-head)").first().waitFor({ timeout: 120000 });
    const query = page.locator("button.querybygene"), explore = page.locator(".exploreselected");
    await page.waitForFunction(() => /not in the database|federation peer|imported into this local/.test(document.querySelector("button.querybygene")?.getAttribute("data-tip") || ""), null, { timeout: 60000 });
    const q = { disabled: await query.isDisabled(), tip: await query.getAttribute("data-tip") };
    const x = { link: await page.locator("a.exploreselected").count(), tip: await explore.getAttribute("data-tip") };
    ok(heldName, q.disabled && q.tip === notHeld.portal.why && x.link === 0 && x.tip === notHeld.portal.why, JSON.stringify({ q, x }));
  } catch (e) { ok(heldName, false, String(e.message).split("\n")[0].slice(0, 200)); }

  // the Study View's sample limit (STUDYVIEW_MAX_SAMPLES=1000 on this server): several studies past it refused in the portal's words; one study never
  const limitName = "Explore refuses several studies past the Study View's sample limit, in the portal's words; one study is never refused";
  try {
    await page.goto(BASE + "/?studies=" + STUDY + "," + SECOND, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => /limit/.test(document.querySelector(".exploreselected")?.getAttribute("data-tip") || ""), null, { timeout: 120000 });
    const two = { link: await page.locator("a.exploreselected").count(), tip: await page.locator(".exploreselected").getAttribute("data-tip") };
    await page.goto(BASE + "/?studies=" + STUDY, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => /cbioportal\.org/.test(document.querySelector("a.exploreselected")?.getAttribute("href") || ""), null, { timeout: 120000 });
    ok(limitName, two.link === 0 && two.tip === "Too many samples selected for study summary (limit: 1000)", JSON.stringify(two));
  } catch (e) { ok(limitName, false, String(e.message).split("\n")[0].slice(0, 200)); }

  ok("no JS errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  await browser.close();
  console.log(results.join("\n"));
  process.exit(results.some((x) => x.startsWith("FAIL")) ? 1 : 0);
}
main().catch((e) => { console.error("FATAL", e); process.exit(2); });
