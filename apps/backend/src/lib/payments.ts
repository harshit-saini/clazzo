import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { cancelPaymentLink, createPaymentLink, paymentsConfigured } from "../payments/razorpay.js";
import { toE164 } from "../messaging/twilio.js";
import { recalculateInvoiceStatus, remainingOf } from "./invoices.js";
import { logAudit } from "./audit.js";
import { todayIn } from "./dates.js";

export class PaymentUnavailableError extends Error {
  statusCode = 409;
}

/** Whether online payment can be offered for invoices of this institute. */
export function onlinePaymentsAvailable(institute: { onlinePaymentsEnabled: boolean }): boolean {
  return institute.onlinePaymentsEnabled && paymentsConfigured();
}

/**
 * The payment link for an invoice's current balance — reused while the
 * balance is unchanged, replaced (and the old one cancelled) when a partial
 * payment has changed what's owed, so nobody can pay the old amount twice.
 */
export async function ensurePaymentLink(invoiceId: string): Promise<{ url: string; amount: string }> {
  const invoice = await prisma.feeInvoice.findUniqueOrThrow({
    where: { id: invoiceId },
    include: { payments: true, student: { include: { institute: true } } },
  });
  const institute = invoice.student.institute;
  if (!paymentsConfigured()) throw new PaymentUnavailableError("Online payments aren't set up yet.");
  if (!institute.onlinePaymentsEnabled) throw new PaymentUnavailableError("This institute doesn't take online payments.");
  if (invoice.status === "CANCELLED") throw new PaymentUnavailableError("This invoice has been cancelled.");

  const remaining = remainingOf(invoice);
  if (remaining.lte(0)) throw new PaymentUnavailableError("This invoice is already paid.");

  if (invoice.paymentLinkUrl && invoice.paymentLinkAmount && new Prisma.Decimal(invoice.paymentLinkAmount).eq(remaining)) {
    return { url: invoice.paymentLinkUrl, amount: remaining.toFixed(2) };
  }
  if (invoice.paymentLinkId) await cancelPaymentLink(invoice.paymentLinkId);

  const label = invoice.period ? `fees for ${invoice.period}` : "fees";
  const appUrl = (process.env.PUBLIC_APP_URL || process.env.FRONTEND_ORIGIN?.split(",")[0] || "").replace(/\/$/, "");
  const link = await createPaymentLink({
    amountPaise: Math.round(Number(remaining) * 100),
    description: `${institute.name}: ${invoice.student.name} ${label}`,
    referenceId: invoice.id,
    customer: {
      name: invoice.student.guardianName || invoice.student.name,
      email: invoice.student.guardianEmail,
      contact: toE164(invoice.student.guardianPhone ?? invoice.student.phone),
    },
    callbackUrl: appUrl ? `${appUrl}/payment/complete` : undefined,
    notes: { invoiceId: invoice.id, instituteId: institute.id },
  });

  await prisma.feeInvoice.update({
    where: { id: invoice.id },
    data: { paymentLinkId: link.id, paymentLinkUrl: link.short_url, paymentLinkAmount: remaining },
  });
  return { url: link.short_url, amount: remaining.toFixed(2) };
}

interface RazorpayPaidEvent {
  event: string;
  payload?: {
    payment_link?: { entity?: { id?: string; notes?: Record<string, string> } };
    payment?: { entity?: { id?: string; amount?: number; method?: string } };
  };
}

/**
 * Records a completed online payment. Idempotent on the gateway payment id
 * (unique column), so Razorpay re-delivering the same webhook is harmless.
 */
export async function recordOnlinePayment(event: RazorpayPaidEvent): Promise<"recorded" | "duplicate" | "ignored"> {
  if (event.event !== "payment_link.paid") return "ignored";
  const linkId = event.payload?.payment_link?.entity?.id;
  const payment = event.payload?.payment?.entity;
  if (!linkId || !payment?.id || !payment.amount) return "ignored";

  const invoice = await prisma.feeInvoice.findFirst({
    where: { OR: [{ paymentLinkId: linkId }, { id: event.payload?.payment_link?.entity?.notes?.invoiceId ?? "__none__" }] },
    include: { student: { include: { institute: { select: { id: true, timezone: true } } } } },
  });
  if (!invoice) return "ignored";

  const existing = await prisma.feePayment.findUnique({ where: { providerPaymentId: payment.id } });
  if (existing) return "duplicate";

  try {
    await prisma.$transaction(async (tx) => {
      await tx.feePayment.create({
        data: {
          invoiceId: invoice.id,
          amount: new Prisma.Decimal(payment.amount!).div(100),
          method: "ONLINE",
          notes: `Paid online${payment.method ? ` (${payment.method})` : ""} · Razorpay ${payment.id}`,
          providerPaymentId: payment.id,
        },
      });
      // The link is spent; a fresh one is made if anything is still owed.
      await tx.feeInvoice.update({ where: { id: invoice.id }, data: { paymentLinkId: null, paymentLinkUrl: null, paymentLinkAmount: null } });
      await recalculateInvoiceStatus(invoice.id, tx, todayIn(invoice.student.institute.timezone));
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return "duplicate";
    throw err;
  }

  await logAudit({
    actor: "SYSTEM",
    instituteId: invoice.student.institute.id,
    action: "payment.online",
    entityType: "FeeInvoice",
    entityId: invoice.id,
    metadata: { amount: payment.amount / 100, providerPaymentId: payment.id },
  });
  return "recorded";
}
