# Browser assistants and the chat sidebar

The tools a page gives an assistant, and the sidebar that is one of their clients. Settings:
[ENVIRONMENT.md](../../docs/ENVIRONMENT.md).

## WebMCP

**WebMCP (`lib/webmcp.ts`)** — every page's tools for the researcher's assistant in the
browser (Claude in the Chrome sidebar): registered with `document.modelContext` and published
as `window.cohortLab`. The analysis page's (`app/lab/agent-tools.ts`) read and edit the
document; edits are run by the engine and reach the page only if accepted.

## The chat sidebar

**The chat sidebar is the app's only model call, and it is just another WebMCP client**
(`app/_agent/ChatSidebar.tsx` in the root layout; `/api/chat`; the provider in
`lib/chat-model.ts`: `CHAT_PROVIDER=anthropic|bedrock`, `CHAT_MODEL`, `CHAT_EFFORT`). **Where it
runs:** a dev server (`next dev`) with `CHAT_PROVIDER` set; a built deployment only with
`CHAT_ON_DEPLOYMENT=1`, never on Vercel (no public URL spends the key), and there only for a
signed-in user — a deployment that signs nobody in has none (providers and credentials:
[`ENVIRONMENT.md`](../../docs/ENVIRONMENT.md)). **A reader's own Anthropic key** (`X-Anthropic-Key`, kept in the
browser's `localStorage`) is the exception to both: it spends their account, so it works anywhere,
Vercel included, unsigned, and goes to Anthropic's API only — it never chooses a provider or URL, and
the server does not store it and masks it out of any error it logs. A request over 4 MB is refused. It must work the app exactly as an outside
assistant (Claude in Chrome, Claude Desktop) does: each request sends the tools the page exposes
(`window.cohortLab.tools`), the route declares them **without implementations**, and every call
runs in the browser through `window.cohortLab.call`. **Never give it a private way in** — no
tools in the route, no reading page state or calling the engine or an API directly. A capability
it lacks is a new WebMCP tool, which every assistant then gets. Opening a page reloads it, so the conversation lives in
`sessionStorage` and resumes on the new page's tools. No other route calls a model.
