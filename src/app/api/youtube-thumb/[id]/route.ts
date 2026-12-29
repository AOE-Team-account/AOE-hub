import { NextResponse } from "next/server";

export const runtime = "nodejs";

// Preview picture for a YouTube link post. The hub fetches the picture from
// YouTube's picture server itself and passes it on, so the visitor's browser
// never talks to YouTube and the site's security policy (img-src 'self') stays
// exactly as it is. Only a real-looking video id is ever requested.
const ID_RE = /^[A-Za-z0-9_-]{11}$/;

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!ID_RE.test(id)) return new NextResponse(null, { status: 404 });
  try {
    const res = await fetch(`https://i.ytimg.com/vi/${id}/hqdefault.jpg`, {
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    const type = res.headers.get("content-type") ?? "";
    if (!res.ok || !type.startsWith("image/")) return new NextResponse(null, { status: 404 });
    const bytes = await res.arrayBuffer();
    if (bytes.byteLength > 2 * 1024 * 1024) return new NextResponse(null, { status: 404 });
    return new NextResponse(bytes, {
      status: 200,
      headers: {
        "Content-Type": type,
        "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return new NextResponse(null, { status: 404 });
  }
}
