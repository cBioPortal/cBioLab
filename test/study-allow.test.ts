// STUDY_ALLOW narrows the routed studies to the ones it lists; STUDY_DENY and the restricted-name
// rule still apply on top. Read from the environment here (no settings database).
import { test } from "node:test";
import assert from "node:assert/strict";

for (const k of ["STUDY_ALLOW", "STUDY_DENY", "STUDY_ALLOW_RESTRICTED", "DATABASE_URL", "SUPABASE_DB_URL"]) delete process.env[k];
const { isRestrictedStudy } = await import("../lib/federation.ts");

function withEnv(env: Record<string, string>, fn: () => void) {
  const keys = ["STUDY_ALLOW", "STUDY_DENY", "STUDY_ALLOW_RESTRICTED"];
  for (const k of keys) delete process.env[k];
  Object.assign(process.env, env);
  try { fn(); } finally { for (const k of keys) delete process.env[k]; }
}

const cases: { env: Record<string, string>; id: string; name?: string; restricted: boolean; why: string }[] = [
  { env: {}, id: "brca_tcga", restricted: false, why: "unset: every unrestricted study is routed" },
  { env: { STUDY_ALLOW: "" }, id: "brca_tcga", restricted: false, why: "empty is the same as unset" },
  { env: { STUDY_ALLOW: "mskimpact,msktarget" }, id: "mskimpact", restricted: false, why: "listed" },
  { env: { STUDY_ALLOW: "mskimpact,msktarget" }, id: "msktarget", restricted: false, why: "listed, second entry" },
  { env: { STUDY_ALLOW: " mskimpact  msktarget " }, id: "msktarget", restricted: false, why: "spaces separate ids too" },
  { env: { STUDY_ALLOW: "mskimpact,msktarget" }, id: "brca_tcga", restricted: true, why: "not listed" },
  { env: { STUDY_ALLOW: "mskimpact" }, id: "mskimpact_2017", restricted: true, why: "a prefix is not a match" },
  { env: { STUDY_ALLOW: "mskimpact", STUDY_DENY: "mskimpact" }, id: "mskimpact", restricted: true, why: "STUDY_DENY still wins" },
  { env: { STUDY_ALLOW: "x_private" }, id: "x_private", restricted: true, why: "restricted name is still unreachable" },
  { env: { STUDY_ALLOW: "x_private", STUDY_ALLOW_RESTRICTED: "1" }, id: "x_private", restricted: false, why: "unless restricted studies are allowed" },
  { env: { STUDY_ALLOW: "mskimpact", STUDY_ALLOW_RESTRICTED: "1" }, id: "x_private", restricted: true, why: "STUDY_ALLOW_RESTRICTED does not widen the allow list" },
];

for (const c of cases) {
  test(`STUDY_ALLOW: ${c.why}`, () => {
    withEnv(c.env, () => assert.equal(isRestrictedStudy(c.id, c.name ?? ""), c.restricted));
  });
}
