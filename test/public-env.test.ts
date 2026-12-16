// What reaches the browser: only the environment variables PUBLIC_ENV names, never a secret-shaped
// one, and the examples' site only as an http(s) URL.
import { test } from "node:test";
import assert from "node:assert/strict";
import { publicEnv, publicEnvNames, DEFAULT_PUBLIC_ENV } from "../lib/public-env.ts";
import { parseExamplesUrl } from "../lib/site.ts";

test("unset PUBLIC_ENV exposes the default names only", () => {
  assert.deepEqual(publicEnvNames(undefined), DEFAULT_PUBLIC_ENV);
  assert.deepEqual(publicEnv({ EXAMPLES_URL: "https://cbiolab.vercel.app", CLICKHOUSE_PASSWORD: "x", CLICKHOUSE_URL: "u" }),
    { EXAMPLES_URL: "https://cbiolab.vercel.app" });
});

test("the default public names include PORTAL_URL and HOMEPAGE_BLURB, which the homepage's portal frame reads", () => {
  assert.ok(DEFAULT_PUBLIC_ENV.includes("PORTAL_URL"));
  assert.ok(DEFAULT_PUBLIC_ENV.includes("HOMEPAGE_BLURB"));
  assert.deepEqual(publicEnv({ PORTAL_URL: "https://genie.cbioportal.org", HOMEPAGE_BLURB: "Hello.", CLICKHOUSE_URL: "u" }),
    { PORTAL_URL: "https://genie.cbioportal.org", HOMEPAGE_BLURB: "Hello." });
});

test("A13: the default public names include QUERY_PAGES and STUDYVIEW_MAX_SAMPLES, which the home page reads", () => {
  assert.ok(DEFAULT_PUBLIC_ENV.includes("QUERY_PAGES"));
  assert.ok(DEFAULT_PUBLIC_ENV.includes("STUDYVIEW_MAX_SAMPLES"));
  assert.deepEqual(publicEnv({ QUERY_PAGES: "cbiolab", STUDYVIEW_MAX_SAMPLES: "1000", CLICKHOUSE_PASSWORD: "x" }),
    { QUERY_PAGES: "cbiolab", STUDYVIEW_MAX_SAMPLES: "1000" });
});

test("PUBLIC_ENV names exactly what is sent, and leaves out what is unset", () => {
  assert.deepEqual(publicEnv({ PUBLIC_ENV: "PORTAL_URL, EXAMPLES_URL", PORTAL_URL: "https://www.cbioportal.org", CLICKHOUSE_URL: "u" }),
    { PORTAL_URL: "https://www.cbioportal.org" });
});

test("a secret-shaped name is refused, not sent", () => {
  for (const n of ["CLICKHOUSE_PASSWORD", "AUTH_SESSION_SECRET", "ANTHROPIC_API_KEY", "GH_TOKEN", "AWS_CREDENTIALS"])
    assert.throws(() => publicEnv({ PUBLIC_ENV: "EXAMPLES_URL," + n, [n]: "shh" }), /looks like a secret/);
  assert.throws(() => publicEnvNames("EXAMPLES_URL,not a name"), /not an environment variable name/);
});

test("EXAMPLES_URL is an http(s) URL without a trailing slash, or nothing", () => {
  assert.equal(parseExamplesUrl(undefined), null);
  assert.equal(parseExamplesUrl("  "), null);
  assert.equal(parseExamplesUrl("https://cbiolab.vercel.app/"), "https://cbiolab.vercel.app");
  assert.equal(parseExamplesUrl("https://example.org/lab-root/"), "https://example.org/lab-root");
  assert.throws(() => parseExamplesUrl("ftp://x"), /http\(s\)/);
  assert.throws(() => parseExamplesUrl("cbiolab"), /not a URL/);
});

test("the default public names include PRIORITY_STUDIES, which the homepage's grouped study list reads", () => {
  assert.ok(DEFAULT_PUBLIC_ENV.includes("PRIORITY_STUDIES"));
  assert.deepEqual(publicEnv({ PRIORITY_STUDIES: "Mine#a,b", CLICKHOUSE_URL: "u" }), { PRIORITY_STUDIES: "Mine#a,b" });
});

test("the default public names include EXAMPLE_STUDY_QUERIES, which the homepage's study search reads", () => {
  assert.ok(DEFAULT_PUBLIC_ENV.includes("EXAMPLE_STUDY_QUERIES"));
  assert.deepEqual(publicEnv({ EXAMPLE_STUDY_QUERIES: "breast\ntcga", CLICKHOUSE_URL: "u" }), { EXAMPLE_STUDY_QUERIES: "breast\ntcga" });
});
