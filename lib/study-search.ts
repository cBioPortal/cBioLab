// The study search as cBioPortal's query page reads it (QueryParser.parseSearchQuery, Phrase.match,
// textQueryUtils.performSearchSingle, StudyListLogic.map_node_filterBySearchText): lowercased; words
// that must all match, clauses joined by "or", "-word" to leave out, "quoted phrases". A phrase
// matches a study's name, description or id as a substring. A study is listed when it, a type on
// its OncoTree path, the root type "All" or one of its priority groups matches, and none of them matches a "-"
// clause — so "breast" lists every study under a Breast type, and, as on the portal, "all" lists
// every study and "-all" none. The portal's prefix filter (reference-genome:) is not offered: a
// word's text before ":" is what is searched, as the portal reads an unknown prefix. Study tags
// are not searched (cBioLab does not read them).

export type SearchClause = { kind: "and"; phrases: string[] } | { kind: "not"; phrase: string };
export interface SearchNode { name?: string; description?: string | null; id?: string }
export interface SearchableStudy { id: string; name: string; description?: string | null; cancerType?: string; typePath?: string[] }

const NOT = "-";
/** the portal's root cancer type, every typed study's last ancestor (CancerStudyTreeData rootCancerType) */
const ROOT = "All";

/** cbioportal.org's skin_example_study_queries, from its /config_service, read 2026-12-16 */
export const PORTAL_EXAMPLE_STUDY_QUERIES = "tcga pancancer atlas\ntcga -legacy -pancancer\ntcga or icgc\nmsk-impact\n-\"cell line\"\nbreast\nesophageal OR stomach\nprostate msk\nserous";

/** the deployment's example queries (EXAMPLE_STUDY_QUERIES): one per non-empty line; unset, cbioportal.org's; "none", none */
export function exampleStudyQueries(config: string | undefined): string[] {
  const raw = config?.trim() ? config : PORTAL_EXAMPLE_STUDY_QUERIES;
  if (raw.trim() === "none") return [];
  return (raw.match(/.+/g) || []).map((s) => s.trim()).filter(Boolean);
}

/** the query's words, quoted phrases kept whole, "-" a token of its own at a word's start (createPhrases) */
function tokens(query: string): string[] {
  const q = query.toLowerCase().trim().split(/\s+/g).join(" ");
  const out: string[] = [];
  let i = 0;
  while (i < q.length) {
    if (q[i] === "\"") {
      const end = q.indexOf("\"", i + 1);
      out.push(end === -1 ? q.slice(i + 1) : q.slice(i + 1, end));
      i = end === -1 ? q.length : end + 1;
    } else if (q[i] === " ") i += 1;
    else if (q[i] === NOT) { out.push(NOT); i += 1; }
    else {
      const sp = q.indexOf(" ", i);
      out.push(sp === -1 ? q.slice(i) : q.slice(i, sp));
      i = sp === -1 ? q.length : sp + 1;
    }
  }
  return out;
}

/** a word's phrase: its text before any ":" (createPhrase, no prefix filter applying) */
const phrase = (t: string): string => t.split(":")[0];

export function parseStudySearch(query: string): SearchClause[] {
  const t = tokens(query);
  const clauses: SearchClause[] = [];
  let i = 0;
  while (i < t.length) {
    if (t[i] === NOT) {
      if (i < t.length - 1) clauses.push({ kind: "not", phrase: phrase(t[i + 1]) });
      i += 2;
      continue;
    }
    const or = t.indexOf("or", i), dash = t.indexOf(NOT, i);
    const and = (end: number) => clauses.push({ kind: "and", phrases: t.slice(i, end).map(phrase) });
    if (or === -1 && dash === -1) { and(t.length); i = t.length; }
    else if (or === -1) { and(dash); i = dash; }
    else if (dash === -1 || or < dash) {
      // a trailing "or" is a word of its clause, not a separator
      if (dash === -1 && or === t.length - 1) and(or + 1); else and(or);
      i = or + 1;
    } else { and(dash); i = dash; }
  }
  return clauses;
}

const has = (p: string, v: string | null | undefined): boolean => !!v && v.toLowerCase().includes(p);
const matches = (p: string, n: SearchNode): boolean => has(p, n.name) || has(p, n.description) || has(p, n.id);

export function matchNode(clauses: SearchClause[], node: SearchNode): { match: boolean; forced: boolean } {
  let match = !clauses.some((c) => c.kind === "and");
  for (const c of clauses) {
    if (c.kind === "not") { if (matches(c.phrase, node)) return { match: false, forced: true }; }
    else if (c.phrases.every((p) => matches(p, node))) match = true;
  }
  return { match, forced: false };
}

export function searchStudies<T extends SearchableStudy>(studies: T[], query: string, groups: { name: string; ids: string[] }[] = []): T[] {
  const clauses = parseStudySearch(query);
  if (!clauses.length) return [...studies];
  return studies.filter((s) => {
    // its ancestors: every type on its OncoTree path (else its cancer type), then the root
    const types = s.typePath?.length ? s.typePath : s.cancerType ? [s.cancerType] : [];
    const items: SearchNode[] = [{ name: s.name, description: s.description, id: s.id },
      ...types.map((name) => ({ name })), ...(types.length ? [{ name: ROOT }] : []),
      ...groups.filter((g) => g.ids.includes(s.id)).map((g) => ({ name: g.name }))];
    let listed = false;
    for (const n of items) {
      const r = matchNode(clauses, n);
      if (!r.match && r.forced) return false;
      listed = listed || r.match;
    }
    return listed;
  });
}
