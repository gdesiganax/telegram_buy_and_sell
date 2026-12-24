-- AlterTable
ALTER TABLE `MediaOrder` ADD COLUMN `withdrawalId` INTEGER NULL;

-- CreateTable
CREATE TABLE `Withdrawal` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `sellerTgId` VARCHAR(32) NOT NULL,
    `amountKobo` INTEGER NOT NULL,
    `orderCount` INTEGER NOT NULL,
    `status` ENUM('REQUESTED', 'PROCESSING', 'PAID', 'FAILED', 'REJECTED') NOT NULL DEFAULT 'REQUESTED',
    `bankCode` VARCHAR(16) NOT NULL,
    `bankName` VARCHAR(128) NULL,
    `accountNumber` VARCHAR(16) NOT NULL,
    `accountName` VARCHAR(191) NOT NULL,
    `method` ENUM('PAYSTACK', 'MANUAL') NULL,
    `payoutReference` VARCHAR(64) NULL,
    `approvedByTgId` VARCHAR(32) NULL,
    `approvedAt` DATETIME(3) NULL,
    `note` VARCHAR(500) NULL,
    `failureReason` VARCHAR(500) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Withdrawal_payoutReference_key`(`payoutReference`),
    INDEX `Withdrawal_sellerTgId_status_idx`(`sellerTgId`, `status`),
    INDEX `Withdrawal_status_createdAt_idx`(`status`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `MediaOrder_withdrawalId_idx` ON `MediaOrder`(`withdrawalId`);

