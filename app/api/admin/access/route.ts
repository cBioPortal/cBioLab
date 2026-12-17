import { connection } from "next/server";
import { requireAdmin, AccessError } from "../../../../lib/auth.ts";
import { accessReport, setAccess } from "../../../../lib/study-access-store.ts";

// Who may read an aggregate-only study at patient level, for the administrators in ADMIN_EMAILS
// (lib/study-access-store.ts).
//   GET  — the grants, every group there is to grant to, and the recent changes
//   POST { action: "grant" | "withdraw", study, group } — the group's id; applies from the next request
const fail = (e: unknown) => Response.json({ error: String((e as Error)?.message || e) }, { status: e instanceof AccessError ? e.status : 400 });

export async function GET(req: Request) {
  await connection();
  try {
    requireAdmin(req);
    return Response.json(await accessReport());
  } catch (e) { return fail(e); }
}

export async function POST(req: Request) {
  try {
    const u = requireAdmin(req);
    const { action, study, group } = await req.json().catch(() => ({})) as Record<string, unknown>;
    if (action !== "grant" && action !== "withdraw") throw new Error("action must be grant or withdraw");
    await setAccess(study, group, action === "grant", u.id);
    return Response.json(await accessReport());
  } catch (e) { return fail(e); }
}
