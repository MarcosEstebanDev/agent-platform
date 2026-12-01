-- CreateEnum
CREATE TYPE "TicketKind" AS ENUM ('TASK', 'EPIC');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "TicketStatus" ADD VALUE 'PLANNED';
ALTER TYPE "TicketStatus" ADD VALUE 'DELEGATED';

-- AlterTable
ALTER TABLE "tickets" ADD COLUMN     "base_branch" TEXT,
ADD COLUMN     "depends_on_id" TEXT,
ADD COLUMN     "kind" "TicketKind" NOT NULL DEFAULT 'TASK',
ADD COLUMN     "parent_id" TEXT,
ADD COLUMN     "plan" TEXT;

-- CreateIndex
CREATE INDEX "tickets_parent_id_idx" ON "tickets"("parent_id");

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "tickets"("id") ON DELETE SET NULL ON UPDATE CASCADE;
