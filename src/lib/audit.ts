import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { log } from "./logger";

export async function audit(
  type: string,
  opts: { actorTgId?: string | null; entityId?: string | null; metadata?: Record<string, unknown> } = {},
) {
  try {
    await prisma.auditEvent.create({
      data: {
        type,
        actorTgId: opts.actorTgId ?? null,
        entityId: opts.entityId ?? null,
        metadata: (opts.metadata as Prisma.InputJsonValue | undefined) ?? Prisma.JsonNull,
      },
    });
  } catch (err) {
    // Auditing must never break the main flow.
    log.warn("audit write failed", { type, err: String(err) });
  }
}
