// Planted bugs: the Study View's hand-over to the query page, read from localStorage as the
// portal's QueryStore reads it (lib/legacy-submission.ts; issue #518). How they are planted and
// run: scripts/check-mutants.ts.
import type { GuardCommands, Mutant } from "../types.ts";

export const guards: GuardCommands = {};

export const mutants: Mutant[] = [
  { id: "handover-null-kept", layer: "counts", guard: "unit", file: "lib/legacy-submission.ts",
    effect: "The Study View's \"null\" entries in cancer_study_list are taken as a study named null.",
    find: "id !== \"null\" && STUDY_ID.test(id)", replace: "STUDY_ID.test(id)" },
  { id: "handover-duplicates-kept", layer: "counts", guard: "unit", file: "lib/legacy-submission.ts",
    effect: "A study listed twice is selected twice.",
    find: "const studies = [...new Set(list.map((id) => id.trim()).filter((id) => id !== \"null\" && STUDY_ID.test(id)))];",
    replace: "const studies = list.map((id) => id.trim()).filter((id) => id !== \"null\" && STUDY_ID.test(id));" },
  { id: "handover-numeric-custom-missed", layer: "counts", guard: "unit", file: "lib/legacy-submission.ts",
    effect: "A case_set_id of -1 sent as a number is not read as the user-defined list, so the Study View's filtered samples are lost.",
    find: "String(s.case_set_id) === CUSTOM_CASE_LIST", replace: "s.case_set_id === CUSTOM_CASE_LIST" },
  { id: "handover-any-case-set", layer: "counts", guard: "unit", file: "lib/legacy-submission.ts",
    effect: "case_ids are taken as a user-defined list whatever the case set, though the portal reads them only with -1.",
    find: "ids && String(s.case_set_id) === CUSTOM_CASE_LIST ?", replace: "ids ?" },
  { id: "handover-plus-kept", layer: "counts", guard: "unit", file: "lib/legacy-submission.ts",
    effect: "The samples stay joined by + on one line, so the form reads them as one unknown id.",
    find: "caseIds: ids.replace(/\\+/g, \"\\n\")", replace: "caseIds: ids" },
  { id: "handover-throws", layer: "counts", guard: "unit", file: "lib/legacy-submission.ts",
    effect: "A hand-over that is not JSON throws instead of being said, and the homepage fails.",
    find: "try { o = JSON.parse(raw); }\n  catch (e) { return { error: UNREADABLE + \": \" + (e instanceof Error ? e.message : String(e)) }; }",
    replace: "o = JSON.parse(raw);" },
  { id: "handover-not-object", layer: "counts", guard: "unit", file: "lib/legacy-submission.ts",
    effect: "A hand-over that is JSON but not an object (null, a number, a list) is read as an empty one, so nothing is said.",
    find: "if (!o || typeof o !== \"object\" || Array.isArray(o)) return { error: UNREADABLE + \": it is not an object\" };",
    replace: "if (!o || typeof o !== \"object\") return { studies: [] };" },
];
