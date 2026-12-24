import type { User as TgUser } from "grammy/types";
import { prisma } from "../lib/prisma";

export interface TgIdentity {
  id: number | string;
  username?: string;
  first_name?: string;
  last_name?: string;
}

/** Create or refresh a user from Telegram identity data. */
export async function upsertUser(from: TgIdentity | TgUser) {
  const tgId = String(from.id);
  const data = {
    username: from.username ?? null,
    firstName: from.first_name ?? null,
    lastName: from.last_name ?? null,
  };
  return prisma.user.upsert({
    where: { tgId },
    create: { tgId, ...data },
    update: data,
  });
}

export function displayName(u: { username?: string | null; firstName?: string | null; tgId?: string }): string {
  if (u.username) return "@" + u.username;
  return u.firstName || "a seller";
}
