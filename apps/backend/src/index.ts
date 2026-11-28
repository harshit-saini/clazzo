import "dotenv/config";
import Fastify, { type FastifyError } from "fastify";
import cors from "@fastify/cors";
import { ZodError } from "zod";

import authPlugin from "./plugins/auth.js";
import authRoutes from "./routes/auth.js";
import staffRoutes from "./routes/staff.js";
import studentRoutes from "./routes/students.js";
import courseRoutes from "./routes/courses.js";
import scheduleRoutes from "./routes/schedule.js";
import attendanceRoutes from "./routes/attendance.js";
import feeRoutes from "./routes/fees.js";
import structureRoutes from "./routes/structure.js";
import studentPortalRoutes from "./routes/studentPortal.js";
import consentRoutes from "./routes/consent.js";
import dashboardRoutes from "./routes/dashboard.js";
import instituteRoutes from "./routes/institute.js";
import guardianRoutes from "./routes/guardian.js";
import reportRoutes from "./routes/reports.js";
import publicRoutes from "./routes/public.js";
import { startNotificationScheduler } from "./lib/notify.js";

const app = Fastify({ logger: true });

app.setErrorHandler((error: FastifyError | ZodError, _request, reply) => {
  if (error instanceof ZodError) {
    return reply.code(400).send({ error: "Validation failed", issues: error.issues });
  }
  app.log.error(error);
  const statusCode = error.statusCode ?? 500;
  return reply.code(statusCode).send({ error: statusCode === 500 ? "Internal server error" : error.message });
});

const allowedOrigins = (process.env.FRONTEND_ORIGIN ?? "http://localhost:5173")
  .split(",")
  .map((origin) => origin.trim().replace(/\/$/, ""))
  .filter(Boolean);

// @fastify/cors only allows GET/HEAD/POST by default (unlike the older
// `cors` package it wraps) — every PUT/PATCH/DELETE mutation in the app
// (fee structures, renames, archiving, ...) was being CORS-blocked in a
// real browser without this, even though it worked fine over curl or a
// server-to-server fetch, neither of which enforce CORS.
await app.register(cors, { origin: allowedOrigins, methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] });
await app.register(authPlugin);

app.get("/health", async () => ({ status: "ok" }));

await app.register(authRoutes, { prefix: "/api/auth" });
await app.register(staffRoutes, { prefix: "/api/staff" });
await app.register(studentRoutes, { prefix: "/api/students" });
await app.register(courseRoutes, { prefix: "/api/courses" });
await app.register(scheduleRoutes, { prefix: "/api" });
await app.register(attendanceRoutes, { prefix: "/api" });
await app.register(feeRoutes, { prefix: "/api" });
await app.register(structureRoutes, { prefix: "/api/structure" });
await app.register(studentPortalRoutes, { prefix: "/api/student" });
await app.register(consentRoutes, { prefix: "/api/consent" });
await app.register(dashboardRoutes, { prefix: "/api/dashboard" });
await app.register(instituteRoutes, { prefix: "/api/institute" });
await app.register(guardianRoutes, { prefix: "/api/guardian" });
await app.register(reportRoutes, { prefix: "/api/reports" });
await app.register(publicRoutes, { prefix: "/api" });

const port = Number(process.env.PORT ?? 3001);

app.listen({ port, host: "0.0.0.0" }).then(() => startNotificationScheduler()).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
