// The chat sidebar's model (app/_agent/ChatSidebar.tsx) — the one place this app calls a model.
//
// The model reaches the app only through the page's WebMCP tools, exactly as an outside assistant
// does (Claude in Chrome, Claude Desktop): the browser sends the tools the page it is on exposes
// (window.cohortLab.tools), they are declared here WITHOUT an implementation, and each call the
// model makes streams back to the browser, which runs it through window.cohortLab.call and sends
// the result with the next request. This route never touches the database, the engine or the
// document; it holds no tool of its own.
//
// GET says whether this deployment has chat (lib/chat-model.ts: a dev server, or a deployment that
// opts in off Vercel), whether this browser must sign in first, as a deployment requires, and
// whether a reader may bring their own Anthropic key (X-Anthropic-Key), which needs no sign-in and
// works on any deployment because it spends their account. The key is used for the one request:
// never stored, and masked out of every error the route logs or sends back. A request over
// MAX_BODY_BYTES is refused.
import { convertToModelMessages, jsonSchema, streamText, tool, type ToolSet, type UIMessage } from "ai";
import { z } from "zod";
import { connection } from "next/server";
import { chatConfig, chatModel, chatProviderOptions, ownKeyConfig, ownKeyOf, withoutKey, type ChatConfig } from "../../../lib/chat-model.ts";
import { AccessError, loginEnabled, requirePrincipal, userFor } from "../../../lib/auth.ts";

export const maxDuration = 300;
// A request past this is refused (by its declared length before it is read): with a reader's own key the route is open to
// anyone, so what one call can make the server hold is bounded.
const MAX_BODY_BYTES = 4_000_000;

const PageTool = z.object({
  name: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "a tool name is 1–64 letters, digits, _ or -"),
  description: z.string().max(4000),
  input: z.record(z.string(), z.unknown())
});
const ChatRequest = z.object({
  messages: z.array(z.record(z.string(), z.unknown())).min(1).max(400),
  page: z.string().max(100).default("unknown"),
  tools: z.array(PageTool).max(64).default([])
});

const instructions = (page: string, names: string[]) => `You are the research assistant in the chat sidebar of cbio-lab, a cohort-analysis tool built on cBioPortal data.

You act on the site only through the tools the current page exposes: the same WebMCP tools any researcher's assistant uses from outside the page. You cannot see the page except through them. Each page has its own tools; site_pages lists the pages and site_open moves to another one. After site_open the browser loads that page and this conversation continues there with its tools, so carry on with the task once they appear.

Edits are run by the engine before they reach the page. A tool result that is an error means nothing changed: tell the researcher the engine's reason, and do not describe the edit as made. Report counts, percentages and statistics only as a tool returned them, never estimated or remembered. When something cannot be done with the tools here, say so.

Be brief: the sidebar is narrow. Use short paragraphs and lists; use a table only for a few rows.

Current page: ${page}. Its tools: ${names.length ? names.join(", ") : "none"}.`;

/** This deployment's chat, or null: one that needs a sign-in but signs nobody in has none. */
function config(): ChatConfig | null {
  const c = chatConfig();
  return c && (!c.signIn || loginEnabled()) ? c : null;
}

export async function GET(req: Request) {
  await connection();
  let c = null, own = null;
  try { c = config(); } catch { /* reported by POST */ }
  try { own = ownKeyConfig(); } catch { /* reported by POST */ }
  return Response.json({ enabled: !!c, provider: c?.provider ?? null, model: c?.model ?? null,
    signInRequired: !!c?.signIn && !userFor(req), ownKeyModel: own?.model ?? null });
}

export async function POST(req: Request) {
  let c, apiKey: string | null = null;
  try {
    apiKey = ownKeyOf(req.headers);
  } catch (e) {
    return Response.json({ error: String((e as Error)?.message || e) }, { status: 400 });
  }
  try {
    // a reader's own key spends their account, so it needs neither the deployment's chat nor a sign-in
    c = apiKey ? ownKeyConfig() : config();
    if (!c) return Response.json({ error: apiKey ? "this deployment does not accept an API key from a reader" : "this deployment has no chat" }, { status: 404 });
    if (c.signIn) requirePrincipal(req, "use the assistant");
  } catch (e) {
    return Response.json({ error: withoutKey(String((e as Error)?.message || e), apiKey) }, { status: e instanceof AccessError ? e.status : 500 });
  }

  let body;
  try {
    const declared = Number(req.headers.get("content-length"));
    if (declared > MAX_BODY_BYTES) return Response.json({ error: `the request is over ${MAX_BODY_BYTES / 1e6} MB` }, { status: 413 });
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) return Response.json({ error: `the request is over ${MAX_BODY_BYTES / 1e6} MB` }, { status: 413 });
    const r = ChatRequest.safeParse(JSON.parse(text));
    if (!r.success) throw new Error("request body: " + r.error.issues.map((i) => (i.path.length ? i.path.join(".") + ": " : "") + i.message).join("; "));
    body = r.data;
  } catch (e) {
    return Response.json({ error: String((e as Error)?.message || e) }, { status: 400 });
  }

  // declared, not implemented: the browser runs each call (onToolCall in the sidebar)
  const tools: ToolSet = {};
  for (const t of body.tools) tools[t.name] = tool({ description: t.description, inputSchema: jsonSchema(t.input) });

  // every failure from here on is masked before it is logged or sent: the SDK's own handler would log it as it is
  const mask = (e: unknown) => withoutKey(String((e as Error)?.message || e), apiKey);
  let result;
  try {
    result = streamText({
      model: chatModel(c, apiKey),
      system: instructions(body.page, body.tools.map((t) => t.name)),
      messages: await convertToModelMessages(body.messages as unknown as UIMessage[], { ignoreIncompleteToolCalls: true }),
      tools,
      maxOutputTokens: 64000,
      providerOptions: chatProviderOptions(c),
      abortSignal: req.signal,
      onError: ({ error }) => { console.error("chat:", mask(error)); }
    });
  } catch (e) {
    return Response.json({ error: mask(e) }, { status: 400 });
  }
  return result.toUIMessageStreamResponse({
    sendReasoning: true,
    onError: mask
  });
}
