import { revokeStream } from "../../socket/account.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../db/prisma.js";

interface CreateRefreshSessionInput {
    userId: string;
    tokenHash: string;
    familyId: string;
    expiresAt: Date;
}

interface RotateRefreshSessionInput {
    oldTokenHash: string;
    newTokenHash: string;
    newExpiresAt: Date;
}

export const createRefreshSession = async (
    data: CreateRefreshSessionInput
) => {
    return prisma.refreshSession.create({
        data: {
            userId: data.userId,
            tokenHash: data.tokenHash,
            familyId: data.familyId,
            expiresAt: data.expiresAt,
        }
    });
}

export const findRefreshSession = async (tokenHash: string) => {
    return prisma.refreshSession.findUnique({
        where: {
            tokenHash
        }
    })
}

async function lockRefreshFamily(tx: Prisma.TransactionClient, familyId: string) {
    await tx.$queryRaw`
        SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${familyId}, 641103))
    `;
}

function revokeActiveSessions(tx: Prisma.TransactionClient, familyId: string, now: Date) {
    return tx.refreshSession.updateMany({
        where: { familyId, revokedAt: null },
        data: { revokedAt: now },
    });
}

export const revokeRefreshFamily = async (tokenHash: string) => {
    const session = await findRefreshSession(tokenHash);
    if (!session) return;

    await prisma.$transaction(async tx => {
        await lockRefreshFamily(tx, session.familyId);
        // Rotation may have committed a successor while logout was waiting.
        await revokeActiveSessions(tx, session.familyId, new Date());
    });
    revokeStream(session.familyId);
};

export const rotateRefreshSession = async (data: RotateRefreshSessionInput) => {
    const session = await findRefreshSession(data.oldTokenHash);
    if (!session) return { status: "NOT_FOUND" as const };

    const result = await prisma.$transaction(async tx => {
        await lockRefreshFamily(tx, session.familyId);
        const current = await tx.refreshSession.findUnique({ where: { id: session.id } });
        if (!current) return { status: "NOT_FOUND" as const };

        const now = new Date();
        if (current.revokedAt !== null) {
            await revokeActiveSessions(tx, current.familyId, now);
            return { status: "REUSED" as const };
        }
        if (current.expiresAt <= now) return { status: "EXPIRED" as const };

        await tx.refreshSession.update({
            where: { id: current.id },
            data: { revokedAt: now },
        });
        await tx.refreshSession.create({
            data: {
                userId: current.userId,
                tokenHash: data.newTokenHash,
                familyId: current.familyId,
                expiresAt: data.newExpiresAt,
            },
        });
        return {
            status: "ROTATED" as const,
            userId: current.userId,
            familyId: current.familyId,
        };
    });
    if (result.status === "REUSED") revokeStream(session.familyId);
    return result;
};
