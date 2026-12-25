-- AlterTable
ALTER TABLE `MediaListing` ADD COLUMN `lastRepostedAt` DATETIME(3) NULL,
    ADD COLUMN `previewFileId` VARCHAR(255) NULL;

-- CreateIndex
CREATE INDEX `MediaListing_status_lastRepostedAt_idx` ON `MediaListing`(`status`, `lastRepostedAt`);

