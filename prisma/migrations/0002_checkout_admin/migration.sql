-- DropIndex
DROP INDEX `User_paystackCustomerCode_key` ON `User`;

-- DropIndex
DROP INDEX `MediaOrder_buyerTgId_status_totalKobo_idx` ON `MediaOrder`;

-- AlterTable
ALTER TABLE `User` DROP COLUMN `dvaAccountName`,
    DROP COLUMN `dvaAccountNumber`,
    DROP COLUMN `dvaBankName`,
    DROP COLUMN `paystackCustomerCode`,
    ADD COLUMN `banReason` VARCHAR(500) NULL,
    ADD COLUMN `bannedAt` DATETIME(3) NULL,
    ADD COLUMN `bannedByTgId` VARCHAR(32) NULL,
    ADD COLUMN `role` ENUM('USER', 'ADMIN') NOT NULL DEFAULT 'USER';

-- AlterTable
ALTER TABLE `MediaListing` ADD COLUMN `ownershipConfirmedAt` DATETIME(3) NULL,
    ADD COLUMN `removedByTgId` VARCHAR(32) NULL,
    ADD COLUMN `removedReason` VARCHAR(500) NULL,
    MODIFY `status` ENUM('ACTIVE', 'PAUSED', 'DELETED', 'REMOVED') NOT NULL DEFAULT 'ACTIVE';

-- AlterTable
ALTER TABLE `MediaOrder` DROP COLUMN `dvaAccountName`,
    DROP COLUMN `dvaAccountNumber`,
    DROP COLUMN `dvaBankName`,
    ADD COLUMN `authorizationUrl` VARCHAR(255) NULL,
    ADD COLUMN `paymentChannel` VARCHAR(32) NULL,
    ADD COLUMN `payoutApprovedAt` DATETIME(3) NULL,
    ADD COLUMN `payoutApprovedBy` VARCHAR(32) NULL,
    ADD COLUMN `payoutMethod` ENUM('PAYSTACK', 'MANUAL') NULL,
    ADD COLUMN `payoutNote` VARCHAR(500) NULL,
    ADD COLUMN `paystackAccessCode` VARCHAR(64) NULL,
    ADD COLUMN `refundAmountKobo` INTEGER NULL,
    ADD COLUMN `refundReason` VARCHAR(500) NULL,
    ADD COLUMN `refundStatus` ENUM('PENDING', 'PROCESSED', 'FAILED') NULL,
    ADD COLUMN `refundedAt` DATETIME(3) NULL,
    ADD COLUMN `refundedByTgId` VARCHAR(32) NULL,
    MODIFY `status` ENUM('PENDING', 'PAID', 'DELIVERED', 'FAILED', 'REFUNDED') NOT NULL DEFAULT 'PENDING',
    MODIFY `payoutStatus` ENUM('PENDING', 'PROCESSING', 'TRANSFERRED', 'FAILED', 'CANCELLED') NOT NULL DEFAULT 'PENDING';

-- CreateTable
CREATE TABLE `Dispute` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `orderReference` VARCHAR(64) NOT NULL,
    `openedByTgId` VARCHAR(32) NOT NULL,
    `reason` VARCHAR(1000) NOT NULL,
    `source` VARCHAR(16) NOT NULL DEFAULT 'BUYER',
    `status` ENUM('OPEN', 'REFUNDED', 'REJECTED') NOT NULL DEFAULT 'OPEN',
    `resolutionNote` VARCHAR(1000) NULL,
    `resolvedByTgId` VARCHAR(32) NULL,
    `resolvedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `Dispute_status_createdAt_idx`(`status`, `createdAt`),
    INDEX `Dispute_orderReference_idx`(`orderReference`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Report` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `shortCode` VARCHAR(16) NOT NULL,
    `reporterTgId` VARCHAR(32) NOT NULL,
    `reason` VARCHAR(500) NOT NULL,
    `status` ENUM('OPEN', 'ACTIONED', 'DISMISSED') NOT NULL DEFAULT 'OPEN',
    `resolvedByTgId` VARCHAR(32) NULL,
    `resolvedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `Report_status_createdAt_idx`(`status`, `createdAt`),
    UNIQUE INDEX `Report_shortCode_reporterTgId_key`(`shortCode`, `reporterTgId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `User_role_idx` ON `User`(`role`);

-- CreateIndex
CREATE INDEX `User_bannedAt_idx` ON `User`(`bannedAt`);

-- CreateIndex
CREATE INDEX `MediaListing_status_createdAt_idx` ON `MediaListing`(`status`, `createdAt`);

-- CreateIndex
CREATE INDEX `MediaOrder_status_createdAt_idx` ON `MediaOrder`(`status`, `createdAt`);

-- CreateIndex
CREATE INDEX `AuditEvent_createdAt_idx` ON `AuditEvent`(`createdAt`);

