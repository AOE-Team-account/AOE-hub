export type RateLimitCheck = (key: string, limit: number, windowMs: number) => Promise<boolean>;

export interface AddRateLimitActor {
  userId?: string | null;
  ip?: string | null;
  network?: string | null;
}

const HOUR_MS = 60 * 60_000;
const TEN_MIN_MS = 10 * 60_000;

function fallbackNetwork(ip: string): string {
  if (ip.includes(":")) return ip.split(":").slice(0, 3).join(":") + "::/48";
  return ip.split(".").slice(0, 3).join(".") + ".0/24";
}

/**
 * Rate-limit check for POST /api/i18n/add ({ name } and { lang } steps).
 * Signed-in members are limited per account; signed-out visitors are limited
 * per real visitor IP (and /24 or /48 network), or a tight shared bucket when
 * no trusted proxy IP header is configured. Never sends IPs to third parties.
 */
export async function isAddLanguageRateLimited(
  check: RateLimitCheck,
  actor: AddRateLimitActor,
  step: { kind: "add" } | { kind: "build"; lang: string },
): Promise<boolean> {
  if (step.kind === "build") {
    if (actor.userId) {
      if (await check(`i18nbuild:u:${actor.userId}`, 60, TEN_MIN_MS)) return true;
    } else if (actor.ip) {
      if (await check(`i18nbuild:ip:${actor.ip}`, 60, TEN_MIN_MS)) return true;
    } else {
      if (await check("i18nbuild:guest:unknown", 60, TEN_MIN_MS)) return true;
    }
    return check(`i18nbuild:lang:${step.lang}`, 60, TEN_MIN_MS);
  }

  if (actor.userId) {
    return check(`i18nadd:u:${actor.userId}`, 5, HOUR_MS);
  }
  if (actor.ip) {
    if (await check(`i18nadd:ip:${actor.ip}`, 3, HOUR_MS)) return true;
    const net = actor.network ?? fallbackNetwork(actor.ip);
    return check(`i18nadd:net:${net}`, 6, HOUR_MS);
  }
  return check("i18nadd:guest:unknown", 2, HOUR_MS);
}
