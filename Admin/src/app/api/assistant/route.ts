// The voice assistant's language understanding, for restaurant computers. The Anthropic key lives only
// here: a computer proves which restaurant it is with its own Supabase session, and only a restaurant
// that is in service (paid, not suspended, within its plan) gets an answer. Not behind the admin sign-in.
import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import Anthropic from '@anthropic-ai/sdk';
import { intents, MODIFIERS, type CartLine, type MenuLine } from '@/lib/assistantBrain';
import { tooMany } from '@/lib/throttle';

export const dynamic = 'force-dynamic';

const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : null);

// What a restaurant computer may send: its menu (names and ids only, no prices), the cart and the words heard.
function readBody(body: unknown): { text: string; menu: MenuLine[]; cart: CartLine[] } | null {
  const b = body as { text?: unknown; menu?: unknown; cart?: unknown } | null;
  const text = str(b?.text, 500);
  if (!text || !Array.isArray(b?.menu) || !b.menu.length || b.menu.length > 400) return null;
  const menu: MenuLine[] = [];
  for (const raw of b.menu as Record<string, unknown>[]) {
    const id = str(raw?.id, 60), name = str(raw?.name, 120), category = str(raw?.category, 60);
    if (!id || !name || !category) return null;
    const sizes = Array.isArray(raw.sizes) ? (raw.sizes as Record<string, unknown>[]).slice(0, 8).map((s) => ({ id: str(s?.id, 40), label: str(s?.label, 40) })).filter((s): s is { id: string; label: string } => !!s.id && !!s.label) : [];
    const mods = Array.isArray(raw.mods) ? (raw.mods as unknown[]).filter((m): m is string => typeof m === 'string' && MODIFIERS.includes(m)) : [];
    menu.push({ id, name: name.replace(/\s+/g, ' '), category, veg: typeof raw.veg === 'boolean' ? raw.veg : undefined, sizes, mods });
  }
  const cart: CartLine[] = Array.isArray(b.cart)
    ? (b.cart as Record<string, unknown>[]).slice(0, 50).flatMap((l) => (str(l?.item_id, 60) && Number.isInteger(l.qty) ? [{ item_id: String(l.item_id), qty: Number(l.qty) }] : []))
    : [];
  return { text, menu, cart };
}

export async function POST(request: Request) {
  if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) return NextResponse.json({ error: 'not_configured' }, { status: 503 });
  const token = request.headers.get('authorization')?.match(/^Bearer (.{20,4000})$/)?.[1];
  if (!token) return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });
  if (Number(request.headers.get('content-length') || 0) > 200_000) return NextResponse.json({ error: 'Too large.' }, { status: 413 });

  // The restaurant's own session decides which restaurant this is, through the same check its computer uses.
  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { autoRefreshToken: false, persistSession: false }, global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data: access, error } = await sb.rpc('restaurant_access');
  if (error || !access) return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });
  const a = access as { allowed?: boolean; restaurant_id?: string; subscription_expires_at?: string | null };
  if (!a.allowed || !a.subscription_expires_at || Date.parse(a.subscription_expires_at) <= Date.now()) return NextResponse.json({ error: 'Service paused.' }, { status: 403 });
  // Generous for a busy floor, but caps what a leaked session could spend. Per running copy of this app.
  if (tooMany(`assistant:${a.restaurant_id}`, 120, 60_000)) return NextResponse.json({ error: 'Too many requests.' }, { status: 429 });

  const input = readBody(await request.json().catch(() => null));
  if (!input) return NextResponse.json({ error: 'Bad request.' }, { status: 400 });
  try {
    return NextResponse.json(await intents(input.text, input.menu, input.cart));
  } catch (e) {
    // The restaurant falls back to its own matcher, so a short status is all it needs.
    if (e instanceof Anthropic.RateLimitError) return NextResponse.json({ error: 'busy' }, { status: 429 });
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) { console.error('[assistant] Anthropic key refused'); return NextResponse.json({ error: 'not_configured' }, { status: 503 }); }
    if (e instanceof Anthropic.APIError) { console.error('[assistant]', e.status, e.message); return NextResponse.json({ error: 'unavailable' }, { status: 502 }); }
    console.error('[assistant]', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'unavailable' }, { status: 502 });
  }
}
