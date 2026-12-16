// The study chooser's count line, as cBioPortal's query page writes it: "N studies available (M
// samples)" before anything is selected, "N study/studies selected (M samples)" after
// (cbioportal-frontend StudySelectorStats.tsx; the counts are QueryStore's
// sampleCountForAllStudies / sampleCountForSelectedStudies, a sum of each study's allSampleCount over
// the *selectable* studies — a selected id the list does not hold counts for nothing). The sum is
// not deduplicated: a sample in two studies counts twice, which the chooser's tooltip says
// (CLAUDE.md, invariant 3). The lab's own Explore counts patients instead, by the same rule.

export type CountUnit = "samples" | "patients";

/** a study as the count reads it */
export interface Countable { id: string; samples: number; patients: number }

export interface SelectionStatsText {
  /** studies counted: the selected ones the list holds, else every study listed */
  studies: number;
  /** "study" for exactly one selected study, else "studies" (also for one study available, as the portal writes it) */
  noun: "study" | "studies";
  verb: "selected" | "available";
  /** the sum of the counted studies' samples (or patients) */
  count: number;
  unit: CountUnit;
}

export function selectionStats(list: Countable[], selected: string[], unit: CountUnit): SelectionStatsText {
  const byId = new Map(list.map((s) => [s.id, s] as const));
  const picked = [...new Set(selected)].map((id) => byId.get(id)).filter((s): s is Countable => !!s);
  const counted = picked.length ? picked : list;
  const count = counted.reduce((n, s) => n + (s[unit] || 0), 0);
  return picked.length
    ? { studies: picked.length, noun: picked.length === 1 ? "study" : "studies", verb: "selected", count, unit }
    : { studies: list.length, noun: "studies", verb: "available", count, unit };
}
