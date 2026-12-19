import { createServer } from 'node:http';
import { simulation } from "./simulation.js";
import { prisma } from "./db/prisma.js";
import app from './app.js';
import { initializeSocket } from './socket/socket.js';

const port = process.env.PORT || 3000;

const httpServer = createServer(app);

const io = initializeSocket(httpServer);

httpServer.listen(port, () => {
    if (process.env.SIMULATION_ENABLED === "true") {
        const stop = simulation(io);
        let closing = false;
        async function shutdown() {
            if (closing) return;
            closing = true;
            try {
                await stop();
            } catch {
                console.error("Unable to remove all bot quotes. Check them on restart.");
                process.exitCode = 1;
            } finally {
                await io.close();
                await prisma.$disconnect();
            }
        }
        process.once("SIGINT", shutdown);
        process.once("SIGTERM", shutdown);
    }
    console.log(`Server is running on port ${port}`)
})
