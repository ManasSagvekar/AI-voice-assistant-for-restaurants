// Keeps the admin's Supabase session fresh and sends signed-out visitors to /login.
// The admin check itself happens in requireAdmin() on every page and action.
import { NextResponse, type NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { sessionCookieOptions } from '@/lib/sessionCookies';

export async function proxy(request: NextRequest) {
  // Webhook and cron routes check their own signature or secret; they are never signed in. Nor are
  // restaurants following a link to set their password, anyone reading the legal pages, or a chat app
  // fetching the link preview image.
  const path = request.nextUrl.pathname;
  if (path.startsWith('/api/') || path.startsWith('/set-password') || path === '/legal' || path.startsWith('/legal/') || path.startsWith('/opengraph-image')) return NextResponse.next();
  let response = NextResponse.next({ request });
  const supabase = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookieOptions: sessionCookieOptions,
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list) => {
        list.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        list.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });
  const { data: { user } } = await supabase.auth.getUser();
  if (!user && !request.nextUrl.pathname.startsWith('/login')) {
    const login = request.nextUrl.clone(); // keeps the /admin base path
    login.pathname = '/login';
    login.search = '';
    return NextResponse.redirect(login);
  }
  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|api/).*)'],
};
