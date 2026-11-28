import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { asGuardian } from "../auth/identity.js";
import { logAudit } from "../lib/audit.js";
import { attendanceMonth, receiptFor, studentDetail, studentSummary, upcomingForStudent } from "../lib/studentView.js";
import { ensurePaymentLink, PaymentUnavailableError } from "../lib/payments.js";

/**
 * The parent/guardian portal. A guardian's children are every active
 * Student whose guardianEmail is the guardian's login email — at any
 * institute — so one login covers all of them. Guardians see their
 * children's data whether or not portal consent has been given (consent
 * gates the *student's* own login), and can give or withdraw that consent
 * here instead of with emailed codes.
 */
export default async function guardianRoutes(fastify: FastifyInstance) {
  fastify.addHook("preHandler", fastify.authenticate);
  fastify.addHook("preHandler", fastify.requireGuardian);

  async function guardianEmail(guardianAccountId: string) {
    const g = await prisma.guardianAccount.findUniqueOrThrow({ where: { id: guardianAccountId }, select: { email: true } });
    return g.email;
  }

  async function childIds(guardianAccountId: string) {
    const email = await guardianEmail(guardianAccountId);
    const rows = await prisma.student.findMany({
      where: { guardianEmail: { equals: email, mode: "insensitive" }, isActive: true },
      select: { id: true },
      orderBy: { name: "asc" },
    });
    return rows.map((r) => r.id);
  }

  async function ownChild(request: { user: unknown }, reply: FastifyReply, studentId: string) {
    const { guardianAccountId } = asGuardian(request.user as never);
    const ids = await childIds(guardianAccountId);
    if (!ids.includes(studentId)) {
      reply.code(404).send({ error: "Not found" });
      return false;
    }
    return true;
  }

  fastify.get("/children", async (request) => {
    const { guardianAccountId } = asGuardian(request.user);
    const ids = await childIds(guardianAccountId);
    return Promise.all(ids.map((id) => studentSummary(id)));
  });

  fastify.get("/upcoming", async (request) => {
    const { guardianAccountId } = asGuardian(request.user);
    const ids = await childIds(guardianAccountId);
    const lists = await Promise.all(
      ids.map(async (id) => {
        const s = await prisma.student.findUniqueOrThrow({ where: { id }, select: { id: true, name: true } });
        return (await upcomingForStudent(id)).map((x) => ({ ...x, child: s }));
      })
    );
    return lists.flat().sort((a, b) => a.date.getTime() - b.date.getTime() || a.startTime.localeCompare(b.startTime));
  });

  fastify.get("/children/:studentId", async (request, reply) => {
    const { studentId } = request.params as { studentId: string };
    if (!(await ownChild(request, reply, studentId))) return;
    return studentDetail(studentId);
  });

  fastify.get("/children/:studentId/calendar", async (request, reply) => {
    const { studentId } = request.params as { studentId: string };
    const { month } = request.query as { month?: string };
    if (!(await ownChild(request, reply, studentId))) return;
    return attendanceMonth(studentId, month ?? new Date().toISOString().slice(0, 7));
  });

  fastify.get("/children/:studentId/upcoming", async (request, reply) => {
    const { studentId } = request.params as { studentId: string };
    if (!(await ownChild(request, reply, studentId))) return;
    return upcomingForStudent(studentId);
  });

  // Give or withdraw the child's own portal access. The guardian is signed
  // in with their email, which is the same proof the emailed code gave.
  fastify.post("/children/:studentId/consent", async (request, reply) => {
    const { studentId } = request.params as { studentId: string };
    const { grant } = z.object({ grant: z.boolean() }).parse(request.body);
    if (!(await ownChild(request, reply, studentId))) return;
    const student = await prisma.student.update({
      where: { id: studentId },
      data: grant
        ? { consentStatus: "CONFIRMED", consentConfirmedAt: new Date(), consentRevokedAt: null }
        : { consentStatus: "REVOKED", consentRevokedAt: new Date() },
      select: { id: true, instituteId: true, consentStatus: true },
    });
    await logAudit({
      actor: request.user,
      instituteId: student.instituteId,
      action: grant ? "consent.confirm" : "consent.revoke",
      entityType: "Student",
      entityId: studentId,
      metadata: { via: "guardian-portal" },
    });
    return { consentStatus: student.consentStatus };
  });

  fastify.post("/invoices/:invoiceId/pay", async (request, reply) => {
    const { invoiceId } = request.params as { invoiceId: string };
    const invoice = await prisma.feeInvoice.findUnique({ where: { id: invoiceId }, select: { studentId: true } });
    if (!invoice || !(await ownChild(request, reply, invoice.studentId))) {
      if (!reply.sent) reply.code(404).send({ error: "Not found" });
      return;
    }
    try {
      return await ensurePaymentLink(invoiceId);
    } catch (err) {
      if (err instanceof PaymentUnavailableError) return reply.code(409).send({ error: err.message });
      request.log.error(err);
      return reply.code(502).send({ error: "Couldn't start the payment. Please try again in a moment." });
    }
  });

  fastify.get("/payments/:paymentId/receipt", async (request, reply) => {
    const { paymentId } = request.params as { paymentId: string };
    const receipt = await receiptFor(paymentId);
    if (!receipt || !(await ownChild(request, reply, receipt.studentId))) {
      if (!reply.sent) reply.code(404).send({ error: "Not found" });
      return;
    }
    return receipt;
  });
}
