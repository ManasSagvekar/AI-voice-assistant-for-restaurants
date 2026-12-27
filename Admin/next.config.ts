import type { NextConfig } from 'next';

const dev = process.env.NODE_ENV !== 'production';
// Next.js needs inline scripts; everything else is limited to this app. Development also needs eval and a live-reload socket.
const contentPolicy = [
  "default-src 'self'", `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ''}`, "style-src 'self' 'unsafe-inline'", "img-src 'self' data:",
  `connect-src 'self'${dev ? ' ws:' : ''}`, "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ');

const config: NextConfig = {
  // Served at /admin so it can share one address with the Voice-assistant (see ../../scripts/dev.mjs).
  basePath: '/admin',
  poweredByHeader: false,
  // Hosted on its own (Vercel), the bare address would be a 404. Under the workspace dev script, / never reaches this app.
  async redirects() {
    return [{ source: '/', destination: '/admin', basePath: false, permanent: false }];
  },
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        { key: 'Content-Security-Policy', value: contentPolicy },
        { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'same-origin' },
        { key: 'X-Robots-Tag', value: 'noindex' },
      ],
    }, {
      // The link's token is in the address, so it must not be stored or passed on.
      source: '/set-password',
      headers: [{ key: 'Cache-Control', value: 'no-store' }, { key: 'Referrer-Policy', value: 'no-referrer' }],
    }];
  },
};

export default config;
