import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { BYO_PROVIDERS, CUSTOM_NAME_PATTERN, CUSTOM_PROVIDER_ID, MODEL_NAME_PATTERN, type ByoProviderId } from "@/lib/ai/byo-providers";
import { AIProviderError, chatComplete } from "@/lib/ai/server/chat-providers";
import type { ChatTarget } from "@/lib/ai/server/config";
import { rateLimitedShared } from "@/lib/ai/server/rate-limit";
import { checkPublicHttpsUrl } from "@/lib/buzzora/safe-fetch";
import { refuseCrossSite } from "@/lib/origin-guard";

export const runtime = "nodejs";

// A member's own AI key. The key is only ever (1) verified with one tiny
// request to the provider's address, then (2) written into Supabase Vault
// through a database function. It is never logged, echoed back, or stored in
// a normal column — this route only ever returns provider + model (+ the name
// the member gave their own service).
// "custom" (Add your own service): the member's https address is accepted only
// when it points to the public internet (checkPublicHttpsUrl), and is checked
// again before every use (src/lib/ai/server/answer.ts).

export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const { data } = await supabase.from("user_ai_settings").select("provider, model, custom_name").eq("user_id", user.id).maybeSingle();
  return NextResponse.json({ hasKey: !!data, provider: data?.provider ?? null, model: data?.model ?? null, name: data?.custom_name ?? null });
}

export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (await rateLimitedShared(`key:${user.id}`, 10, 10 * 60_000)) {
    return NextResponse.json({ error: "Too many attempts — please wait a few minutes." }, { status: 429 });
  }

  let body: { provider?: unknown; model?: unknown; key?: unknown; name?: unknown; baseUrl?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  const key = typeof body.key === "string" ? body.key.trim() : "";
  if (key.length < 8 || key.length > 512) return NextResponse.json({ error: "That doesn't look like an API key." }, { status: 400 });

  let target: ChatTarget;
  let providerId: string;
  let model: string | undefined;
  let customName: string | null = null;
  let baseUrl: string | null = null;
  if (body.provider === CUSTOM_PROVIDER_ID) {
    customName = typeof body.name === "string" ? body.name.trim() : "";
    model = typeof body.model === "string" ? body.model.trim() : "";
    const rawUrl = typeof body.baseUrl === "string" ? body.baseUrl.trim().replace(/\/+$/, "") : "";
    if (!CUSTOM_NAME_PATTERN.test(customName) || !model || !rawUrl || rawUrl.length > 300) {
      return NextResponse.json({ error: "Fill in the name, address and model.", code: "custom-fields" }, { status: 400 });
    }
    try {
      const u = new URL(rawUrl);
      if (u.search || u.hash) throw new Error("no query");
      await checkPublicHttpsUrl(u.toString());
      baseUrl = u.toString().replace(/\/+$/, "");
    } catch {
      return NextResponse.json({ error: "That address can't be used.", code: "custom-url" }, { status: 400 });
    }
    providerId = CUSTOM_PROVIDER_ID;
    if (!MODEL_NAME_PATTERN.test(model)) return NextResponse.json({ error: "That model name isn't valid." }, { status: 400 });
    target = { kind: "openai-compatible", baseUrl, apiKey: key, model, memberUrl: true };
  } else {
    const provider = BYO_PROVIDERS[body.provider as ByoProviderId];
    if (!provider) return NextResponse.json({ error: "Choose a provider." }, { status: 400 });
    model = typeof body.model === "string" && body.model.trim() ? body.model.trim() : provider.defaultModel;
    if (!model || !MODEL_NAME_PATTERN.test(model)) return NextResponse.json({ error: "That model name isn't valid." }, { status: 400 });
    providerId = provider.id;
    target =
      provider.kind === "anthropic"
        ? { kind: "anthropic", baseUrl: provider.baseUrl, apiKey: key, model }
        : { kind: "openai-compatible", baseUrl: provider.baseUrl, apiKey: key, model };
  }

  try {
    await chatComplete(target, [{ role: "user", content: "Reply with the single word: ok" }], { maxTokens: 16 });
  } catch (err) {
    const msg = err instanceof AIProviderError ? err.message : "Could not verify the key.";
    return NextResponse.json({ error: `${msg} Check the key and model name, then try again.` }, { status: 400 });
  }

  const { error } = await supabase.rpc("set_my_ai_key", { p_provider: providerId, p_model: model, p_key: key, p_custom_name: customName, p_base_url: baseUrl });
  if (error) return NextResponse.json({ error: "Could not save the key." }, { status: 500 });
  return NextResponse.json({ hasKey: true, provider: providerId, model, name: customName });
}

export async function DELETE(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const { error } = await supabase.rpc("remove_my_ai_key");
  if (error) return NextResponse.json({ error: "Could not remove the key." }, { status: 500 });
  return NextResponse.json({ hasKey: false });
}
