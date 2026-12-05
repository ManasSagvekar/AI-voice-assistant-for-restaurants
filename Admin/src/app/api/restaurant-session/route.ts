// Signs a restaurant's computer in with its username and password. The username-to-email lookup happens
// here so it never has to be open to the public. Not behind the admin sign-in; the password is the check.
import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { addressFrom, tooMany } from '@/lib/throttle';

export const dynamic = 'force-dynamic';

const refused = () => NextResponse.json({ error: 'That username or password is not correct.' }, { status: 401 });

export async function POST(request: Request) {
  const body = await request.json().catch(() => null) as { username?: unknown; password?: unknown } | null;
  const username = typeof body?.username === 'string' ? body.username.trim().toLowerCase().slice(0, 64) : '';
  const password = typeof body?.password === 'string' ? body.password.slice(0, 200) : '';
  if (!username || !password) return refused();
  if (tooMany(`restaurant:ip:${addressFrom(request.headers.get('x-forwarded-for'))}`, 10, 60_000) || tooMany(`restaurant:name:${username}`, 10, 60_000)) {
    return NextResponse.json({ error: 'Too many attempts.' }, { status: 429 });
  }
  const { data } = await supabaseAdmin().from('restaurants').select('email').eq('username', username).not('auth_user_id', 'is', null).maybeSingle();
  // An unknown username takes the same steps as a known one, so timing doesn't reveal which names exist.
  const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { autoRefreshToken: false, persistSession: false } });
  const { data: signedIn } = await client.auth.signInWithPassword({ email: (data?.email as string | undefined) ?? 'nobody@invalid.example', password });
  if (!signedIn.session || !data) return refused();
  const { access_token, refresh_token, expires_in } = signedIn.session;
  return NextResponse.json({ access_token, refresh_token, expires_in });
}
