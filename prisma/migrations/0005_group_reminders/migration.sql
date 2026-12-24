-- AlterTable
ALTER TABLE `GroupConfig` ADD COLUMN `lastReminderAt` DATETIME(3) NULL,
    ADD COLUMN `reminderMessageId` INTEGER NULL;
