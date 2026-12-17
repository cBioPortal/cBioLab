// A page's assistant reads what its reader sees, and may pass it to a model outside this deployment. A
// study the reader has at patient level only by a group's grant (lib/study-access-store.ts) is not an
// assistant's to read, as it is not the MCP server's: while the page, the call or its effect names such
// a study, the page's tools refuse.
import type { AgentTool } from "./webmcp.ts";
import { namedIn } from "./study-access-names.ts";

/** names every study, or every example's, whatever the page shows */
const SAYS_NO_PATIENT = new Set(["list_studies", "list_examples", "dsl_reference", "site_pages", "site_open", "open_tab"]);

/**
 * `tools`, each refusing where a granted study is in play. `granted` answers the reader's granted
 * studies, and a failure to answer refuses; `page` is what the page is about now: its document, its
 * selected studies, those of the results it still shows, and the default study where a document names none.
 */
export function withoutGrantedStudies(tools: AgentTool[], granted: () => Promise<string[]>, page: (granted: string[]) => unknown): AgentTool[] {
  const refuse = (found: string[]) => {
    if (found.length) throw new Error(found.join(", ") + (found.length === 1 ? " is" : " are") + " open to this reader by their group's access, which assistants do not share. " +
      "Ask the reader to work with it themselves, or open a page without it.");
  };
  return tools.map((t) => SAYS_NO_PATIENT.has(t.name) ? t : { ...t, run: async (args) => {
    const ids = await granted();
    if (!ids.length) return t.run(args);
    refuse(namedIn([page(ids), args], ids));
    let out: unknown, failed: { e: unknown } | null = null;
    try { out = await t.run(args); } catch (e) { failed = { e }; out = String((e as Error)?.message || e); }
    // what the call opened, or a saved item it read, may be of such a study; an error's text is read too
    refuse(namedIn([page(ids), out], ids));
    if (failed) throw failed.e;
    return out;
  } });
}

let asked: Promise<string[]> | null = null;
/** The reader's granted studies, from the study list: asked on every call, since one may be granted while the page is open. */
export function readersGrants(studies: () => Promise<Response>): Promise<string[]> {
  return asked ??= studies().then(async (r) => {
    if (!r.ok) throw new Error("the study list could not be read, so what an assistant may see is unknown");
    const { studies: rows, grantsUnread } = await r.json() as { studies: { id: string; access?: { granted?: true } }[]; grantsUnread?: true };
    if (grantsUnread) throw new Error("this reader's study grants could not be read, so what an assistant may see is unknown");
    return rows.filter((s) => s.access?.granted).map((s) => s.id);
  }).finally(() => { asked = null; });
}
