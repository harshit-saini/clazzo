-- CreateEnum
CREATE TYPE "NotifyChannel" AS ENUM ('WHATSAPP', 'SMS');

-- CreateEnum
CREATE TYPE "NotificationKind" AS ENUM ('ABSENCE', 'FEE_DUE', 'FEE_OVERDUE', 'CANCELLATION', 'TEST');

-- CreateEnum
CREATE TYPE "NotificationStatus" AS ENUM ('SENT', 'FAILED', 'SKIPPED', 'LOGGED');

-- AlterEnum
ALTER TYPE "PaymentMethod" ADD VALUE 'ONLINE';

-- AlterTable
ALTER TABLE "FeeInvoice" ADD COLUMN     "paymentLinkAmount" DECIMAL(10,2),
ADD COLUMN     "paymentLinkId" TEXT,
ADD COLUMN     "paymentLinkUrl" TEXT;

-- AlterTable
ALTER TABLE "FeePayment" ADD COLUMN     "providerPaymentId" TEXT;

-- AlterTable
ALTER TABLE "Institute" ADD COLUMN     "logo" BYTEA,
ADD COLUMN     "logoMime" TEXT,
ADD COLUMN     "logoUpdatedAt" TIMESTAMP(3),
ADD COLUMN     "notifyAbsence" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "notifyCancellations" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "notifyChannel" "NotifyChannel" NOT NULL DEFAULT 'WHATSAPP',
ADD COLUMN     "notifyFeeReminders" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "onlinePaymentsEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata';

-- CreateTable
CREATE TABLE "GuardianAccount" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GuardianAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "instituteId" TEXT NOT NULL,
    "studentId" TEXT,
    "channel" "NotifyChannel" NOT NULL,
    "kind" "NotificationKind" NOT NULL,
    "to" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" "NotificationStatus" NOT NULL,
    "providerId" TEXT,
    "error" TEXT,
    "dedupeKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "GuardianAccount_email_key" ON "GuardianAccount"("email");

-- CreateIndex
CREATE UNIQUE INDEX "Notification_dedupeKey_key" ON "Notification"("dedupeKey");

-- CreateIndex
CREATE INDEX "Notification_instituteId_createdAt_idx" ON "Notification"("instituteId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "FeePayment_providerPaymentId_key" ON "FeePayment"("providerPaymentId");

-- CreateIndex
CREATE INDEX "Student_guardianEmail_idx" ON "Student"("guardianEmail");

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_instituteId_fkey" FOREIGN KEY ("instituteId") REFERENCES "Institute"("id") ON DELETE CASCADE ON UPDATE CASCADE;

