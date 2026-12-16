"use client";
// THE app's header, the same on every page: the name (home), which page this is, the same links in
// the same order, a page's own tools (its assistant menu), "Copy link" on a page that keeps its state
// in its URL, "Saved work", "Clear cache", the light/dark switch and the sign-in. "Saved work"
// opens the saved-work manager over the page (app/_saved); its link is the same manager as a page.
// On the homepage it is cBioPortal's header instead (`portal`): its logo and its links
// (lib/portal-frame.ts), the sign-in, and none of cBioLab's own tools — no Saved work, Clear cache or
// light/dark switch, and the page held light in the portal's look — but a local instance's "import
// data", and ?saved= still opening the saved-work manager.
import { useEffect, useState } from "react";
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
import { portalNav } from "../../lib/portal-frame.ts";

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

/** cBioPortal's own header (PortalHeader.tsx): its logo, home here, and its links, on the portal */
function PortalHeader({ base }: { base: string }) {
  // what it keeps of cBioLab's header: ?saved=<tab> opening the saved-work manager, and a local
  // instance's way to import its studies (on an empty one, the only way to any)
  useOpenSavedFromUrl();
  const local = usePublicEnv().CBIOLAB_LOCAL === "1";
  // while it shows, the page wears the portal's look (data-look, app/globals.css) and is held light, as
  // the portal has no dark scheme; the reader's stored choice is untouched
  useEffect(() => {
    const html = document.documentElement, was = html.getAttribute("data-theme");
    html.setAttribute("data-theme", "light");
    html.setAttribute("data-look", "portal");
    return () => { if (was) html.setAttribute("data-theme", was); else html.removeAttribute("data-theme"); html.removeAttribute("data-look"); };
  }, []);
  return (
    <header className="portal-header">
      <h1 className="m-0 mr-2 shrink-0"><a href="/" aria-label="cBioPortal for Cancer Genomics, home">
        <img src="/cbioportal_logo.png" alt="cBioPortal for Cancer Genomics" width={159} height={36} className="block h-9 w-auto" />
      </a></h1>
      <nav aria-label="cBioPortal" className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1">
        {portalNav(base).map((l) => <a key={l.label} className="toplink" href={l.href}>{l.label}</a>)}
      </nav>
      {local && <a className="toplink" href="/import">import data</a>}
      <LoginButton />
    </header>
  );
}

export function SiteHeader({ page, current, onLink, portal, children }: {
  /** which page this is, beside the name */
  page: string;
  /** the link this page is, marked as the current one */
  current?: SiteLink | "saved";
  /** a page that can open a link in place (the lab's own tabs) does, and says so by returning true */
  onLink?: (link: SiteLink) => boolean;
  /** the page's own tools, before the sign-in */
  children?: React.ReactNode;
  /** cBioPortal's header instead, its links on the portal at this address (lib/portal-frame.ts portalBase) */
  portal?: string;
}) {
  if (portal) return <PortalHeader base={portal} />;
  return <AppHeader page={page} current={current} onLink={onLink}>{children}</AppHeader>;
}

function AppHeader({ page, current, onLink, children }: { page: string; current?: SiteLink | "saved"; onLink?: (link: SiteLink) => boolean; children?: React.ReactNode }) {
  const saved = useSaved();
  useOpenSavedFromUrl();
  // a local instance (npm run local) imports its own studies
  const local = usePublicEnv().CBIOLAB_LOCAL === "1";
  // a page that keeps its state in its URL (app/_links/link-gate.tsx) always offers a short link to it
  const linked = useLinkedPage();
  return (
    <header>
      <h1><a href="/" className="text-foreground no-underline">cbio-lab</a></h1>
      <span className="sub" data-tip={page}>{page}</span>
      {LINKS.map(([key, href, label]) => (
        <a key={key} className="toplink" href={href} aria-current={key === current ? "page" : undefined}
          onClick={(e) => { if (plainClick(e) && onLink?.(key)) e.preventDefault(); }}>{label}</a>
      ))}
      {local && <a className="toplink" href="/import" aria-current={current === "import" ? "page" : undefined}>import data</a>}
      {children}
      {linked && <CopyLinkButton />}
      <Button asChild variant="outline" size="sm" className={cn(TB, "savedbtn")} aria-current={current === "saved" ? "page" : undefined}>
        <a href="/saved" data-tip="your saved cohorts, analyses, uploads, groups and gene lists"
          onClick={(e) => { if (plainClick(e) && current !== "saved") { e.preventDefault(); saved.open("cohorts"); } }}><Bookmark />Saved work</a>
      </Button>
      <ClearCacheButton />
      <ThemeToggle />
      <LoginButton />
    </header>
  );
}
