// The labs switch (#518 design review): every page wears cBioPortal's header, and cBioLab's own
// pages (examples, reproductions, campaigns, verification, rationale) and tools (Saved work, Clear
// cache) join it only with labs on. ?labs=on turns it on and ?labs=off off; the choice is this
// browser's, remembered in localStorage (a per-viewer convenience, like the light/dark choice,
// never in a document or a link). Off by default, so a reader of the portal sees the portal's header.

export const LABS_KEY = "cbiolab-labs";

/** ?labs=… as asked: true (on), false (off), or null (not asked, or not a word it knows) */
export function labsParam(value: string | null | undefined): boolean | null {
  const v = (value ?? "").trim().toLowerCase();
  if (["on", "1", "true", "yes"].includes(v)) return true;
  if (["off", "0", "false", "no"].includes(v)) return false;
  return null;
}

/** the stored choice read back: on only when it says so */
export const labsStored = (value: string | null | undefined): boolean => value === "on";
