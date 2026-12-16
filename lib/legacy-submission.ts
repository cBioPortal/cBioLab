// The Study View's hand-over to the query page (issue #518, plan item 14). cBioPortal's Study View
// sends a query too long for a link through localStorage: its Query button writes
// `legacyStudySubmission` (StudyViewUtils.submitToPage) and opens the homepage, whose QueryStore
// reads the key once, removes it, and selects the studies and, for a filtered selection, a
// user-defined case list by sample (QueryStore.initialize, setParamsFromLocalStorage). When
// cBioLab's homepage serves that domain's `/`, it reads the same key the same way.

export const LEGACY_SUBMISSION_KEY = "legacyStudySubmission";

/** the portal's id of a user-defined case list (CUSTOM_CASE_LIST_ID), compared loosely as it does */
const CUSTOM_CASE_LIST = "-1";
/** a study id as the homepage reads one from its address */
const STUDY_ID = /^[A-Za-z0-9._-]+$/;
const UNREADABLE = "The query handed over by the Study View could not be read";

export interface LegacySubmission {
  /** the studies to add to the selection, in order */
  studies: string[];
  /** a user-defined case list by sample, one "study:sample" per line, when the Study View sent one */
  caseIds?: string;
}

/** what the Study View handed over: null when nothing was (raw null or ""); `error` when it cannot be read */
export function readLegacySubmission(raw: string | null): LegacySubmission | { error: string } | null {
  if (!raw) return null;
  let o: unknown;
  try { o = JSON.parse(raw); }
  catch (e) { return { error: UNREADABLE + ": " + (e instanceof Error ? e.message : String(e)) }; }
  if (!o || typeof o !== "object" || Array.isArray(o)) return { error: UNREADABLE + ": it is not an object" };
  const s = o as Record<string, unknown>;
  if (s.cancer_study_list != null && typeof s.cancer_study_list !== "string") return { error: UNREADABLE + ": its cancer_study_list is not text" };
  const list = typeof s.cancer_study_list === "string" ? s.cancer_study_list.split(",") : [];
  const studies = [...new Set(list.map((id) => id.trim()).filter((id) => id !== "null" && STUDY_ID.test(id)))];
  const ids = typeof s.case_ids === "string" ? s.case_ids : "";
  return ids && String(s.case_set_id) === CUSTOM_CASE_LIST ? { studies, caseIds: ids.replace(/\+/g, "\n") } : { studies };
}
