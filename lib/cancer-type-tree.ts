// The study list as cBioPortal's query page draws it (CancerStudyTreeData, StudyListLogic,
// StudyList, CancerStudySelector's CancerTypeList): the OncoTree hierarchy under the root type
// "tissue" (named "All"). The root's children are the deployment's priority groups, in its order,
// then the top-level types, sorted by name as lodash's sortBy sorts strings (code units). A type
// above the tree's depth limit (skin_query_max_tree_depth, 3) lists its own studies, then its child
// types; a type at the limit lists every study under it, flat. A type with no shown study under it
// is not drawn. The side list is the root's children, each with its count of shown studies; a click
// picks one, a Ctrl-click adds or removes one (QueryStore.selectCancerType). A study whose type has
// no path here goes under "Other".

export const TYPE_ROOT = "tissue";
export const MAX_TREE_DEPTH = 3;
const OTHER = "Other";

export interface Treeable { id: string; name: string; typePath?: string[]; cancerType?: string }
export interface TypeNode<T> {
  name: string; key: string; depth: number; priority: boolean;
  /** the studies drawn directly under its heading */
  studies: T[];
  /** its child type headings */
  children: TypeNode<T>[];
  /** every shown study under it, each once, sorted by name (a priority group: its studies in config order) */
  all: T[];
}

/** a type's names from its top-level type down to itself: parents followed until TYPE_ROOT, a type the map lacks, or a type already seen */
export function typePath(id: string, types: Map<string, { name: string; parent: string }>): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (let at = id; at !== TYPE_ROOT && !seen.has(at);) {
    const t = types.get(at);
    if (!t) break;
    seen.add(at);
    names.unshift(t.name);
    at = t.parent;
  }
  return names;
}

const byName = <T extends { name: string }>(a: T, b: T): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
/** a study's path; without one, its cancer type alone, or "Other" */
const pathOf = (s: Treeable): string[] => (s.typePath?.length ? s.typePath : [s.cancerType || OTHER]);

interface Trie<T> { name: string; key: string; own: T[]; kids: Map<string, Trie<T>> }

function toNode<T extends Treeable>(t: Trie<T>, depth: number, maxDepth: number): TypeNode<T> {
  const kids = [...t.kids.values()].sort(byName);
  const all = (n: Trie<T>): T[] => [...n.own, ...[...n.kids.values()].flatMap(all)];
  const under = all(t).sort(byName);
  if (depth >= maxDepth) return { name: t.name, key: t.key, depth, priority: false, studies: under, children: [], all: under };
  return { name: t.name, key: t.key, depth, priority: false, studies: [...t.own].sort(byName), children: kids.map((k) => toNode(k, depth + 1, maxDepth)), all: under };
}

export function studyTree<T extends Treeable>(shown: T[], priority: { name: string; ids: string[] }[], opts: { only?: string[]; maxDepth?: number } = {}): TypeNode<T>[] {
  const maxDepth = opts.maxDepth ?? MAX_TREE_DEPTH;
  const byId = new Map(shown.map((s) => [s.id, s] as const));
  const groups: TypeNode<T>[] = priority.map((p) => {
    const studies = p.ids.map((id) => byId.get(id)).filter((s): s is T => !!s);
    return { name: p.name, key: "p:" + p.name, depth: 1, priority: true, studies, children: [], all: studies };
  }).filter((g) => g.studies.length > 0);
  const root: Trie<T> = { name: "", key: "t:", own: [], kids: new Map() };
  for (const s of shown) {
    let at = root;
    for (const name of pathOf(s)) {
      let next = at.kids.get(name);
      if (!next) { next = { name, key: at.key + "/" + name, own: [], kids: new Map() }; at.kids.set(name, next); }
      at = next;
    }
    at.own.push(s);
  }
  const types = [...root.kids.values()].sort(byName).map((t) => toNode(t, 1, maxDepth));
  const nodes = [...groups, ...types];
  return opts.only?.length ? nodes.filter((n) => opts.only!.includes(n.name)) : nodes;
}

/** the side list (the portal's CancerTypeList): the root's children in tree order, each with its count of shown studies
 *  and whether it holds a selected study (`selected`: study ids) */
export function typeNav<T extends Treeable>(shown: T[], priority: { name: string; ids: string[] }[], selected: string[] = []): { name: string; priority: boolean; count: number; holds: boolean }[] {
  return studyTree(shown, priority, { maxDepth: 1 }).map((n) => ({ name: n.name, priority: n.priority, count: n.all.length, holds: n.all.some((x) => selected.includes(x.id)) }));
}

export function pickTypes(current: string[], clicked: string, multi: boolean): string[] {
  if (multi) return current.includes(clicked) ? current.filter((t) => t !== clicked) : [...current, clicked];
  return current.length === 1 && current[0] === clicked ? [] : [clicked];
}
