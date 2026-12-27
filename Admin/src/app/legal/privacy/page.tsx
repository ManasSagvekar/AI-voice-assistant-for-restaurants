import { business } from '@/lib/legal';

export const metadata = { title: 'Privacy policy' };

export default function Privacy() {
  const b = business();
  return (
    <>
      <h1>Privacy policy</h1>
      <p>This policy explains what {b.name} (&ldquo;we&rdquo;) does with personal data in {b.product}, for the restaurants that subscribe and for their guests. It is written with India&apos;s Digital Personal Data Protection Act, 2023 in mind.</p>

      <h2>Restaurants</h2>
      <p>We keep, on our servers:</p>
      <ul>
        <li>Your account: restaurant name, username, email address, staff PIN, plan, payment status and plan dates. Passwords are kept only as a hash by our sign-in provider, and we can&apos;t read them.</li>
        <li>Usage: the number of voice requests per hour. Not what was said or ordered.</li>
        <li>Whether your restaurant computer is on: the time it last reported, its software version and when it last started.</li>
        <li>Payments: that a payment happened and for which plan, as confirmed by Razorpay. Not card or bank details, and not the amount.</li>
        <li>A permanent record of what our administrators changed on your account, with the time and the address they worked from.</li>
      </ul>
      <p>We don&apos;t collect your sales, orders, bills or revenue: they stay on the computer at your restaurant.</p>

      <h2>Guests at the table</h2>
      <p>The restaurant is responsible for its guests&apos; data; we provide the software. What happens to it:</p>
      <ul>
        <li><strong>Voice:</strong> what a guest says is turned into text on the restaurant&apos;s own computer, and the audio is not stored. On tablets set to use the browser&apos;s speech service instead, the audio goes to that browser&apos;s provider.</li>
        <li><strong>The AI feature:</strong> when it is on, the words (not the audio), the menu&apos;s dish names and what is already in the order are sent through our server to Anthropic, which runs the Claude AI that works out the order. We don&apos;t store them. Restaurants can switch this off, and it is always off on tablets set to keep voice on the restaurant&apos;s computer.</li>
        <li><strong>Spoken replies:</strong> made on the restaurant&apos;s computer, or by the tablet&apos;s browser, which may send the reply text to Google.</li>
        <li><strong>Orders and bills:</strong> kept on the restaurant&apos;s computer, along with notes such as allergies, and in its backups.</li>
      </ul>

      <h2>Who processes data for us</h2>
      <ul>
        <li>Supabase: our database and sign-in.</li>
        <li>Vercel: hosting for our website and servers.</li>
        <li>Anthropic: the AI feature, for the words described above.</li>
        <li>Razorpay: payments.</li>
        <li>Resend: our emails to restaurants.</li>
      </ul>
      <p>Some of these may process data outside India. We share data only with them, to run the service, or when the law requires it. We don&apos;t sell data or use it for advertising.</p>

      <h2>How long we keep it</h2>
      <p>Account data, while your account exists and for up to 90 days after it is closed, in case you return or for billing questions; backups for up to 30 days after that; the record of administrator changes as long as the law allows, as a security record; usage counts and computer reports while your account exists.</p>

      <h2>Your rights</h2>
      <p>You can ask to see, correct or delete your personal data, withdraw consent, or complain, by writing to our grievance officer, {b.grievance}, at <a href={`mailto:${b.email}`}>{b.email}</a>. We reply within 30 days. If you are not satisfied, you can complain to the Data Protection Board of India. Guests: for data a restaurant keeps, such as orders, ask the restaurant.</p>

      <h2>Security</h2>
      <p>Connections are encrypted, staff sign in with personal PINs, restaurant computers can only reach their own account, and every administrator change is logged. If a breach affects your data, we will tell you and the authorities as the law requires.</p>
    </>
  );
}
