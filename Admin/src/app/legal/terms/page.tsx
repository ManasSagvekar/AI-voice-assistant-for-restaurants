import Link from 'next/link';
import { business, prices } from '@/lib/legal';

export const metadata = { title: 'Terms of service' };

export default function Terms() {
  const b = business();
  const list = prices();
  return (
    <>
      <h1>Terms of service</h1>
      <p>These terms are between {b.name} (&ldquo;we&rdquo;) and the restaurant that subscribes to {b.product} (&ldquo;you&rdquo;). By using the service you accept them.</p>

      <h2>1. The service</h2>
      <p>{b.product} is software for restaurants: table tablets on which guests browse the menu and order by touch or voice, a staff dashboard for orders, tables, bills and reports, and kitchen and receipt printing. It runs on a computer at your restaurant. Your orders, bills and menu are kept on that computer; our servers hold your account, plan and usage counts.</p>

      <h2>2. Plans and prices</h2>
      <p>The service is paid in advance per plan. Current prices ({b.currency}, before GST where it applies):</p>
      <ul>{list.map((p) => <li key={p.label}>{p.label}: {p.price ? `${b.currency} ${p.price.toLocaleString('en-IN')}` : '[price]'}</li>)}</ul>
      <p>GST is added as the law requires and shown on the invoice. Payments are processed by Razorpay; we never see your card or bank details. A plan renews only when you pay for the next period. Prices may change for future periods with 30 days&apos; notice by email.</p>

      <h2>3. Your account</h2>
      <ul>
        <li>Keep your password and staff PINs private, and change them when someone leaves. You are responsible for what is done with them.</li>
        <li>You provide and look after the restaurant computer, tablets, printers and internet connection.</li>
        <li>You are responsible for your menu: dish names, prices, taxes and allergen information. Mark a dish&apos;s allergens as confirmed only once the kitchen has checked them.</li>
      </ul>

      <h2>4. The voice assistant</h2>
      <p>The assistant can mishear or misunderstand. It reads every order back and waits for the guest to confirm before sending it, it answers allergy questions only from allergen lists your kitchen has confirmed, and it calls a member of staff otherwise. Staff must still check allergy requests with the guest. When the AI feature is on, the words a guest says are sent to our AI provider to work out the order (see the <Link href="/legal/privacy">privacy policy</Link>). Tell guests about this, for example with the notice the tablet shows.</p>

      <h2>5. Fair use and suspension</h2>
      <p>Each plan includes a number of voice requests per hour or day. Near the limit voice is slowed down; ordering by touch keeps working. We may suspend the service: at once if a payment is due or the plan has ended; for use far beyond the limit, which looks like abuse; or for using it to break the law, to attack our systems, or to resell it. We restore it once the reason is resolved.</p>

      <h2>6. Availability</h2>
      <p>We aim to keep the service running at all times, but can&apos;t promise it will never stop. The restaurant computer keeps working through internet outages until the plan&apos;s end date, though the AI feature then falls back to a simpler built-in matcher. Keep the nightly backups the software makes, including a copy away from the restaurant.</p>

      <h2>7. Data</h2>
      <p>Your restaurant&apos;s data is yours. We use it only to provide the service, as the <Link href="/legal/privacy">privacy policy</Link> describes, and you can ask us to delete your account at any time.</p>

      <h2>8. Liability</h2>
      <p>To the extent the law allows, we are not liable for indirect losses, such as lost profits or lost data, and our total liability is limited to what you paid us in the 3 months before the claim. Nothing in these terms limits liability that the law does not allow to be limited.</p>

      <h2>9. Ending the subscription</h2>
      <p>You can stop at any time (see <Link href="/legal/refunds">refunds and cancellation</Link>). We can end the service with 30 days&apos; notice, refunding any paid period not yet used.</p>

      <h2>10. Changes and law</h2>
      <p>We may update these terms and will email you about important changes at least 15 days before they apply. These terms are governed by the laws of India, and the courts of {b.city} have jurisdiction.</p>
    </>
  );
}
