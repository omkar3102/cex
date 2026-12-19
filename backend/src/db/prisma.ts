import "dotenv/config";

import { PrismaPg } from "@prisma/adapter-pg";
import {PrismaClient} from "../generated/prisma/client.js";

const adapter = new PrismaPg({
    connectionTimeoutMillis: 5000,
    connectionString: process.env.DATABASE_URL!,
});

export const prisma = new PrismaClient({
    adapter,
})