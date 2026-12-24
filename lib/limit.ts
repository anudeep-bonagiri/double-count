// A simple per-visitor limit kept in memory, so one person cannot run up the bill.
// Each server copy counts on its own: the spending cap on the key is the real limit.
export function makeLimiter(max: number, windowMs = 10 * 60 * 1000) {
  const seen = new Map<string, number[]>();
  return (who: string, now = Date.now()): boolean => {
    for (const [k, t] of seen) if (now - t[t.length - 1] >= windowMs) seen.delete(k);
    const times = (seen.get(who) ?? []).filter((t) => now - t < windowMs);
    if (times.length >= max) return false;
    seen.set(who, [...times, now]);
    return true;
  };
}

const visitor = (req: Request) => req.headers.get("x-real-ip") ?? "unknown";
/** Only counts on the public link. Vercel sets the header itself. */
export const overLimit = (allowed: (who: string) => boolean, req: Request) => Boolean(process.env.VERCEL) && !allowed(visitor(req));
