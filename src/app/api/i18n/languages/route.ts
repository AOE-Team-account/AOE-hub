import { NextResponse } from "next/server";
import { listReadyLanguages } from "@/lib/translate/ui-languages";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Languages beyond the three written ones: those the AI has finished adding.
export async function GET() {
  try {
    const languages = (await listReadyLanguages()).map((l) => ({ ...l, source: "ai" as const }));
    return NextResponse.json({ languages }, { headers: { "cache-control": "no-store" } });
  } catch {
    return NextResponse.json({ languages: [] }, { headers: { "cache-control": "no-store" } });
  }
}
