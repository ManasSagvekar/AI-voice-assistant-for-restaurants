// Limits repeated attempts, for sign-ins that Supabase can't limit itself: it sees this server's
// address, not the visitor's. Kept in memory, so each running copy of the app counts on its own.
import 'server-only';
import { headers } from 'next/headers';

const attempts = new Map<string, number[]>();

export function tooMany(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  if (attempts.size > 5000) for (const [k, v] of attempts) if (now - v[v.length - 1] > 3600_000) attempts.delete(k);
  const recent = (attempts.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) { attempts.set(key, recent); return true; }
  recent.push(now);
  attempts.set(key, recent);
  return false;
}

export const clearAttempts = (key: string) => { attempts.delete(key); };

// The last address in the list is the one added by the proxy in front of this app; earlier ones can be forged.
export const addressFrom = (forwarded: string | null) => forwarded?.split(',').pop()?.trim() || 'unknown';
export const visitorAddress = async () => addressFrom((await headers()).get('x-forwarded-for'));
