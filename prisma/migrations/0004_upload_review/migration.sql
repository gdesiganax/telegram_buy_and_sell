-- AlterTable
ALTER TABLE `MediaListing` ADD COLUMN `reviewedAt` DATETIME(3) NULL,
    ADD COLUMN `reviewedByTgId` VARCHAR(32) NULL,
    ADD COLUMN `thumbFileId` VARCHAR(255) NULL;

-- CreateIndex
CREATE INDEX `MediaListing_reviewedAt_createdAt_idx` ON `MediaListing`(`reviewedAt`, `createdAt`);

