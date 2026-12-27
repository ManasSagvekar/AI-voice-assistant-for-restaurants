// Business details for the public legal pages (/legal/*), from LEGAL_* settings. Anything unset shows
// as a bracketed placeholder, so a missing detail is obvious on the page rather than silently blank.
import 'server-only';
import { PLANS } from './types';

const PRICE_ENV = { monthly: 'RAZORPAY_PRICE_MONTHLY', '3_month': 'RAZORPAY_PRICE_3_MONTH', '6_month': 'RAZORPAY_PRICE_6_MONTH', yearly: 'RAZORPAY_PRICE_YEARLY' } as const;

const v = (key: string, placeholder: string) => process.env[key]?.trim() || `[${placeholder}]`;

export function business() {
  return {
    product: process.env.LEGAL_PRODUCT_NAME?.trim() || 'Crisp',
    name: v('LEGAL_BUSINESS_NAME', 'Registered business name'),
    address: v('LEGAL_ADDRESS', 'Registered address'),
    email: v('LEGAL_EMAIL', 'Support email'),
    phone: v('LEGAL_PHONE', 'Support phone'),
    gstin: process.env.LEGAL_GSTIN?.trim() || '',
    city: v('LEGAL_CITY', 'City for courts'),
    grievance: v('LEGAL_GRIEVANCE_OFFICER', 'Grievance officer name'),
    // When the pages were last changed; set it when you publish an edit.
    updated: process.env.LEGAL_UPDATED?.trim() || '27 December 2026',
    // Until a lawyer has read them, the pages say they are a draft.
    reviewed: process.env.LEGAL_REVIEWED === 'yes',
    currency: process.env.BILLING_CURRENCY || 'INR',
  };
}

export function prices() {
  return PLANS.map((p) => {
    const n = Number(process.env[PRICE_ENV[p.value as keyof typeof PRICE_ENV]]);
    return { label: p.label, price: Number.isFinite(n) && n > 0 ? n : null };
  });
}
