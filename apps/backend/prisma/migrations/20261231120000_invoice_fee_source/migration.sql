-- AlterTable
ALTER TABLE "FeeInvoice" ADD COLUMN     "feeOrgUnitId" TEXT;

-- AddForeignKey
ALTER TABLE "FeeInvoice" ADD CONSTRAINT "FeeInvoice_feeOrgUnitId_fkey" FOREIGN KEY ("feeOrgUnitId") REFERENCES "OrgUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

