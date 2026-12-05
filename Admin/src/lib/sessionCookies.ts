// The admin session is only ever read on the server, so page scripts have no reason to see it.
export const sessionCookieOptions = {
  httpOnly: true,
  sameSite: 'lax' as const,
  path: '/',
  secure: (process.env.ADMIN_PUBLIC_URL ?? '').startsWith('https:'),
};
