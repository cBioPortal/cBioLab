// scripts/preview-comment.ts: the `preview` workflow's comment on a labelled PR. The deployment URL
// is read from `vercel deploy`'s stdout, a direct path from the PR body's `## Preview` section, and
// the two are joined on the deployment's origin. Each test is one row of the module's spec table.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { PREVIEW_MARKER, deploymentUrlFrom, previewPath, previewLink, previewComment, previewProjectMarker } from "../scripts/preview-comment.ts";

const B = "`";
const code = (s: string) => B + s + B;

/** a throw that is the module's own refusal, not a placeholder that throws for everything */
const refusal = (e: unknown) => e instanceof Error && !/not implemented/i.test(e.message);

describe("deploymentUrlFrom", () => {
  test("plain URL (non-TTY, no --json)", () => {
    assert.equal(deploymentUrlFrom("https://cbiolab-abc123-team.vercel.app"), "https://cbiolab-abc123-team.vercel.app");
  });

  test("plain URL with trailing newline / surrounding whitespace", () => {
    assert.equal(deploymentUrlFrom("\nhttps://x-1.vercel.app\n"), "https://x-1.vercel.app");
  });

  test("JSON document with deployment.url (no scheme) and an inspectorUrl", () => {
    const out = JSON.stringify({ deployment: { url: "x-1.vercel.app", inspectorUrl: "https://vercel.com/t/p/abc" }, status: "ok" });
    assert.equal(deploymentUrlFrom(out), "https://x-1.vercel.app");
  });

  test("JSON document with top-level url", () => {
    assert.equal(deploymentUrlFrom(JSON.stringify({ url: "x-1.vercel.app" })), "https://x-1.vercel.app");
  });

  test("JSON url already has scheme", () => {
    // the spec doesn't say which JSON shape; both are checked
    assert.equal(deploymentUrlFrom(JSON.stringify({ deployment: { url: "https://x-1.vercel.app" } })), "https://x-1.vercel.app");
    assert.equal(deploymentUrlFrom(JSON.stringify({ url: "https://x-1.vercel.app" })), "https://x-1.vercel.app");
  });

  test("JSON pretty-printed over several lines", () => {
    const doc = { deployment: { url: "x-1.vercel.app", inspectorUrl: "https://vercel.com/t/p/abc" }, status: "ok" };
    const pretty = JSON.stringify(doc, null, 2);
    assert.ok(pretty.includes("\n"));
    assert.equal(deploymentUrlFrom(pretty), deploymentUrlFrom(JSON.stringify(doc)));
    assert.equal(deploymentUrlFrom(pretty), "https://x-1.vercel.app");
  });

  test("other lines before the URL (e.g. a warning line) then the URL on its own line", () => {
    assert.equal(deploymentUrlFrom("WARN! Something to note about this deploy\nhttps://x-1.vercel.app\n"), "https://x-1.vercel.app");
  });

  test("a vercel.com inspector link appears before the deployment URL in plain text", () => {
    assert.equal(deploymentUrlFrom("Inspect: https://vercel.com/t/p/abc\nhttps://x-1.vercel.app\n"), "https://x-1.vercel.app");
  });

  test("empty string throws, saying no deployment URL was found", () => {
    assert.throws(() => deploymentUrlFrom(""), /no deployment url/i);
  });

  test("text with no URL throws with no-URL wording", () => {
    assert.throws(() => deploymentUrlFrom("Error: something"), /no deployment url/i);
  });
});

describe("previewPath", () => {
  test("null / undefined / empty body", () => {
    assert.equal(previewPath(null), null);
    assert.equal(previewPath(undefined), null);
    assert.equal(previewPath(""), null);
  });

  test("no Preview section: a path outside the section is not taken", () => {
    assert.equal(previewPath("## Summary\n\n" + code("/lab")), null);
  });

  test("typical", () => {
    const body = "## Summary\nx\n\n## Preview\n\n" + code("/lab?tab=explore&study=coadread_tcga_pan_can_atlas_2018") + ": drag a box.\n\n🤖 footer";
    assert.equal(previewPath(body), "/lab?tab=explore&study=coadread_tcga_pan_can_atlas_2018");
  });

  test("comma list in query", () => {
    assert.equal(previewPath("## Preview\n\n" + code("/lab?tab=explore&study=a,b")), "/lab?tab=explore&study=a,b");
  });

  test("prose only", () => {
    assert.equal(previewPath("## Preview\n\nResults → OncoPrint: hover the figure."), null);
  });

  test("first code span is not a path, a later one is", () => {
    assert.equal(previewPath("## Preview\n\nopen " + code("Columns") + " at " + code("/portal/results?genes=KRAS")), "/portal/results?genes=KRAS");
  });

  test("path in a later section after Preview", () => {
    assert.equal(previewPath("## Preview\n\nprose\n\n## Tracker\n\n" + code("/lab")), null);
  });

  test("### Sub heading inside the section does not end it", () => {
    assert.equal(previewPath("## Preview\n### where\n" + code("/lab")), "/lab");
  });

  test("CRLF line endings", () => {
    const body = "## Preview\r\n\r\n" + code("/lab?x=1") + "\r\n";
    assert.ok(body.includes("\r\n"));
    assert.equal(previewPath(body), "/lab?x=1");
  });

  test("path on the heading line", () => {
    assert.equal(previewPath("## Preview " + code("/lab")), "/lab");
  });

  test("heading case", () => {
    assert.equal(previewPath("## preview\n" + code("/lab")), "/lab");
  });

  test("heading with optional trailing spaces", () => {
    // stated in the section's prose rather than its table
    assert.equal(previewPath("## Preview   \n" + code("/lab")), "/lab");
  });

  test("## Previews or ## Preview deployment notes is not the section", () => {
    assert.equal(previewPath("## Previews\n" + code("/lab")), null);
    // read literally from the row's text; contrasts with "path on the heading line", where what
    // follows "## Preview" on the heading line is a code span rather than words
    assert.equal(previewPath("## Preview deployment notes\n" + code("/lab")), null);
  });

  test("protocol-relative", () => {
    assert.equal(previewPath("## Preview\n" + code("//evil.example/x")), null);
  });

  test("absolute URL", () => {
    assert.equal(previewPath("## Preview\n" + code("https://evil.example/x")), null);
  });

  test("bare /", () => {
    assert.equal(previewPath("## Preview\n" + code("/")), "/");
  });

  test("whitespace inside the span", () => {
    assert.equal(previewPath("## Preview\n" + code("/lab ?x")), null);
  });

  test("backslash trick", () => {
    const span = "/\\evil.example";
    assert.equal(span, "/" + String.fromCharCode(92) + "evil.example");
    assert.equal(previewPath("## Preview\n" + code(span)), null);
  });
});

describe("previewLink", () => {
  test("simple", () => {
    assert.equal(previewLink("https://x-1.vercel.app", "/lab?tab=explore&study=a,b"), "https://x-1.vercel.app/lab?tab=explore&study=a,b");
  });

  test("deployment URL with trailing slash", () => {
    assert.equal(previewLink("https://x-1.vercel.app/", "/lab"), "https://x-1.vercel.app/lab");
  });

  test("parentheses are percent-encoded so a markdown link can't break", () => {
    assert.equal(previewLink("https://x-1.vercel.app", "/lab?q=(a)"), "https://x-1.vercel.app/lab?q=%28a%29");
  });

  test("path that would change origin throws", () => {
    // the spec names no wording; the validator only rules out the stub's placeholder error
    assert.throws(() => previewLink("https://x-1.vercel.app", "//evil.example/x"), refusal);
  });

  test("path not starting with / throws", () => {
    assert.throws(() => previewLink("https://x-1.vercel.app", "lab"), refusal);
  });
});

describe("previewComment", () => {
  const deploymentUrl = "https://x-1.vercel.app";
  const sha = "0123456789abcdef0123456789abcdef01234567";
  const path = "/lab?tab=explore&study=a,b";
  const withPath = () => previewComment({ deploymentUrl, sha, path });
  const withoutPath = () => previewComment({ deploymentUrl, sha, path: null });

  test("any: first line is exactly PREVIEW_MARKER", () => {
    assert.equal(PREVIEW_MARKER, "<!-- preview-deployment -->");
    for (const md of [withPath(), withoutPath()]) assert.equal(md.split(/\r?\n/)[0], PREVIEW_MARKER);
  });

  test("any: contains the deploymentUrl", () => {
    for (const md of [withPath(), withoutPath()]) assert.ok(md.includes(deploymentUrl), md);
  });

  test("any: contains the first 7 characters of sha, and the full sha only inside a link target", () => {
    assert.equal(sha.length, 40);
    for (const md of [withPath(), withoutPath()]) {
      assert.ok(md.includes(sha.slice(0, 7)), md);
      assert.ok(!md.replace(/\]\([^)]*\)/g, "").includes(sha), md);
    }
  });

  test("path given: links previewLink(deploymentUrl, path) and shows the path", () => {
    const md = withPath();
    assert.ok(md.includes("](" + previewLink(deploymentUrl, path) + ")"), md);
    assert.ok(md.includes(path), md);
  });

  test("path null: mentions ## Preview and links only the deployment URL", () => {
    const md = withoutPath();
    assert.ok(md.includes("## Preview"), md);
    // read literally: every link target is exactly the deployment URL
    const targets = [...md.matchAll(/\]\(([^)]*)\)/g)].map((m) => m[1]);
    for (const t of targets) assert.equal(t, deploymentUrl, md);
  });

  test("project given: the second line marks it, so each project's comment is found again on its own, and the project is named", () => {
    const genie = previewComment({ deploymentUrl, sha, path, project: "cbiolab-genie" });
    const lines = genie.split("\n");
    assert.equal(lines[0], PREVIEW_MARKER);
    assert.equal(lines[1], previewProjectMarker("cbiolab-genie"));
    assert.equal(previewProjectMarker("cbiolab-genie"), "<!-- preview-project: cbiolab-genie -->");
    assert.ok(lines.slice(2).join("\n").includes("cbiolab-genie"), genie);
    assert.notEqual(previewProjectMarker("cohort-lab"), previewProjectMarker("cbiolab-genie"));
  });

  test("path given but previewLink throws (off-origin): does not throw; treated as path null", () => {
    let md = "";
    assert.doesNotThrow(() => { md = previewComment({ deploymentUrl, sha, path: "//evil.example/x" }); });
    // "treated as path null" read literally: the same comment as with no path
    assert.equal(md, withoutPath());
    assert.ok(!md.includes("evil.example"), md);
  });
});
