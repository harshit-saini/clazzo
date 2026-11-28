import type { FastifyInstance } from "fastify";
import { prisma } from "../db.js";
import { messagingConfigured } from "../messaging/twilio.js";
import { paymentsConfigured, verifyWebhookSignature } from "../payments/razorpay.js";
import { recordOnlinePayment } from "../lib/payments.js";

/** Unauthenticated endpoints: logos (shown on emails, receipts, login), feature flags, and gateway webhooks. */
export default async function publicRoutes(fastify: FastifyInstance) {
  fastify.get("/public/institutes/:id/logo", async (request, reply) => {
    const { id } = request.params as { id: string };
    const row = await prisma.institute.findUnique({ where: { id }, select: { logo: true, logoMime: true, logoUpdatedAt: true } });
    if (!row?.logo || !row.logoMime) return reply.code(404).send({ error: "No logo" });
    return reply
      .header("Content-Type", row.logoMime)
      .header("Cache-Control", "public, max-age=86400")
      .header("X-Content-Type-Options", "nosniff")
      .header("Content-Security-Policy", "default-src 'none'")
      .header("Cross-Origin-Resource-Policy", "cross-origin")
      .send(Buffer.from(row.logo));
  });

  fastify.get("/config", async () => ({
    onlinePayments: paymentsConfigured(),
    messaging: { whatsapp: messagingConfigured("WHATSAPP"), sms: messagingConfigured("SMS") },
  }));

  // Razorpay calls this when a payment link is paid. The signature is an
  // HMAC of the exact raw body, so the JSON is parsed by hand after checking it.
  fastify.register(async (scope) => {
    scope.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => done(null, body));
    scope.post("/webhooks/razorpay", { bodyLimit: 256 * 1024 }, async (request, reply) => {
      const raw = request.body as string;
      const signature = request.headers["x-razorpay-signature"];
      if (!verifyWebhookSignature(raw, typeof signature === "string" ? signature : undefined)) {
        return reply.code(400).send({ error: "Invalid signature" });
      }
      let event;
      try {
        event = JSON.parse(raw);
      } catch {
        return reply.code(400).send({ error: "Invalid JSON" });
      }
      const result = await recordOnlinePayment(event);
      return reply.send({ result });
    });
  });
}
