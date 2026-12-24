-- AlterTable
ALTER TABLE `MediaListing` ADD COLUMN `photoCount` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `videoCount` INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE `MediaItem` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `listingId` INTEGER NOT NULL,
    `position` INTEGER NOT NULL,
    `mediaType` ENUM('PHOTO', 'VIDEO') NOT NULL,
    `fileId` VARCHAR(255) NOT NULL,
    `thumbFileId` VARCHAR(255) NULL,
    `storageMessageId` INTEGER NULL,
    `sizeBytes` INTEGER NULL,

    UNIQUE INDEX `MediaItem_listingId_position_key`(`listingId`, `position`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `MediaItem` ADD CONSTRAINT `MediaItem_listingId_fkey` FOREIGN KEY (`listingId`) REFERENCES `MediaListing`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;


-- Backfill: every existing listing becomes a one-item post.
INSERT INTO `MediaItem` (`listingId`, `position`, `mediaType`, `fileId`, `thumbFileId`, `storageMessageId`)
SELECT `id`, 0, `mediaType`, `fileId`, `thumbFileId`, `storageMessageId` FROM `MediaListing`;

UPDATE `MediaListing` SET
    `photoCount` = IF(`mediaType` = 'PHOTO', 1, 0),
    `videoCount` = IF(`mediaType` = 'VIDEO', 1, 0);
