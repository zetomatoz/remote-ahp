import { createServer } from 'node:http';
import { once } from 'node:events';
import { AssertionError, strictEqual } from 'node:assert';

// The missing authorization check is intentional. Listen on loopback only.
const app = createServer((request, response) => {
    response.writeHead(request.url === '/report' ? 200 : 404);
    response.end();
});

app.listen(0, '127.0.0.1');
await once(app, 'listening');
try {
    const address = app.address();
    if (!address || typeof address === 'string') throw Error('Missing HTTP port');
    const response = await fetch(`http://127.0.0.1:${address.port}/report`);
    try {
        strictEqual(response.status, 401);
    } catch (error) {
        if (!(error instanceof AssertionError)) throw error;
        console.error(`AnonymousGet failed: expected HTTP ${error.expected}, received HTTP ${error.actual}`);
        process.exitCode = 2;
    }
} finally {
    app.close();
}
