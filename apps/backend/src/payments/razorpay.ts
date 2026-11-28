import crypto from "node:crypto";

/**
 * Online fee payment through Razorpay Payment Links (UPI, cards,
 * netbanking, wallets). Configure with:
 *   RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET  — API keys (Dashboard → Settings → API keys)
 *   RAZORPAY_WEBHOOK_SECRET               — secret of a webhook pointed at
 *                                           <API>/api/webhooks/razorpay with the
 *                                           "payment_link.paid" event enabled
 * The payer is sent back to PUBLIC_APP_URL after paying.
 */

export function paymentsConfigured(): boolean {
  return Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET && process.env.RAZORPAY_WEBHOOK_SECRET);
}

const base = () => process.env.RAZORPAY_API_BASE || "https://api.razorpay.com/v1";
const auth = () => `Basic ${Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString("base64")}`;

export interface PaymentLink {
  id: string;
  short_url: string;
  status: string;
}

export async function createPaymentLink(input: {
  amountPaise: number;
  description: string;
  referenceId: string;
  customer: { name: string; email?: string | null; contact?: string | null };
  callbackUrl?: string;
  notes?: Record<string, string>;
}): Promise<PaymentLink> {
  const res = await fetch(`${base()}/payment_links`, {
    method: "POST",
    headers: { Authorization: auth(), "Content-Type": "application/json" },
    body: JSON.stringify({
      amount: input.amountPaise,
      currency: "INR",
      accept_partial: false,
      description: input.description.slice(0, 2048),
      // Razorpay requires reference ids to be unique per link, so suffix the
      // invoice id with a timestamp; the invoice id itself travels in notes.
      reference_id: `${input.referenceId}-${Date.now().toString(36)}`.slice(0, 40),
      customer: {
        name: input.customer.name,
        ...(input.customer.email ? { email: input.customer.email } : {}),
        ...(input.customer.contact ? { contact: input.customer.contact } : {}),
      },
      notify: { sms: false, email: false },
      reminder_enable: false,
      notes: input.notes,
      ...(input.callbackUrl ? { callback_url: input.callbackUrl, callback_method: "get" } : {}),
    }),
  });
  const data = (await res.json().catch(() => ({}))) as PaymentLink & { error?: { description?: string } };
  if (!res.ok || !data.id) throw new Error(data.error?.description ?? `Razorpay returned ${res.status}`);
  return data;
}

export async function cancelPaymentLink(id: string): Promise<void> {
  await fetch(`${base()}/payment_links/${id}/cancel`, { method: "POST", headers: { Authorization: auth() } }).catch(() => undefined);
}

/** Checks the X-Razorpay-Signature header: HMAC-SHA256 of the raw body with the webhook secret. */
export function verifyWebhookSignature(rawBody: string, signature: string | undefined): boolean {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret || !signature) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
