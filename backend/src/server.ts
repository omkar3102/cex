import { createServer } from 'node:http';
import app from './app.js';
import { initializeSocket } from './socket/socket.js';

const port = process.env.PORT || 3000;

const httpServer = createServer(app);

initializeSocket(httpServer);

httpServer.listen(port, () => {
    console.log(`Server is running on port ${port}`)
})
