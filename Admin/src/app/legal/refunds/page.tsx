import { business } from '@/lib/legal';

export const metadata = { title: 'Refunds and cancellation' };

export default function Refunds() {
  const b = business();
  return (
    <>
      <h1>Refunds and cancellation</h1>
      <p>{b.product} is a subscription for restaurants, paid in advance for the plan chosen (monthly, 3 months, 6 months or yearly). It is a software service: nothing is shipped, and the service starts as soon as the payment is confirmed.</p>
      <h2>Cancelling</h2>
      <p>You can cancel at any time by writing to <a href={`mailto:${b.email}`}>{b.email}</a>. A plan that is not renewed ends by itself on its end date; there is nothing else to cancel. The service keeps working until the end of the period you have paid for.</p>
      <h2>Refunds</h2>
      <ul>
        <li>A period that has started is not refunded in part, except as below.</li>
        <li>A payment taken twice, or for the wrong amount, is refunded in full.</li>
        <li>If you cancel within 7 days of your first ever payment, it is refunded in full.</li>
        <li>If the service is unavailable because of us for more than 3 days in a row, the days lost are added to your plan, or refunded if you prefer.</li>
      </ul>
      <p>To ask for a refund, write to <a href={`mailto:${b.email}`}>{b.email}</a> with your restaurant&apos;s username and the payment date. Approved refunds go back to the original payment method within 7 working days of approval; your bank may take a few more days to show them.</p>
      <h2>Hardware</h2>
      <p>Computers, tablets and printers are bought by the restaurant from their sellers and are not covered by this policy.</p>
    </>
  );
}
