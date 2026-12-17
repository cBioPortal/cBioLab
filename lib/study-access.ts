// The aggregate-only studies this request's reader may read at patient level, because a group they are
// in was granted them (lib/study-access-store.ts). Set for one request by withReaderAccess, and read in
// one place, isAggregateOnly (lib/aggregate-only.ts), which every rule and resolver decides by.
//
// Nothing is granted where nothing was set: a route that does not ask for its reader's access, the MCP
// server, the federation API and a cached function's body all answer as they do to anyone.
//
// Pure apart from the AsyncLocalStorage: no I/O, safe to import from lib/aggregate-only.ts.
import { AsyncLocalStorage } from "node:async_hooks";

const store = new AsyncLocalStorage<ReadonlySet<string> | "unread">();
const open = (): ReadonlySet<string> | null => { const s = store.getStore(); return s && s !== "unread" ? s : null; };

/** Run `fn` with these studies open to its reader. */
export const withGrantedStudies = <T>(studies: Iterable<string>, fn: () => T): T => store.run(new Set(studies), fn);

/** Run `fn` for a reader whose grants could not be read: none apply, and an answer that lists them says so. */
export const withUnreadGrants = <T>(fn: () => T): T => store.run("unread", fn);
export const grantsUnread = (): boolean => store.getStore() === "unread";

export const isGranted = (study: string): boolean => open()?.has(study) ?? false;
export const grantedHere = (): string[] => [...(open() ?? [])];
/** An answer under a grant is its reader's alone: the shared result cache neither keeps nor serves it. */
export const hasGrants = (): boolean => !!open()?.size;
