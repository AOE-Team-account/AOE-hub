// Decides whether a signed-in member has finished the first-time questions.
// Reads onboarded_at through my_profile(): the profiles table only exposes public
// columns to members (AOE-SEC-03), so a direct select of onboarded_at always fails.
// Any error or missing row is "unknown", and the caller fails open (no redirect, no cookie).
export type OnboardingState = "onboarded" | "not-onboarded" | "unknown";

type RpcClient = {
  rpc: (fn: "my_profile") => PromiseLike<{ data: unknown; error: unknown }>;
};

export async function onboardingState(supabase: RpcClient, userId: string): Promise<OnboardingState> {
  try {
    const { data, error } = await supabase.rpc("my_profile");
    if (error || !Array.isArray(data)) return "unknown";
    const row = data.find((r: { id?: unknown }) => r && r.id === userId) as { onboarded_at?: unknown } | undefined;
    if (!row) return "unknown";
    return row.onboarded_at ? "onboarded" : "not-onboarded";
  } catch {
    return "unknown";
  }
}
