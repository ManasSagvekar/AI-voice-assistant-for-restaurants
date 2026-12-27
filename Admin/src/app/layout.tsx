import type { Metadata } from 'next';
import './globals.css';

// Absolute links for the share preview (opengraph-image.tsx); the local address when not hosted.
const origin = (() => { try { return new URL(process.env.ADMIN_PUBLIC_URL || 'http://localhost:3000').origin; } catch { return 'http://localhost:3000'; } })();

export const metadata: Metadata = {
  metadataBase: new URL(origin),
  title: { default: 'Crisp Admin', template: '%s · Crisp Admin' },
  description: 'Onboard restaurants and control their voice assistant access.',
  // Served by src/app/share-image/route.tsx; the full path, because metadata links don't get the /admin base path.
  openGraph: { siteName: 'Crisp', images: [{ url: '/admin/share-image', width: 1200, height: 630, alt: 'Crisp: voice ordering for restaurants' }] },
  twitter: { card: 'summary_large_image', images: ['/admin/share-image'] },
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
