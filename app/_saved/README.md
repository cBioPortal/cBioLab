# The saved-work manager

Where everything a reader keeps is listed and managed. The stores and sharing rules behind it are in
[STORE.md](../../docs/STORE.md).

## The manager

**The saved-work manager** (`app/_saved/`): everything the reader keeps — Cohorts, Analyses,
Id lists, Custom data, Groups, Gene lists — one tab each, as a dialog any page opens on the tab the moment
calls for (`useSaved().open("groups")`, or `?saved=groups` in any page's link) and as the page
`/saved?tab=…` (`/groups` and the lab's old `?tab=cohorts` land on it). It is the only place saved
things are listed and managed. Opening something from it acts on the page it was opened over when
that page registers how (`useSavedActions`: the lab opens an analysis in place); anywhere else it
is a link into the lab (`?doc=`, or `?shared=<id>` for someone else's analysis). A saved cohort's
Actions menu (`cohort-menu.tsx`) renames it, adds a note, splits it (stored on the cohort, so every
analysis it joins has the split), duplicates and deletes it, and edits its filters in Explore
opened over the page (`?editCohort=<id>` from elsewhere), which saves back over it keeping its
name, note and splits. The query cache and the manager's provider wrap every page (`app/layout.tsx`).
