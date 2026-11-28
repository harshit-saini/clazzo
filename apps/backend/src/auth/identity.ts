import { prisma } from "../db.js";

export type Identity =
  | { kind: "STAFF"; userId: string; instituteId: string; role: "OWNER" | "TEACHER" | "ACCOUNTANT" }
  | { kind: "STUDENT"; studentAccountId: string }
  | { kind: "GUARDIAN"; guardianAccountId: string };

/**
 * Resolves a login email to whichever account owns it — a staff User, a
 * StudentAccount, or (only when `includeGuardian` is set, i.e. for logging
 * in) a guardian. Staff and students win over guardians: someone who is
 * both logs in as the former. A guardian needs no signup — being named as
 * the guardian email on any student is enough, and their GuardianAccount is
 * created on first login.
 */
export async function resolveIdentityByEmail(
  email: string,
  { includeGuardian = false, createGuardian = false }: { includeGuardian?: boolean; createGuardian?: boolean } = {}
): Promise<Identity | null> {
  const user = await prisma.user.findUnique({ where: { email } });
  if (user && user.isActive) {
    return { kind: "STAFF", userId: user.id, instituteId: user.instituteId, role: user.role };
  }

  const account = await prisma.studentAccount.findUnique({ where: { email } });
  if (account) {
    return { kind: "STUDENT", studentAccountId: account.id };
  }

  if (!includeGuardian) return null;

  const guardian = await prisma.guardianAccount.findUnique({ where: { email } });
  if (guardian) return { kind: "GUARDIAN", guardianAccountId: guardian.id };

  const child = await prisma.student.findFirst({
    where: { guardianEmail: { equals: email, mode: "insensitive" }, isActive: true },
    select: { guardianName: true },
  });
  if (!child) return null;
  if (!createGuardian) return { kind: "GUARDIAN", guardianAccountId: "" };

  const created = await prisma.guardianAccount.upsert({
    where: { email },
    update: {},
    create: { email, name: child.guardianName?.trim() || "Guardian" },
  });
  return { kind: "GUARDIAN", guardianAccountId: created.id };
}

type StaffIdentity = Extract<Identity, { kind: "STAFF" }>;
type StudentIdentity = Extract<Identity, { kind: "STUDENT" }>;
type GuardianIdentity = Extract<Identity, { kind: "GUARDIAN" }>;

/**
 * Narrows an already-authenticated identity to STAFF. Safe to call in any
 * handler behind the `requireStaff` preHandler, which has already rejected
 * non-staff callers at runtime — this just gives TypeScript the same fact.
 */
export function asStaff(identity: Identity): StaffIdentity {
  if (identity.kind !== "STAFF") {
    throw new Error("Expected a staff identity");
  }
  return identity;
}

/** Same as {@link asStaff}, but for handlers behind `requireStudent`. */
export function asStudent(identity: Identity): StudentIdentity {
  if (identity.kind !== "STUDENT") {
    throw new Error("Expected a student identity");
  }
  return identity;
}

/** Same as {@link asStaff}, but for handlers behind `requireGuardian`. */
export function asGuardian(identity: Identity): GuardianIdentity {
  if (identity.kind !== "GUARDIAN") {
    throw new Error("Expected a guardian identity");
  }
  return identity;
}
