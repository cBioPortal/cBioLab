"use client";
// The chat sidebar: an assistant docked beside every page, with the model behind /api/chat.
//
// It works the page exactly as an outside assistant does — through the page's WebMCP tools as
// lib/webmcp.ts publishes them (window.cohortLab): each request sends the tools the page exposes
// at that moment, and each call the model makes runs here through window.cohortLab.call, so an
// edit goes through the same engine validation and reaches the page only if accepted. It has no
// other way in: no page state, no private API.
//
// Opening another page (site_open, or the researcher clicking a link) reloads the page, so the
// conversation and whether the panel is open live in sessionStorage; a conversation whose last
// step was a tool call carries on once the new page's tools are up.
//
// A reader may bring their own Anthropic API key (the key button). It lives in this browser's
// localStorage until removed, goes to /api/chat only as the X-Anthropic-Key header of each request,
// and is never part of the conversation, the document or a link. With one, the sidebar works on any
// deployment, whether or not the deployment has a model of its own.
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, lastAssistantMessageIsCompleteWithToolCalls, type UIMessage } from "ai";
import { ArchiveIcon, ArchiveRestoreIcon, ArrowLeftIcon, ArrowUpIcon, CheckIcon, HistoryIcon, KeyRoundIcon, MessageSquareIcon, PencilIcon, RotateCcwIcon, SquareIcon, SquarePenIcon, XIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/app/_ui/button";
import { Input } from "@/app/_ui/input";
import { KEY_SHAPE } from "@/lib/chat-key";
import { Textarea } from "@/app/_ui/textarea";
import { Conversation, ConversationContent, ConversationScrollButton } from "@/app/_ui/ai/conversation";
import { Message, MessageContent, MessageResponse } from "@/app/_ui/ai/message";
import { Reasoning } from "@/app/_ui/ai/reasoning";
import { ASK_EVENT, KEY, chatInfo, savedKey, saveKey, type AskDetail, type ChatInfo } from "./ask.ts";
import {
  HISTORY_KEY, MAX_CONVERSATIONS, MAX_MESSAGES, loadHistory, renamed, saveHistory, setArchived, textOnly, toMessages, unchanged, withConversation,
  type Conversation as SavedChat
} from "@/lib/chat-history";
import { Tool, ToolContent, ToolHeader, ToolInput, ToolOutput, type ToolPart } from "@/app/_ui/ai/tool";

const STORE = "cohortlab.chat";
const OPEN = "cohortlab.chat.open";
const CONV = "cohortlab.chat.id";

interface PageApi { page: string; tools: { name: string; description: string; input: object }[]; call: (name: string, args: object) => Promise<unknown> }

const pageApi = (): PageApi | null => (window as unknown as { cohortLab?: PageApi }).cohortLab ?? null;
const asText = (x: unknown) => typeof x === "string" ? x : JSON.stringify(x, null, 2);
const message = (e: unknown) => String((e as Error)?.message || e);

function stored<T>(key: string, fallback: T): T {
  try { const v = sessionStorage.getItem(key); return v ? JSON.parse(v) as T : fallback; }
  catch { return fallback; }
}
function store(key: string, v: unknown) {
  try { if (v === null) sessionStorage.removeItem(key); else sessionStorage.setItem(key, JSON.stringify(v)); }
  catch { /* full or blocked: the conversation just won't survive a page load */ }
}

const masked = (k: string) => "sk-ant-…" + k.slice(-4);

/** the history lives in localStorage (it outlives the tab); null where the browser blocks it */
const local = (): Storage | null => { try { return window.localStorage; } catch { return null; } };
const newId = () => (globalThis.crypto?.randomUUID?.() ?? String(Date.now()) + Math.random().toString(36).slice(2));
type Meta = { tools?: string[]; earlier?: string } | undefined;

/** The page's tools, waiting briefly for a page that registers them after it mounts. */
async function waitForPage(ms = 10000): Promise<PageApi | null> {
  const t0 = Date.now();
  while (!pageApi() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 100));
  return pageApi();
}

export function ChatSidebar() {
  const [info, setInfo] = useState<ChatInfo | null>(null);
  useEffect(() => {
    void chatInfo().then(setInfo);
  }, []);
  if (!info || (!info.enabled && !info.ownKeyModel)) return null;
  return <ChatPanel info={info} />;
}

/** The key's own form: it owns the draft, so typing does not re-render the conversation. */
function KeyForm({ current, serverChat, model, onSave, onRemove, onClose }: {
  current: string | null; serverChat: boolean; model: string | null;
  onSave: (k: string) => void; onRemove: () => void; onClose: (() => void) | null;
}) {
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const save = () => {
    const k = draft.trim();
    if (!KEY_SHAPE.test(k)) { setProblem("That is not an Anthropic API key: it starts with sk-ant- and has no spaces."); return; }
    try { onSave(k); setDraft(""); setProblem(null); } catch (e) { setProblem(message(e)); }
  };
  return (
    <form className="shrink-0 space-y-2 border-b bg-muted/40 p-2.5 text-sm" onSubmit={(e) => { e.preventDefault(); save(); }}>
      {current
        ? <p>Using your Anthropic key <code className="text-xs">{masked(current)}</code>{model ? <> with {model}</> : null}.</p>
        : <p>{serverChat ? "Use your own Anthropic API key instead of this site's." : "This site has no model of its own. Add your Anthropic API key to use the assistant."}</p>}
      <p className="text-xs text-muted-foreground">The key stays in this browser until you remove it and is sent over the connection with each message, only to reach Anthropic. This site does not store it. Messages and what the tools return are processed under your Anthropic account.</p>
      <div className="flex gap-1.5">
        <Input type="password" autoComplete="off" spellCheck={false} aria-label="Anthropic API key" placeholder={current ? "Replace the key" : "sk-ant-…"}
          value={draft} aria-invalid={!!problem} onChange={(e) => { setDraft(e.target.value); setProblem(null); }} />
        <Button type="submit" size="sm" disabled={!draft.trim()} data-tip={draft.trim() ? undefined : "Paste a key first"}>Save</Button>
      </div>
      {problem && <p className="text-xs text-destructive" role="alert">{problem}</p>}
      <div className="flex gap-1.5">
        {current && <Button type="button" variant="outline" size="xs" onClick={onRemove}>Remove key</Button>}
        {onClose && <Button type="button" variant="ghost" size="xs" onClick={onClose}>Close</Button>}
      </div>
    </form>
  );
}

function ChatPanel({ info }: { info: ChatInfo }) {
  // a key saved here is used only where the deployment still accepts one (CHAT_USER_KEY=0 turns that off)
  const [savedOwnKey, setOwnKey] = useState<string | null>(savedKey);
  const ownKey = info.ownKeyModel ? savedOwnKey : null;
  // another tab saving or removing the key reaches this one, so neither sends a key the reader dropped
  useEffect(() => {
    const onStorage = (e: StorageEvent) => { if (e.key === KEY || e.key === null) setOwnKey(savedKey()); };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  const keyRef = useRef(ownKey);
  keyRef.current = ownKey;
  const [keyOpen, setKeyOpen] = useState(false);
  const [open, setOpenState] = useState<boolean>(() => stored(OPEN, false));
  const setOpen = (v: boolean) => { setOpenState(v); store(OPEN, v); };
  const [input, setInput] = useState("");
  // the conversation on screen, and the history of those left behind (lib/chat-history.ts)
  const [convId, setConvId] = useState<string>(() => stored<string | null>(CONV, null) ?? newId());
  const [history, setHistory] = useState<SavedChat[]>(() => loadHistory(local()));
  const [historyNote, setHistoryNote] = useState<{ archived: number; failed: boolean }>({ archived: 0, failed: false });
  const [showHistory, setShowHistory] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // the history as this tab last wrote or read it: what `commit` changes, whatever render a click came from
  const historyRef = useRef(history);
  const initial = useMemo(() => stored<UIMessage[]>(STORE, []), []);

  const transport = useMemo(() => new DefaultChatTransport({
    api: "/api/chat",
    prepareSendMessagesRequest: ({ messages }) => {
      const p = pageApi();
      return {
        body: { messages, page: p?.page ?? location.pathname, tools: p?.tools ?? [] },
        ...(keyRef.current ? { headers: { "X-Anthropic-Key": keyRef.current } } : {})
      };
    }
  }), []);

  const { messages, sendMessage, addToolOutput, status, error, stop, setMessages, regenerate, clearError } = useChat({
    id: "sidebar",
    messages: initial,
    transport,
    throttle: 50,
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithToolCalls,
    onToolCall: async ({ toolCall }) => {
      const { toolName, toolCallId, input: args } = toolCall;
      try {
        const p = pageApi();
        if (!p) throw new Error("this page exposes no tools");
        const output = asText(await p.call(toolName, (args ?? {}) as object));
        void addToolOutput({ tool: toolName, toolCallId, output });
      } catch (e) {
        void addToolOutput({ tool: toolName, toolCallId, state: "output-error", errorText: message(e) });
      }
    }
  });

  useEffect(() => { store(STORE, messages.length ? messages : null); }, [messages]);

  // A conversation that stopped on a tool result (site_open reloads the page under it) continues
  // here, once, with this page's tools.
  const resumed = useRef(false);
  useEffect(() => {
    if (resumed.current) return;
    resumed.current = true;
    if (initial.length && lastAssistantMessageIsCompleteWithToolCalls({ messages: initial }))
      void waitForPage().then(() => sendMessage());
  }, [initial, sendMessage]);

  useEffect(() => {
    document.documentElement.dataset.chat = open ? "open" : "closed";
    return () => { delete document.documentElement.dataset.chat; };
  }, [open]);

  const busy = status === "submitted" || status === "streaming";
  // a reader's own key needs neither the deployment's model nor a sign-in
  const waitingForKey = !ownKey && !info.enabled;
  const mustSignIn = !ownKey && info.signInRequired;
  const submit = () => {
    const text = input.trim();
    if (!text || busy || mustSignIn || waitingForKey) return;
    setShowHistory(false);   // the reply is on the conversation, not on the list
    void sendMessage({ text });
    setInput("");
  };
  /**
   * Change the history. A change starts from the ref, not from the history of the render a click
   * came from (a handler that ran `keep` then `archive` in one click must see the first), and the ref
   * follows the other tabs through the storage event below. `change` returns null when there is
   * nothing to write. Where the browser will not store it, the copy in memory is the history for this
   * tab, and the sidebar says it cannot be saved.
   */
  const commit = (change: (h: SavedChat[]) => { history: SavedChat[]; archived?: number } | null) => {
    const next = change(historyRef.current);
    if (!next) return;
    const ok = saveHistory(local(), next.history);
    historyRef.current = next.history;
    setHistory(next.history);
    setHistoryNote((n) => ({ archived: n.archived + (next.archived ?? 0), failed: !ok }));
  };
  // another tab's change to the history shows here at once, and is what this tab's next change starts from
  useEffect(() => {
    const on = (e: StorageEvent) => {
      if (e.key !== HISTORY_KEY && e.key !== null) return;
      const h = loadHistory(local());
      historyRef.current = h;
      setHistory(h);
    };
    window.addEventListener("storage", on);
    return () => window.removeEventListener("storage", on);
  }, []);
  /** write `msgs` as conversation `id` into the history, as text only; a conversation only read is left as it was */
  const keep = (id: string, msgs: UIMessage[]) => {
    const text = textOnly(msgs as never);
    commit((h) => {
      const before = h.find((c) => c.id === id);
      return before && unchanged(before.messages, text) ? null : withConversation(h, id, text, new Date().toISOString());
    });
  };
  // a turn that has finished is kept; one cut short is kept by the move away from it
  useEffect(() => { store(CONV, convId); }, [convId]);
  useEffect(() => { if (!busy && messages.length) keep(convId, messages); }, [messages, busy]);   // eslint-disable-line react-hooks/exhaustive-deps -- `keep` reads the history from its ref
  useEffect(() => { if (!busy) setNotice(null); }, [busy]);
  const leave = () => { void stop(); if (messages.length) keep(convId, messages); clearError(); };
  const reset = () => { setMessages([]); store(STORE, null); setConvId(newId()); };
  const newChat = () => { leave(); reset(); setShowHistory(false); };
  const openConversation = (c: SavedChat) => {
    if (c.id === convId) { setShowHistory(false); return; }
    leave();
    const msgs = toMessages(c) as unknown as UIMessage[];
    setMessages(msgs);
    store(STORE, msgs);
    setConvId(c.id);
    setShowHistory(false);
  };
  /** put a conversation away, or bring it back; the one on screen is saved first and then cleared from the screen */
  const archive = (id: string, on: boolean) => {
    const onScreen = on && id === convId;
    if (onScreen) leave();
    commit((h) => ({ history: setArchived(h, id, on) }));
    if (onScreen) reset();
  };
  const reopened = (messages[0]?.metadata as Meta)?.earlier;

  // A page's question (app/_agent/ask.ts, the patient page's Summarize): handled as typed text is;
  // the conversation it leaves is kept in the history.
  const ask = useRef<(d: AskDetail) => void>(() => {});
  ask.current = ({ text, newChat: fresh = true }) => {
    if (mustSignIn || waitingForKey || !text.trim()) return;
    setOpen(true);
    setShowHistory(false);
    // typed text waits for an answer to finish, so a page's question does too
    if (busy) { setNotice("An answer is still being written. Press Stop, or wait for it to finish, then ask again."); return; }
    setNotice(null);
    if (fresh) newChat();
    void sendMessage({ text });
  };
  useEffect(() => {
    const on = (e: Event) => ask.current((e as CustomEvent<AskDetail>).detail);
    window.addEventListener(ASK_EVENT, on);
    return () => window.removeEventListener(ASK_EVENT, on);
  }, []);

  if (!open)
    return (
      <Button data-tw className="chat-launcher fixed right-4 bottom-4 z-40 rounded-pill shadow-md" onClick={() => setOpen(true)}
        aria-label="Open the assistant">
        <MessageSquareIcon /> Assistant
      </Button>
    );

  return (
    <aside data-tw className="chat-sidebar fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l bg-card text-foreground shadow-lg sm:w-96"
      aria-label="Assistant">
      <div className="flex h-12 shrink-0 items-center gap-1.5 border-b px-2.5">
        <MessageSquareIcon className="size-4 text-primary" />
        <span className="text-md font-medium">Assistant</span>
        <span className="truncate text-xs text-muted-foreground" data-tip={ownKey ? "The model, on your Anthropic key" : "The model behind this assistant"}>
          {ownKey ? info.ownKeyModel : info.model}
        </span>
        <span className="flex-1" />
        {info.ownKeyModel && (
          <Button variant={ownKey ? "secondary" : "ghost"} size="icon-sm" onClick={() => setKeyOpen((v) => !v)}
            data-tip={ownKey ? "Using your Anthropic key" : "Use your own Anthropic API key"} aria-label="Your Anthropic API key" aria-expanded={keyOpen || waitingForKey}><KeyRoundIcon /></Button>
        )}
        <Button variant="ghost" size="icon-sm" onClick={() => setShowHistory((v) => !v)} data-tip={showHistory ? "Back to the conversation" : "Earlier conversations"} aria-label={showHistory ? "Back to the conversation" : "Earlier conversations"} aria-pressed={showHistory}>{showHistory ? <ArrowLeftIcon /> : <HistoryIcon />}</Button>
        <Button variant="ghost" size="icon-sm" onClick={newChat} data-tip="New conversation" aria-label="New conversation"><SquarePenIcon /></Button>
        <Button variant="ghost" size="icon-sm" onClick={() => setOpen(false)} data-tip="Close" aria-label="Close the assistant"><XIcon /></Button>
      </div>

      {info.ownKeyModel && (keyOpen || waitingForKey) && (
        <KeyForm current={ownKey} serverChat={info.enabled} model={info.ownKeyModel}
          onSave={(k) => { saveKey(k); setOwnKey(k); setKeyOpen(false); clearError(); }}
          onRemove={() => { saveKey(null); setOwnKey(null); clearError(); }}
          onClose={waitingForKey ? null : () => setKeyOpen(false)} />
      )}

      {showHistory && <HistoryList history={history} openId={convId} note={historyNote} onOpen={openConversation}
        onRename={(id, t) => commit((h) => ({ history: renamed(h, id, t) }))}
        onArchive={archive} />}
      <Conversation className={showHistory ? "hidden" : undefined}>
        <ConversationContent>
          {reopened && (
            <p className="rounded-md bg-muted p-2 text-xs text-muted-foreground" role="note">
              Reopened from {new Date(reopened).toLocaleString()}. Only the text was kept, not what the tools returned, so the assistant reads the page again when it needs data.
            </p>
          )}
          {messages.length === 0 && (
            <div className="space-y-2.5 py-6 text-sm text-muted-foreground">
              <p>Ask about the data, or ask for an analysis. The assistant works this page through the same tools any AI assistant uses here (the page&apos;s <span className="font-medium">AI tools</span> menu lists them), so every edit it makes is checked by the engine first.</p>
              <p>It can move between pages, and the conversation comes along.</p>
            </div>
          )}
          {messages.map((m, i) => (
            <Message key={m.id} from={m.role}>
              <MessageContent>
                {m.parts.map((part, j) => {
                  const live = busy && i === messages.length - 1 && j === m.parts.length - 1;
                  if (part.type === "text")
                    return m.role === "user"
                      ? <p key={j} className="whitespace-pre-wrap">{part.text}</p>
                      : <MessageResponse key={j} isAnimating={live}>{part.text}</MessageResponse>;
                  if (part.type === "reasoning")
                    return part.text || live ? <Reasoning key={j} text={part.text} streaming={live} /> : null;
                  if (part.type === "dynamic-tool" || part.type.startsWith("tool-")) {
                    const t = part as ToolPart;
                    const name = t.type === "dynamic-tool" ? t.toolName : t.type.slice(5);
                    return (
                      <Tool key={j}>
                        <ToolHeader name={name} state={t.state} />
                        <ToolContent>
                          <ToolInput input={t.input} />
                          <ToolOutput output={t.state === "output-available" ? t.output : undefined} errorText={t.state === "output-error" ? t.errorText : undefined} />
                        </ToolContent>
                      </Tool>
                    );
                  }
                  return null;
                })}
                {m.role === "assistant" && !m.parts.some((x) => x.type.startsWith("tool-") || x.type === "dynamic-tool") && (m.metadata as Meta)?.tools?.length
                  ? <p className="text-xs text-muted-foreground">Used {(m.metadata as Meta)!.tools!.join(", ")} (results not kept)</p> : null}
              </MessageContent>
            </Message>
          ))}
          {status === "submitted" && <div className="animate-pulse text-xs text-muted-foreground">Working…</div>}
          {error && (
            <div className="space-y-1.5 rounded-md bg-destructive-soft p-2.5 text-sm text-destructive" role="alert">
              <p>{error.message || "The request failed."}</p>
              <Button variant="outline" size="xs" onClick={() => { clearError(); void regenerate(); }}><RotateCcwIcon /> Retry</Button>
            </div>
          )}
        </ConversationContent>
        <ConversationScrollButton />
      </Conversation>

      <form className="shrink-0 border-t p-2.5" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        {notice && <p className="mb-2 rounded-md bg-muted p-2 text-xs text-muted-foreground" role="status">{notice}</p>}
        {waitingForKey
          ? <p className="text-sm text-muted-foreground">Add your Anthropic API key above to use the assistant.</p>
          : mustSignIn
          ? <p className="text-sm text-muted-foreground">Sign in to use the assistant{info.ownKeyModel ? ", or add your own Anthropic API key (the key button)" : ""}.</p>
          : (
            <div className="relative">
              <Textarea className="max-h-48 min-h-16 resize-none pr-11 text-sm" value={input} placeholder="Ask the assistant…"
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }} />
              {busy
                ? <Button type="button" size="icon-sm" variant="outline" className="absolute right-1.5 bottom-1.5" onClick={() => void stop()} aria-label="Stop"><SquareIcon /></Button>
                : <Button type="submit" size="icon-sm" className="absolute right-1.5 bottom-1.5" disabled={!input.trim()} aria-label="Send"><ArrowUpIcon /></Button>}
            </div>
          )}
      </form>
    </aside>
  );
}

/** The conversations left behind: open one, rename it, archive it (and restore it). Text only is said once, here. */
function HistoryList({ history, openId, note, onOpen, onRename, onArchive }: {
  history: SavedChat[]; openId: string; note: { archived: number; failed: boolean };
  onOpen: (c: SavedChat) => void; onRename: (id: string, title: string) => void; onArchive: (id: string, on: boolean) => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const active = history.filter((c) => !c.archived), archived = history.filter((c) => c.archived);
  const row = (c: SavedChat) => (
    <li key={c.id} className={"flex items-center gap-1 rounded-md border p-1.5" + (c.id === openId ? " border-primary" : "")}>
      {editing === c.id
        ? <TitleField initial={c.title} onDone={(t) => { if (t !== null) onRename(c.id, t); setEditing(null); }} />
        : (
          <button type="button" className="min-w-0 flex-1 cursor-pointer text-left" onClick={() => onOpen(c)} aria-label={"Open: " + c.title}>
            <span className="block truncate font-medium">{c.title}</span>
            <span className="block text-xs text-muted-foreground">
              {new Date(c.updatedAt).toLocaleString()} · {c.messages.length} messages{c.trimmed ? " (earliest dropped)" : ""}{c.id === openId ? " · open now" : ""}
            </span>
          </button>
        )}
      {editing !== c.id && <Button variant="ghost" size="icon-xs" onClick={() => setEditing(c.id)} data-tip="Rename" aria-label={"Rename: " + c.title}><PencilIcon /></Button>}
      {c.archived
        ? <Button variant="ghost" size="icon-xs" onClick={() => onArchive(c.id, false)} data-tip="Restore to the list" aria-label={"Restore: " + c.title}><ArchiveRestoreIcon /></Button>
        : <Button variant="ghost" size="icon-xs" onClick={() => onArchive(c.id, true)} data-tip="Archive: put it away, keeping it" aria-label={"Archive: " + c.title}><ArchiveIcon /></Button>}
    </li>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto p-2.5 text-sm" aria-label="Earlier conversations">
      <p className="mb-2 text-xs text-muted-foreground">
        Kept in this browser, as text only: your questions and the assistant&apos;s replies, not what the tools returned. The replies can still state facts about a patient.
        The latest {MAX_CONVERSATIONS} conversations are listed, up to {MAX_MESSAGES} messages each; older ones are archived. Nothing is deleted here: an archived conversation stays in this browser, and can be restored.
      </p>
      {note.failed && <p className="mb-2 rounded-md bg-destructive-soft p-2 text-xs text-destructive" role="alert">The history cannot be saved here (the browser&apos;s storage is full or blocked). The conversation on screen still works.</p>}
      {note.archived > 0 && <p className="mb-2 rounded-md bg-muted p-2 text-xs text-muted-foreground" role="note">{note.archived} older {note.archived === 1 ? "conversation was" : "conversations were"} archived to keep the list to {MAX_CONVERSATIONS}.</p>}
      {active.length === 0 && <p className="py-6 text-muted-foreground">{archived.length ? "Nothing in the list; the archive has " + archived.length + "." : "No earlier conversations yet. A conversation is kept here when you start a new one."}</p>}
      <ul className="space-y-1">{active.map(row)}</ul>
      {archived.length > 0 && (
        <details className="mt-3">
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground">Archived ({archived.length})</summary>
          <ul className="mt-1.5 space-y-1">{archived.map(row)}</ul>
        </details>
      )}
    </div>
  );
}

/** A title being typed: the draft stays in this field, and the list changes only when it is accepted. */
function TitleField({ initial, onDone }: { initial: string; onDone: (title: string | null) => void }) {
  const [draft, setDraft] = useState(initial);
  return (
    <form className="flex min-w-0 flex-1 items-center gap-1" onSubmit={(e) => { e.preventDefault(); onDone(draft); }}>
      <Input autoFocus value={draft} maxLength={120} aria-label="Conversation title" onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); onDone(null); } }} />
      <Button type="submit" variant="ghost" size="icon-xs" aria-label="Save the title"><CheckIcon /></Button>
    </form>
  );
}
