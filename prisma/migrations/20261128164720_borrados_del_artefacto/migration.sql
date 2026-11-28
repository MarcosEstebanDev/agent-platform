-- AlterTable
ALTER TABLE "run_artifacts" ADD COLUMN     "deleted" JSONB NOT NULL DEFAULT '[]';
