"use client";
// How a page puts a question to the chat sidebar. The sidebar is in the root layout and is just
// another WebMCP client; a page that wants it to answer something dispatches this event, and the
// sidebar handles it exactly as it handles typed text. It adds no tool and no private way into the
// page: the model still reads the page only through the page's own tools.
import { useEffect, useState } from "react";
import { KEY_SHAPE } from "@/lib/chat-key";

export const ASK_EVENT = "cbiolab:ask";
export interface AskDetail { text: string; /** drop the current conversation first (the default) */ newChat?: boolean }

/** Ask the sidebar: opens it, starts a new conversation unless told not to, and sends `text`. */
export function askAssistant(text: string, newChat = true): void {
  window.dispatchEvent(new CustomEvent<AskDetail>(ASK_EVENT, { detail: { text, newChat } }));
}

export interface ChatInfo { enabled: boolean; signInRequired: boolean; model: string | null; ownKeyModel: string | null }

// The reader's own Anthropic key (the sidebar's key button). It lives here, beside the question a page
// puts, so a button can tell whether the sidebar will answer; saving or removing it says so.
export const KEY = "cohortlab.chat.key";
const KEY_EVENT = "cbiolab:chat-key";
export function savedKey(): string | null {
  try { return localStorage.getItem(KEY); } catch { return null; }
}
export function saveKey(k: string | null): void {
  try { if (k) localStorage.setItem(KEY, k); else localStorage.removeItem(KEY); }
  catch { throw new Error("this browser will not keep the key (storage is blocked)"); }
  window.dispatchEvent(new Event(KEY_EVENT));
}

// one request per page load, shared by the sidebar and every button that needs to know
let info: Promise<ChatInfo | null> | null = null;
export const chatInfo = (): Promise<ChatInfo | null> =>
  info ??= fetch("/api/chat").then((r) => r.ok ? r.json() as Promise<ChatInfo> : null).catch(() => null);

/** null while it is being asked; then whether the sidebar will answer this reader (the server's model once
 *  signed in where that is required, or their own key), and which model. */
export function useAssistant(): { available: boolean; model: string | null } | null {
  const [i, setI] = useState<ChatInfo | null | undefined>(undefined);
  const [key, setKey] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void chatInfo().then((c) => { if (live) setI(c); });
    const read = () => setKey(savedKey());
    read();
    window.addEventListener(KEY_EVENT, read);
    window.addEventListener("storage", read);
    return () => { live = false; window.removeEventListener(KEY_EVENT, read); window.removeEventListener("storage", read); };
  }, []);
  if (i === undefined) return null;
  const own = !!i?.ownKeyModel && !!key && KEY_SHAPE.test(key);
  if (own) return { available: true, model: i.ownKeyModel };
  return { available: !!i?.enabled && !i.signInRequired, model: i?.model ?? null };
}
