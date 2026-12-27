// Public pages a payment provider and customers need to see: terms, privacy, refunds and contact.
// Outside the admin sign-in (see proxy.ts), and open to search engines, unlike the rest of the app.
import Link from 'next/link';
import type { Metadata } from 'next';
import { business } from '@/lib/legal';

export function generateMetadata(): Metadata {
  const product = business().product;
  return { title: { default: product, template: `%s · ${product}` }, robots: { index: true, follow: true } };
}

const PAGES = [['terms', 'Terms of service'], ['privacy', 'Privacy policy'], ['refunds', 'Refunds and cancellation'], ['contact', 'Contact us']] as const;

export default function LegalLayout({ children }: { children: React.ReactNode }) {
  const b = business();
  return (
    <main className="legal">
      <nav aria-label="Legal pages">
        <strong>{b.product}</strong>
        {PAGES.map(([slug, label]) => <Link key={slug} href={`/legal/${slug}`}>{label}</Link>)}
      </nav>
      {!b.reviewed && <p className="warning" role="note">Draft for review by a lawyer. It is not legal advice and may change before it applies.</p>}
      <article>{children}</article>
      <p className="footnote">{b.name} · {b.address}{b.gstin ? ` · GSTIN ${b.gstin}` : ''} · Last updated {b.updated}</p>
    </main>
  );
}
