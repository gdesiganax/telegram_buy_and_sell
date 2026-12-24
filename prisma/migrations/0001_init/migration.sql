-- CreateTable
CREATE TABLE `User` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `tgId` VARCHAR(32) NOT NULL,
    `username` VARCHAR(64) NULL,
    `firstName` VARCHAR(128) NULL,
    `lastName` VARCHAR(128) NULL,
    `bankCode` VARCHAR(16) NULL,
    `bankName` VARCHAR(128) NULL,
    `accountNumber` VARCHAR(16) NULL,
    `accountName` VARCHAR(191) NULL,
    `transferRecipientCode` VARCHAR(64) NULL,
    `paystackCustomerCode` VARCHAR(64) NULL,
    `dvaBankName` VARCHAR(128) NULL,
    `dvaAccountNumber` VARCHAR(16) NULL,
    `dvaAccountName` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `User_tgId_key`(`tgId`),
    UNIQUE INDEX `User_paystackCustomerCode_key`(`paystackCustomerCode`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `GroupConfig` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `groupChatId` VARCHAR(32) NOT NULL,
    `title` VARCHAR(255) NULL,
    `addedByTgId` VARCHAR(32) NOT NULL,
    `launcherMessageId` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `GroupConfig_groupChatId_key`(`groupChatId`),
    INDEX `GroupConfig_addedByTgId_idx`(`addedByTgId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `MediaListing` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `shortCode` VARCHAR(16) NOT NULL,
    `sellerTgId` VARCHAR(32) NOT NULL,
    `groupChatId` VARCHAR(32) NOT NULL,
    `title` VARCHAR(120) NOT NULL,
    `description` TEXT NULL,
    `priceKobo` INTEGER NOT NULL,
    `fileId` VARCHAR(255) NOT NULL,
    `mediaType` ENUM('PHOTO', 'VIDEO') NOT NULL,
    `status` ENUM('ACTIVE', 'PAUSED', 'DELETED') NOT NULL DEFAULT 'ACTIVE',
    `salesCount` INTEGER NOT NULL DEFAULT 0,
    `groupMessageId` INTEGER NULL,
    `storageMessageId` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `MediaListing_shortCode_key`(`shortCode`),
    INDEX `MediaListing_sellerTgId_createdAt_idx`(`sellerTgId`, `createdAt`),
    INDEX `MediaListing_groupChatId_idx`(`groupChatId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `MediaOrder` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `reference` VARCHAR(64) NOT NULL,
    `mediaShortCode` VARCHAR(16) NOT NULL,
    `buyerTgId` VARCHAR(32) NOT NULL,
    `sellerTgId` VARCHAR(32) NOT NULL,
    `amountKobo` INTEGER NOT NULL,
    `feeKobo` INTEGER NOT NULL,
    `totalKobo` INTEGER NOT NULL,
    `dvaBankName` VARCHAR(128) NULL,
    `dvaAccountNumber` VARCHAR(16) NULL,
    `dvaAccountName` VARCHAR(191) NULL,
    `status` ENUM('PENDING', 'PAID', 'DELIVERED', 'FAILED') NOT NULL DEFAULT 'PENDING',
    `payoutStatus` ENUM('PENDING', 'PROCESSING', 'TRANSFERRED', 'FAILED') NOT NULL DEFAULT 'PENDING',
    `payoutReference` VARCHAR(64) NULL,
    `paystackReference` VARCHAR(128) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `paidAt` DATETIME(3) NULL,
    `deliveredAt` DATETIME(3) NULL,

    UNIQUE INDEX `MediaOrder_reference_key`(`reference`),
    UNIQUE INDEX `MediaOrder_payoutReference_key`(`payoutReference`),
    UNIQUE INDEX `MediaOrder_paystackReference_key`(`paystackReference`),
    INDEX `MediaOrder_buyerTgId_mediaShortCode_status_idx`(`buyerTgId`, `mediaShortCode`, `status`),
    INDEX `MediaOrder_buyerTgId_status_totalKobo_idx`(`buyerTgId`, `status`, `totalKobo`),
    INDEX `MediaOrder_sellerTgId_status_idx`(`sellerTgId`, `status`),
    INDEX `MediaOrder_status_payoutStatus_idx`(`status`, `payoutStatus`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AuditEvent` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `type` VARCHAR(64) NOT NULL,
    `actorTgId` VARCHAR(32) NULL,
    `entityId` VARCHAR(128) NULL,
    `metadata` JSON NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `AuditEvent_type_createdAt_idx`(`type`, `createdAt`),
    INDEX `AuditEvent_entityId_idx`(`entityId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

