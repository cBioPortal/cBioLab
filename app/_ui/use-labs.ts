"use client";
// The labs switch in the browser (lib/labs.ts): ?labs=on|off is stored, then dropped from the
// address as ?saved= is; another tab's choice follows. Off until the page has read the stored choice.
// The light/dark choice follows it (theme-toggle.tsx): its switch shows only with labs on.
import { useEffect, useState } from "react";
import { LABS_KEY, labsParam, labsStored } from "../../lib/labs.ts";
import { followStoredScheme } from "./theme-toggle.tsx";

export function useLabs(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const set = (v: boolean) => { setOn(v); followStoredScheme(v); };
    const u = new URL(location.href), asked = labsParam(u.searchParams.get("labs"));
    try {
      if (asked !== null) localStorage.setItem(LABS_KEY, asked ? "on" : "off");
      set(labsStored(localStorage.getItem(LABS_KEY)));
    } catch { set(asked === true); }   // no storage (a private window may refuse it): this page only
    if (u.searchParams.has("labs")) {
      u.searchParams.delete("labs");
      history.replaceState(history.state, "", u.pathname + u.search + u.hash);
    }
    const storage = (e: StorageEvent) => { if (e.key === LABS_KEY) set(labsStored(e.newValue)); };
    window.addEventListener("storage", storage);
    return () => window.removeEventListener("storage", storage);
  }, []);
  return on;
}
