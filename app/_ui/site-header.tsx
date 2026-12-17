"use client";
// THE app's header, the same on every page: cBioPortal's own (#518 design review, PortalHeader.tsx) —
// its logo (home here) and its links on the portal at PORTAL_URL (lib/portal-frame.ts) — then a page's
// own tools (its assistant menu). cBioLab's own tools (a local instance's "import data", "Copy link"
// on a page that keeps its state in its URL, the light/dark switch and the sign-in) and its own pages
// (examples, reproductions, campaigns, verification, rationale, with "Saved work" and "Clear cache"
// on a line of their own under the portal's links, with which page this is) show only with labs on
// (lib/labs.ts: ?labs=on, remembered in this browser). With labs off the page follows the system's
// light or dark. "Saved work" opens the saved-work manager over the page
// (app/_saved), and ?saved=<tab> opens it on any page.
import { useState } from "react";
import { Bookmark, Loader2, RotateCcw } from "lucide-react";
import LoginButton from "../lab/login-button.tsx";
import { Button } from "./button";
import { TB } from "./toolbar.ts";
import { cn } from "../../lib/cn";
import { useOpenSavedFromUrl, useSaved } from "../_saved/saved-context.tsx";
import { usePublicEnv } from "../_env/public-env-context.tsx";
import { ThemeToggle } from "./theme-toggle.tsx";
import { useLinkedPage } from "../_links/use-link.ts";
import { CopyLinkButton } from "../_links/copy-link.tsx";
import { portalBase, portalNav } from "../../lib/portal-frame.ts";
import { useLabs } from "./use-labs.ts";

const LINKS = [
  ["studies", "/", "studies"],
  ["examples", "/lab?tab=examples", "examples"],
  ["reproductions", "/reproductions", "paper reproductions"],
  ["campaigns", "/campaign", "hypothesis campaigns"],
  ["verification", "/verification", "how we verify"],
  ["rationale", "/rationale", "rationale"],
] as const;
export type SiteLink = typeof LINKS[number][0] | "import";

const plainClick = (e: React.MouseEvent) => !e.metaKey && !e.ctrlKey && !e.shiftKey;

/** Clears the result cache for the whole deployment (POST /api/cache), for anyone, then reloads the page. */
function ClearCacheButton() {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const clear = async () => {
    if (!confirm("Clear the result cache for the whole deployment? Every analysis, Explore page and study list is computed again on its next request.")) return;
    setBusy(true); setFailed(null);
    try {
      const r = await fetch("/api/cache", { method: "POST" });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error || "HTTP " + r.status);
      location.reload();
    } catch (e) {
      setFailed(String((e as Error)?.message || e));
      setBusy(false);
    }
  };
  return (
    <Button variant="outline" size="sm" className={TB} onClick={() => void clear()} disabled={busy}
      data-tip={failed ? "the cache was not cleared: " + failed : "clear every cached result, on every server, and reload this page"}>
      {busy ? <Loader2 className="animate-spin" /> : <RotateCcw />}{failed ? "Clear cache — failed" : "Clear cache"}
    </Button>
  );
}

export function SiteHeader({ page, current, onLink, children }: {
  /** which page this is (shown with labs on, beside cBioLab's links) */
  page: string;
  /** the link this page is, marked as the current one */
  current?: SiteLink | "saved";
  /** a page that can open a link in place (the lab's own tabs) does, and says so by returning true */
  onLink?: (link: SiteLink) => boolean;
  /** the page's own tools, before the sign-in */
  children?: React.ReactNode;
}) {
  const saved = useSaved();
  useOpenSavedFromUrl();
  const env = usePublicEnv();
  const { base } = portalBase(env.PORTAL_URL);
  // a local instance (npm run local) imports its own studies (on an empty one, the only way to any)
  const local = env.CBIOLAB_LOCAL === "1";
  // a page that keeps its state in its URL (app/_links/link-gate.tsx) always offers a short link to it
  const linked = useLinkedPage();
  const labs = useLabs();
  return (
    <header className="portal-header" data-labs={labs ? "on" : undefined}>
      <h1 className="m-0 mr-2 shrink-0"><a href="/" aria-label="cBioPortal for Cancer Genomics, home">
        <img src="/cbioportal_logo.png" alt="cBioPortal for Cancer Genomics" width={159} height={36} className="block h-9 w-auto" />
      </a></h1>
      <nav aria-label="cBioPortal" className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1">
        {portalNav(base).map((l) => <a key={l.label} className="toplink" href={l.href}>{l.label}</a>)}
      </nav>
      {labs && local && <a className="toplink" href="/import" aria-current={current === "import" ? "page" : undefined}>import data</a>}
      {children}
      {/* cBioLab's own tools: short links, the light/dark choice (without it the page follows the system) and the sign-in */}
      {labs && linked && <CopyLinkButton />}
      {labs && <ThemeToggle />}
      {labs && <LoginButton />}
      {labs && (
        <nav aria-label="cBioLab" className="labs-nav flex basis-full flex-wrap items-center gap-x-4 gap-y-1 border-t pt-2">
          <span className="text-md font-semibold">cBioLab</span>
          <span className="sub" data-tip={page}>{page}</span>
          {LINKS.map(([key, href, label]) => (
            <a key={key} className="toplink" href={href} aria-current={key === current ? "page" : undefined}
              onClick={(e) => { if (plainClick(e) && onLink?.(key)) e.preventDefault(); }}>{label}</a>
          ))}
          <Button asChild variant="outline" size="sm" className={cn(TB, "savedbtn")} aria-current={current === "saved" ? "page" : undefined}>
            <a href="/saved" data-tip="your saved cohorts, analyses, uploads, groups and gene lists"
              onClick={(e) => { if (plainClick(e) && current !== "saved") { e.preventDefault(); saved.open("cohorts"); } }}><Bookmark />Saved work</a>
          </Button>
          <ClearCacheButton />
        </nav>
      )}
    </header>
  );
}
