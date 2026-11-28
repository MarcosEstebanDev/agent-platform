-- AlterTable
ALTER TABLE "run_artifacts" ADD COLUMN     "base_sha" TEXT;

-- AlterTable
ALTER TABLE "tickets" ADD COLUMN     "delivered_run_id" TEXT;
