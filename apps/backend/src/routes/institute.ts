import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { asStaff } from "../auth/identity.js";
import { logAudit } from "../lib/audit.js";
import { isValidTimeZone } from "../lib/dates.js";
import { forgetInstituteTimezone, logoUrlFor } from "../lib/institute.js";
import { notifyGuardian, runFeeReminders } from "../lib/notify.js";
import { messagingConfigured, toE164 } from "../messaging/twilio.js";
import { paymentsConfigured } from "../payments/razorpay.js";

const updateInstituteSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    timezone: z.string().refine(isValidTimeZone, "Unknown time zone"),
    notifyChannel: z.enum(["WHATSAPP", "SMS"]),
    notifyAbsence: z.boolean(),
    notifyFeeReminders: z.boolean(),
    notifyCancellations: z.boolean(),
    onlinePaymentsEnabled: z.boolean(),
  })
  .partial();

const MAX_LOGO_BYTES = 300 * 1024;
// Raster only — an uploaded SVG could carry script.
const LOGO_TYPES: Record<string, (b: Buffer) => boolean> = {
  "image/png": (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  "image/jpeg": (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  "image/webp": (b) => b.subarray(0, 4).toString("ascii") === "RIFF" && b.subarray(8, 12).toString("ascii") === "WEBP",
};

const settingsSelect = {
  id: true,
  name: true,
  type: true,
  timezone: true,
  logoUpdatedAt: true,
  notifyChannel: true,
  notifyAbsence: true,
  notifyFeeReminders: true,
  notifyCancellations: true,
  onlinePaymentsEnabled: true,
} as const;

function present(i: { logoUpdatedAt: Date | null; id: string; notifyChannel: "WHATSAPP" | "SMS" } & Record<string, unknown>) {
  const { logoUpdatedAt, ...rest } = i;
  return {
    ...rest,
    logoUrl: logoUrlFor({ id: i.id, logoUpdatedAt }),
    // What the server is actually able to do, so the UI can explain why a
    // switch has no effect yet.
    providers: {
      whatsapp: messagingConfigured("WHATSAPP"),
      sms: messagingConfigured("SMS"),
      onlinePayments: paymentsConfigured(),
    },
  };
}

export default async function instituteRoutes(fastify: FastifyInstance) {
  fastify.addHook("preHandler", fastify.authenticate);
  fastify.addHook("preHandler", fastify.requireStaff);

  fastify.get("/", async (request) => {
    const { instituteId } = asStaff(request.user);
    return present(await prisma.institute.findUniqueOrThrow({ where: { id: instituteId }, select: settingsSelect }));
  });

  // Owner-only settings: name (printed on every email/message), time zone,
  // parent notifications and online payments.
  fastify.patch("/", { preHandler: fastify.requireOwner }, async (request) => {
    const staff = asStaff(request.user);
    const body = updateInstituteSchema.parse(request.body);

    const institute = await prisma.institute.update({ where: { id: staff.instituteId }, data: body, select: settingsSelect });
    if (body.timezone) forgetInstituteTimezone(staff.instituteId);

    await logAudit({
      actor: staff,
      instituteId: staff.instituteId,
      action: "institute.update",
      entityType: "Institute",
      entityId: staff.instituteId,
      metadata: body,
    });

    return present(institute);
  });

  // Logo arrives as a data URL from the browser (no multipart plugin needed).
  fastify.put("/logo", { preHandler: fastify.requireOwner, bodyLimit: 600 * 1024 }, async (request, reply) => {
    const staff = asStaff(request.user);
    const { dataUrl } = z.object({ dataUrl: z.string().max(560 * 1024) }).parse(request.body);
    const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
    if (!m) return reply.code(400).send({ error: "Upload a PNG, JPG or WebP image." });
    const bytes = Buffer.from(m[2], "base64");
    if (bytes.length > MAX_LOGO_BYTES) return reply.code(400).send({ error: "The logo must be under 300 KB." });
    if (!LOGO_TYPES[m[1]](bytes)) return reply.code(400).send({ error: "That file isn't a valid image." });

    const institute = await prisma.institute.update({
      where: { id: staff.instituteId },
      data: { logo: bytes, logoMime: m[1], logoUpdatedAt: new Date() },
      select: settingsSelect,
    });
    await logAudit({ actor: staff, instituteId: staff.instituteId, action: "institute.logo", entityType: "Institute", entityId: staff.instituteId });
    return present(institute);
  });

  fastify.delete("/logo", { preHandler: fastify.requireOwner }, async (request) => {
    const staff = asStaff(request.user);
    const institute = await prisma.institute.update({
      where: { id: staff.instituteId },
      data: { logo: null, logoMime: null, logoUpdatedAt: null },
      select: settingsSelect,
    });
    return present(institute);
  });

  // ── Notification log & tools ─────────────────────────────────────────
  fastify.get("/notifications", { preHandler: fastify.requireOwnerOrAccountant }, async (request) => {
    const { instituteId } = asStaff(request.user);
    const q = request.query as { take?: string; skip?: string };
    const take = Math.min(Math.max(Number.parseInt(q.take ?? "", 10) || 30, 1), 100);
    const skip = Math.max(Number.parseInt(q.skip ?? "", 10) || 0, 0);
    const [items, total] = await Promise.all([
      prisma.notification.findMany({ where: { instituteId }, orderBy: { createdAt: "desc" }, take, skip }),
      prisma.notification.count({ where: { instituteId } }),
    ]);
    const studentIds = [...new Set(items.map((i) => i.studentId).filter(Boolean))] as string[];
    const students = await prisma.student.findMany({ where: { id: { in: studentIds } }, select: { id: true, name: true } });
    const names = new Map(students.map((s) => [s.id, s.name]));
    return { items: items.map((i) => ({ ...i, studentName: i.studentId ? names.get(i.studentId) ?? null : null })), total };
  });

  fastify.post("/notifications/test", { preHandler: fastify.requireOwner }, async (request, reply) => {
    const staff = asStaff(request.user);
    const { phone } = z.object({ phone: z.string().min(6).max(20) }).parse(request.body);
    if (!toE164(phone)) return reply.code(400).send({ error: "That doesn't look like a mobile number." });
    const institute = await prisma.institute.findUniqueOrThrow({ where: { id: staff.instituteId }, select: { name: true } });
    const result = await notifyGuardian({
      instituteId: staff.instituteId,
      studentId: "",
      kind: "TEST",
      body: `${institute.name}: this is a test message from Clazzo. Parent notifications are working.`,
      templateVars: [institute.name],
      toOverride: phone,
    });
    return result;
  });

  // Runs the fee-reminder sweep now instead of waiting for the next tick.
  fastify.post("/notifications/run-reminders", { preHandler: fastify.requireOwner }, async () => {
    return { queued: await runFeeReminders() };
  });
}
