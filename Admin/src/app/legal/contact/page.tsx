import { business } from '@/lib/legal';

export const metadata = { title: 'Contact us' };

export default function Contact() {
  const b = business();
  return (
    <>
      <h1>Contact us</h1>
      <p>{b.product} is provided by <strong>{b.name}</strong>.</p>
      <dl className="creds">
        <dt>Email</dt><dd><a href={`mailto:${b.email}`}>{b.email}</a></dd>
        <dt>Phone</dt><dd>{b.phone}</dd>
        <dt>Address</dt><dd>{b.address}</dd>
        {b.gstin && <><dt>GSTIN</dt><dd>{b.gstin}</dd></>}
        <dt>Grievance officer</dt><dd>{b.grievance}, at the email above</dd>
      </dl>
      <p>We reply to support requests within two working days, and to complaints about personal data within the time the law sets (see the privacy policy). Restaurant guests: questions about an order or a bill are for the restaurant itself.</p>
    </>
  );
}
