// The homepage: choosing studies, its loading state, a study row's icons.
async function homepage({ browser, ok, BASE }) {
  // A disabled control says why on hover (docs/UI.md): with no study chosen, Query By Gene is
  // disabled and the pointer over it shows its tip, and a click on it opens nothing. The same
  // button's classes on a disabled button inside a <label> (a study row's icons sit in one) keep
  // the click from ticking the row. Before, `disabled:pointer-events-none` let the pointer through
  // to what was beneath: no tip, and the label ticked. Pointer moves are by coordinates, as a
  // person's are, since Playwright's own hover would refuse a button the pointer passes through.
  {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", e => errors.push("pageerror: " + e.message));
    const name = "homepage: a disabled button shows its tip on hover, and its click reaches nothing";
    try {
      await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
      await page.locator(".study-row:not(.study-head)").first().waitFor({ timeout: 120000 });
      const centre = async (l) => { const b = await l.boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
      const tipOver = async (l) => {
        await page.mouse.move(2, 2);
        await page.mouse.move(...await centre(l));
        return page.locator("[role=tooltip]").innerText({ timeout: 3000 }).catch(() => null);
      };
      const query = page.locator("button.querybygene");
      const disabled = await query.isDisabled(), why = await query.getAttribute("data-tip");
      const tip = await tipOver(query);
      await page.mouse.click(...await centre(query));
      await page.waitForTimeout(300);
      const opened = await page.locator("[role=dialog].gene-query-dialog").count();
      await page.evaluate((cls) => {
        const row = document.createElement("label");
        row.id = "disabled-in-label";
        row.style.cssText = "position:fixed;top:40%;left:40%;padding:20px;background:#fff;z-index:99";
        row.innerHTML = '<input type="checkbox"> a row <button type="button" disabled data-tip="why it is off">act</button>';
        row.querySelector("button").className = cls;
        document.body.appendChild(row);
      }, await query.getAttribute("class"));
      const inner = page.locator("#disabled-in-label button");
      await page.mouse.click(...await centre(inner));
      const ticked = await page.locator("#disabled-in-label input").isChecked();
      const innerTip = await tipOver(inner);
      ok(name, disabled && !!why && tip === why && opened === 0 && !ticked && innerTip === "why it is off",
        JSON.stringify({ disabled, why, tip, opened, ticked, innerTip }));
    } catch (e) {
      ok(name, false, String(e.message).split("\n")[0].slice(0, 200));
    }
    ok("homepage disabled tip: no JS errors", errors.length === 0, errors.slice(0, 3).join(" | "));
    await ctx.close();
  }


  // The homepage, as cBioPortal's: choose studies (cancer types, data types, select all), then explore
  // them or query them by gene in a modal whose Submit opens the Results page; a row's icons are the
  // portal's (its summary opens that study alone in Explore). On the Results page, "Modify query" opens
  // the flow in a dialog, without Explore, whose gene query starts from the page's genes, and the pencil
  // by the genes opens that query directly.
  {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", e => errors.push("pageerror: " + e.message));
    const name = "the homepage: choose studies, then explore them or query them by gene";
    try {
      const res = await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
      const landed = new URL(page.url()).pathname;     // the homepage itself, no longer a redirect to /lab
      await page.locator(".study-row:not(.study-head)").first().waitFor({ timeout: 120000 });
      // the homepage wears the portal's look (data-look="portal"), and the lab's pages do not
      const look = await page.evaluate(() => ({ attr: document.documentElement.getAttribute("data-look"), font: getComputedStyle(document.body).fontFamily }));
      const query = page.locator("button.querybygene");
      const empty = { disabled: await query.isDisabled(), why: await query.getAttribute("data-tip") };
      // the list's own count of matches ("84 of 565"): it draws at most 200 rows, so counting rows would cap there
      const rows = async () => Number((/([\d,]+) of [\d,]+/.exec(await page.locator("section[aria-label='choose studies']").innerText()) || [])[1]?.replace(/,/g, ""));
      const all = await rows();
      await page.locator("nav[aria-label='cancer types'] button").nth(1).click();
      const byType = await rows();
      await page.locator("nav[aria-label='cancer types'] button").first().click();
      // the portal's Data type filter (lib/data-type-filter.ts): RNA-Seq keeps the studies with an RNA-Seq list
      await page.locator("button.datatypefilter").click();
      const rnaSeq = page.getByRole("menuitemcheckbox", { name: /^RNA-Seq\b/ });
      const rnaStudies = Number((/^RNA-Seq\s+(\d+)/.exec((await rnaSeq.innerText()).replace(/\s+/g, " ")) || [])[1]);
      await rnaSeq.click();
      await page.keyboard.press("Escape");
      // the menu fades out: a click on its button before it has gone does not open it again
      await page.locator("[role=menu]").waitFor({ state: "detached" });
      const byData = await rows();
      await page.locator("button.datatypefilter").click();
      await page.getByRole("menuitemcheckbox", { name: /^RNA-Seq\b/ }).click();
      await page.keyboard.press("Escape");
      await page.locator("[role=menu]").waitFor({ state: "detached" });
      await page.getByLabel("search studies").fill("coadread_tcga_pub");
      await page.getByRole("checkbox", { name: /^Select all/ }).click();
      const picked = await page.locator("label.study-row.sel").count();
      const explore = await page.locator("a", { hasText: "Explore Selected Studies" }).getAttribute("href");
      // a row's icons are the portal's: the pie opens that study alone in Explore, and its info icon does not tick it
      await page.getByLabel("search studies").fill("brca_tcga");
      const row = page.locator(".study-row", { hasText: "Firehose Legacy" }).first();
      const rowSummary = await row.locator("a[aria-label^='study summary of']").getAttribute("href");
      await row.locator("button[aria-label^='study info for']").click();
      const rowTicked = await page.locator("label.study-row.sel", { hasText: "Firehose Legacy" }).count();
      await page.keyboard.press("Escape");
      const dlg = page.locator("[role=dialog].gene-query-dialog");
      await query.click();
      const title = await dlg.getByRole("heading").first().innerText();
      await dlg.locator("textarea").fill("KRAS: MUT\nBRAF");
      await page.waitForFunction(() => { const b = [...document.querySelectorAll("[role=dialog].gene-query-dialog button")].find((x) => x.textContent === "Submit Query"); return b && !b.disabled; }, null, { timeout: 60000 });
      await dlg.getByRole("button", { name: "Submit Query" }).click();
      await page.waitForURL(/\/portal\/results\?/, { timeout: 60000 });
      const q = new URL(page.url()).searchParams;
      await page.waitForFunction(() => document.querySelector(".viewcard") && !document.querySelector(".viewcard[aria-busy]"), null, { timeout: 240000 });
      const resultsLook = await page.evaluate(() => document.documentElement.getAttribute("data-look"));
      await page.getByRole("button", { name: "Modify query" }).click();
      const modify = page.locator("[role=dialog].modifyquerydialog");
      await modify.locator("button.querybygene").click();
      const again = await dlg.locator("textarea").inputValue();
      const modifyExplore = await modify.locator(".exploreselected").count();
      await page.keyboard.press("Escape");
      await dlg.waitFor({ state: "detached" });
      await page.keyboard.press("Escape");
      await modify.waitFor({ state: "detached" });
      await page.locator("button.editgenes").click();
      const pencilGenes = await dlg.locator("textarea").inputValue(), pencilTitle = await dlg.getByRole("heading").first().innerText();
      ok(name, res.status() === 200 && landed === "/" && look.attr === "portal" && /^"?Helvetica Neue\b/.test(look.font) && resultsLook === null &&
        empty.disabled && /select at least one study/.test(empty.why || "") && byType < all && byData < all && byData === rnaStudies && picked >= 1 &&
        /^\/lab\?tab=explore&study=/.test(explore || "") && rowSummary === "/lab?tab=explore&study=brca_tcga" && rowTicked === 0 &&
        /^Query Colorectal/.test(title) && q.get("study") === "coadread_tcga_pub" && q.get("genes") === "KRAS: MUT\nBRAF" && again === "KRAS: MUT\nBRAF" &&
        modifyExplore === 0 && pencilGenes === "KRAS: MUT\nBRAF" && pencilTitle === "Edit genes",
        JSON.stringify({ status: res.status(), landed, look, resultsLook, empty, rows: [all, byType, byData, rnaStudies], picked, explore, rowSummary, rowTicked, title, results: [q.get("study"), q.get("genes")], again, modifyExplore, pencilGenes, pencilTitle }));
    } catch (e) {
      ok(name, false, String(e.message).split("\n")[0].slice(0, 200));
    }
    ok("homepage: no JS errors", errors.length === 0, errors.slice(0, 3).join(" | "));
    await ctx.close();
  }

  // The query dialog's profiles and case set, as cBioPortal's query page has them: the portal's
  // default profiles and the case set that follows them, mRNA's radios and z-score threshold, a
  // user-defined list whose unknown ids are refused in the portal's words, and the Results page
  // naming what was chosen — its Modify query starting from the same choice.
  {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 1100 } });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", e => errors.push("pageerror: " + e.message));
    const name = "query dialog: genomic profiles and case set change what the Results page asks for";
    try {
      await page.goto(BASE + "/?studies=brca_tcga", { waitUntil: "domcontentloaded" });
      await page.locator("button.querybygene:not([disabled])").waitFor({ timeout: 120000 });
      await page.locator("button.querybygene").click();
      const dlg = page.locator("[role=dialog].gene-query-dialog");
      const panel = dlg.locator("[data-test=queryOptions]");
      const caseSet = panel.locator("[data-test=caseSetSelector]");
      await caseSet.filter({ hasText: /\(\d+\)/ }).waitFor({ timeout: 60000 });
      const start = { mut: await panel.getByRole("checkbox", { name: "Mutations" }).isChecked(), cna: await panel.getByRole("checkbox", { name: /GISTIC/ }).isChecked(), set: await caseSet.innerText() };
      await panel.getByRole("checkbox", { name: /GISTIC/ }).click();
      const mutOnly = await caseSet.innerText();
      await panel.getByRole("checkbox", { name: "mRNA Expression" }).click();
      await panel.getByRole("radio", { name: /relative to diploid samples \(RNA Seq V2 RSEM\)/ }).click();
      const z = await panel.getByLabel("mRNA z-score threshold").inputValue();
      await panel.getByRole("checkbox", { name: "mRNA Expression" }).click();
      await caseSet.click();
      await page.getByLabel("filter case sets").fill("user");
      await page.getByRole("option", { name: "User-defined Case List" }).click();
      await panel.getByLabel("Enter case IDs").fill("TCGA-A1-A0SB-01 TCGA-A1-A0SD-01 NOT-A-SAMPLE");
      await dlg.locator("textarea[aria-label='OQL query']").fill("TP53");
      const submit = dlg.getByRole("button", { name: "Submit Query" });
      await page.waitForFunction(() => { const b = [...document.querySelectorAll("[role=dialog].gene-query-dialog button")].find((x) => x.textContent === "Submit Query"); return b && !b.disabled; }, null, { timeout: 60000 });
      await submit.click();
      const alert = dlg.locator("[role=alert]");
      await alert.waitFor({ timeout: 60000 });
      const refused = await alert.innerText();
      await panel.getByLabel("Enter case IDs").fill("TCGA-A1-A0SB-01 TCGA-A1-A0SD-01");
      await submit.click();
      await page.waitForURL(/\/portal\/results\?/, { timeout: 60000 });
      const q = new URL(page.url()).searchParams;
      const summary = page.locator("[data-test=queryOptionsSummary]");
      await summary.waitFor({ timeout: 120000 });
      await page.waitForFunction(() => /of 2 queried patients altered/.test(document.querySelector("main")?.innerText || ""), null, { timeout: 180000 });
      const said = await summary.innerText();
      await page.getByRole("button", { name: "Modify query" }).click();
      await page.locator("[role=dialog].modifyquerydialog button.querybygene").click();
      await page.waitForFunction(() => (document.querySelector("[data-test=CustomCaseSetInput]")?.value || "").includes("TCGA-A1-A0SD-01"), null, { timeout: 60000 });
      const back = { set: await dlg.locator("[data-test=caseSetSelector]").innerText(), cna: await dlg.getByRole("checkbox", { name: /GISTIC/ }).isChecked() };
      ok(name, start.mut && start.cna && /^Samples with mutation and CNA data \(963\)$/.test(start.set) && /^Samples with mutation data \(982\)$/.test(mutOnly) && z === "2.0" &&
        refused === "Invalid sample for the selected cancer study: NOT-A-SAMPLE" &&
        q.get("mut") === "mutations" && !q.has("cna") && q.get("case_set") === "-1" && q.get("cases_n") === "2" &&
        /User-defined Case List \(2 samples\)/.test(said) && /Mutations/.test(said) && back.set === "User-defined Case List" && !back.cna,
        JSON.stringify({ start, mutOnly, z, refused, link: q.toString(), said, back }));
    } catch (e) {
      ok(name, false, String(e.message).split("\n")[0].slice(0, 200));
    }
    // several PanCancer Atlas studies: mRNA is offered (CROSS_STUDY_EXPRESSION's default), each study reading the chosen
    // profile where it holds it; an EXP typed into the genes is refused in the portal's words. 49 of 128 is cbioportal.org's
    // count for this query (acc holds no ref_normal profile, so only chol's expression counts)
    const across = "query dialog: mRNA across PanCancer studies, read where each study holds the profile; a typed EXP refused";
    try {
      await page.goto(BASE + "/?studies=acc_tcga_pan_can_atlas_2018,chol_tcga_pan_can_atlas_2018", { waitUntil: "domcontentloaded" });
      await page.locator("button.querybygene:not([disabled])").waitFor({ timeout: 120000 });
      const dlg = page.locator("[role=dialog].gene-query-dialog");
      // a click before the page answers clicks opens nothing: ask again until the dialog is up
      for (let i = 0; i < 10 && !(await dlg.count()); i++) { await page.locator("button.querybygene").click(); await page.waitForTimeout(1000); }
      const panel = dlg.locator("[data-test=queryOptions]");
      await panel.getByRole("checkbox", { name: "mRNA Expression" }).waitFor({ timeout: 60000 });
      await panel.getByRole("radio", { name: /relative to normal samples/ }).click();
      const submit = dlg.getByRole("button", { name: "Submit Query" });
      const ready = () => page.waitForFunction(() => { const b = [...document.querySelectorAll("[role=dialog].gene-query-dialog button")].find((x) => x.textContent === "Submit Query"); return b && !b.disabled; }, null, { timeout: 60000 });
      // refused as it is typed, before Submit (the portal's submitError disables its Submit the same way)
      await dlg.locator("textarea[aria-label='OQL query']").fill("TP53: EXP>2");
      await page.waitForFunction(() => { const b = [...document.querySelectorAll("[role=dialog].gene-query-dialog button")].find((x) => x.textContent === "Submit Query");
        return b && b.disabled && /EXP command/.test(b.getAttribute("data-tip") || ""); }, null, { timeout: 60000 });
      const refused = await submit.getAttribute("data-tip");
      await dlg.locator("textarea[aria-label='OQL query']").fill("TP53");
      await ready();
      await submit.click();
      await page.waitForURL(/\/portal\/results\?/, { timeout: 60000 });
      const q = new URL(page.url()).searchParams;
      await page.waitForFunction(() => /of 128 queried patients altered/.test(document.querySelector("main")?.innerText || ""), null, { timeout: 180000 });
      const main = await page.locator("main").innerText();
      const count = (main.match(/(\d+) \([\d.]+%\)\s*of 128 queried patients altered/) || [])[1];
      ok(across, refused === "Expression filtering in the gene list (the EXP command) is not supported when doing cross cancer queries." &&
        q.get("mrna") === "rna_seq_v2_mrna_median_all_sample_ref_normal_Zscores" && q.get("case_set") === "all" && count === "49",
        JSON.stringify({ refused, link: q.toString(), count }));
    } catch (e) {
      ok(across, false, String(e.message).split("\n")[0].slice(0, 200));
    }
    // The dialog's layout: three numbered steps in the portal's order, each in a well of its own (a
    // tone apart from the dialog's, none overlapping the next), the profile rows close together. And
    // studies of different reference genomes (brca_tcga hg19 + aml_target_gdc hg38, neither PanCancer):
    // the portal's warning word for word in the dialog and on the Results page, and no mRNA or protein
    const layout = "query dialog: three steps in wells; hg19 + hg38 studies are warned of, and offer no mRNA";
    try {
      await page.goto(BASE + "/?studies=brca_tcga,aml_target_gdc", { waitUntil: "domcontentloaded" });
      await page.locator("button.querybygene:not([disabled])").waitFor({ timeout: 120000 });
      const dlg = page.locator("[role=dialog].gene-query-dialog");
      for (let i = 0; i < 10 && !(await dlg.count()); i++) { await page.locator("button.querybygene").click(); await page.waitForTimeout(1000); }
      const panel = dlg.locator("[data-test=queryOptions]");
      await panel.locator("[data-test=caseSetSelector]").filter({ hasText: /\(\d+\)/ }).waitFor({ timeout: 60000 });
      const shape = await dlg.evaluate((d) => {
        const steps = [...d.querySelectorAll("[data-test^=queryStep]")];
        const wells = steps.map((s) => s.closest("section"));
        const tone = (e) => getComputedStyle(e).backgroundColor;
        const boxes = wells.map((w) => w && w.getBoundingClientRect());
        const rows = [...d.querySelectorAll("[data-test=molecularProfileSelector] label")].map((l) => l.getBoundingClientRect().top);
        return {
          labels: steps.map((s) => s.querySelector("h3")?.textContent),
          numbers: steps.map((s) => s.firstElementChild?.textContent),
          walled: wells.every((w) => w && tone(w) !== tone(d)),
          apart: boxes.every((b, i) => b && (i === 0 || boxes[i - 1].bottom <= b.top)),
          pitch: Math.max(0, ...rows.slice(1).map((t, i) => t - rows[i])),
          kinds: [...d.querySelectorAll("[data-test=molecularProfileSelector] [data-test]")].map((x) => x.getAttribute("data-test")),
        };
      });
      const notes = await panel.locator(":scope > p").allInnerTexts();
      const WARN = "You are combining studies with molecular data based on both GRCh37/hg19 and GRCh38/hg38. This is not fully supported yet. Please double check your findings";
      await dlg.locator("textarea[aria-label='OQL query']").fill("TP53");
      await page.waitForFunction(() => { const b = [...document.querySelectorAll("[role=dialog].gene-query-dialog button")].find((x) => x.textContent === "Submit Query"); return b && !b.disabled; }, null, { timeout: 60000 });
      await dlg.getByRole("button", { name: "Submit Query" }).click();
      await page.waitForURL(/\/portal\/results\?/, { timeout: 60000 });
      await page.locator("[data-test=queryOptionsSummary]").waitFor({ timeout: 120000 });
      const results = await page.locator("main").innerText();
      ok(layout, JSON.stringify(shape.labels) === JSON.stringify(["Select Genomic Profiles:", "Select Patient/Case Set:", "Enter Genes:"]) &&
        shape.numbers.join("") === "123" && shape.walled && shape.apart && shape.pitch > 0 && shape.pitch <= 30 &&
        !shape.kinds.includes("MRNA_EXPRESSION") && !shape.kinds.includes("PROTEIN_LEVEL") && notes.includes(WARN) && results.includes(WARN),
        JSON.stringify({ ...shape, notes, results: results.includes(WARN) }));
    } catch (e) {
      ok(layout, false, String(e.message).split("\n")[0].slice(0, 200));
    }
    ok("query dialog options: no JS errors", errors.length === 0, errors.slice(0, 3).join(" | "));
    await ctx.close();
  }

  // The homepage while its study list loads, checked by holding the request: a skeleton shaped like
  // the chooser, never "0 studies"; and a failed list says so and asks again.
  {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
    const page = await ctx.newPage();
    const name = "homepage: a skeleton while the study list loads, and a failed list offers to try again";
    try {
      let release; const gate = new Promise((r) => (release = r));
      await page.route("**/api/studies", async (route) => { await gate; try { await route.continue(); } catch {} });
      await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
      await page.locator("[aria-label='loading the study list']").waitFor({ timeout: 60000 });
      await page.waitForTimeout(500);
      const held = { zero: /\b0 studies\b/.test(await page.locator("main").innerText()), rows: await page.locator(".study-row").count(),
        query: await page.locator("button.querybygene").isDisabled() };
      release(); await page.unroute("**/api/studies");
      await page.locator(".study-row:not(.study-head)").first().waitFor({ timeout: 120000 });
      const gone = await page.locator("[aria-label='loading the study list']").count();
      await page.route("**/api/studies", (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "warehouse unreachable" }) }));
      await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
      const failed = await page.locator("[role=alert][data-tw]").innerText({ timeout: 120000 });
      await page.unroute("**/api/studies");
      await page.getByRole("button", { name: "try again" }).click();
      await page.locator(".study-row:not(.study-head)").first().waitFor({ timeout: 120000 });
      ok(name, !held.zero && held.rows === 0 && held.query && gone === 0 && /could not be loaded: warehouse unreachable/.test(failed),
        JSON.stringify({ held, gone, failed: failed.replace(/\s+/g, " ").slice(0, 80) }));
    } catch (e) {
      ok(name, false, String(e.message).split("\n")[0].slice(0, 200));
    }
    await ctx.close();
  }

  // From the study list to a gene query's results: a study row's query icon opens the gene query
  // dialog for that study, and its Submit opens the Results page with the study and the query.
  {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", e => errors.push("pageerror: " + e.message));
    try {
      await page.goto(BASE + "/lab?tab=explore", { waitUntil: "domcontentloaded" });
      await page.locator(".study-row:not(.study-head)").first().waitFor({ timeout: 120000 });
      const header = page.locator("button.querygenes");
      const none = { disabled: await header.isDisabled(), why: await header.getAttribute("data-tip") };
      await page.getByLabel("search studies").fill("coadread_tcga_pub");
      await page.getByRole("button", { name: "query genes in coadread_tcga_pub", exact: true }).click();
      const dlg = page.locator("[role=dialog].gene-query-dialog");
      await dlg.locator("textarea").fill("KRAS: MUT\nBRAF");
      await page.waitForFunction(() => { const b = [...document.querySelectorAll("[role=dialog].gene-query-dialog button")].find((x) => x.textContent === "Submit Query"); return b && !b.disabled; }, null, { timeout: 60000 });
      await dlg.getByRole("button", { name: "Submit Query" }).click();
      await page.waitForURL(/\/portal\/results\?/, { timeout: 60000 });
      const q = new URL(page.url()).searchParams;
      await page.locator("[role=tab]").filter({ hasText: /^Oncoprint$/ }).first().waitFor({ timeout: 120000 });
      ok("study list: a study's query icon opens the gene dialog, and Submit opens its Results page",
        none.disabled && /select a study/.test(none.why || "") && q.get("study") === "coadread_tcga_pub" && q.get("genes") === "KRAS: MUT\nBRAF",
        "header with no study: " + JSON.stringify(none) + " · results " + q.get("study") + " / " + JSON.stringify(q.get("genes")));
    } catch (e) {
      ok("study list: a study's query icon opens the gene dialog, and Submit opens its Results page", false, String(e.message).split("\n")[0].slice(0, 200));
    }
    ok("study list query: no JS errors", errors.length === 0, errors.slice(0, 3).join(" | "));
    await ctx.close();
  }
  // The study card fills the window (QueryFlow `fill`): the page itself does not scroll, the card ends where the build stamp
  // starts, the list scrolls inside it, and the cancer types end where the list does (they once ran 30rem under a 22rem
  // list and left a gap). Held at a tall and a short window; under the card's minimum height the page scrolls instead.
  for (const vp of [{ width: 1400, height: 1000 }, { width: 1280, height: 720 }]) {
    const name = "the homepage: the study card fills a " + vp.width + "x" + vp.height + " window, and the list and cancer types end together";
    const ctx = await browser.newContext({ viewport: vp });
    try {
      const page = await ctx.newPage();
      await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
      await page.locator(".study-row:not(.study-head)").first().waitFor({ timeout: 120000 });
      const m = await page.evaluate(() => {
        const box = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return { top: b.top, bottom: b.bottom }; };
        const list = document.querySelector(".studylist");
        return { vh: innerHeight, docH: document.documentElement.scrollHeight, card: box("section[aria-label='choose studies']"), list: box(".studylist"), types: box(".cancertypes"),
          scrolls: list.scrollHeight > list.clientHeight };
      });
      const gap = Math.abs(m.list.bottom - m.types.bottom);
      ok(name, m.docH <= m.vh + 1 && m.card.bottom >= m.vh - 90 && gap <= 1 && m.scrolls,
        "page " + m.docH + " of " + m.vh + " · card ends " + Math.round(m.card.bottom) + " · list ends " + Math.round(m.list.bottom) + ", types " + Math.round(m.types.bottom) + " · list scrolls " + m.scrolls);
    } catch (e) {
      ok(name, false, String(e.message).split("\n")[0].slice(0, 200));
    }
    await ctx.close();
  }
}

module.exports = { homepage };
