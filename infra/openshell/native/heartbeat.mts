import { WebSocket, type RawData } from 'ws';

// The pinned Agent Host sends an AHP request to each idle client after 10s
// and closes that connection 20s later if it receives no data.
export function pingId(data: RawData, binary: boolean): number | undefined {
    if (binary || !Buffer.isBuffer(data) || data.length > 512) return;
    try {
        const frame = JSON.parse(data.toString('utf8'));
        if (frame?.jsonrpc === '2.0' && frame.method === 'ping' && Number.isSafeInteger(frame.id) &&
            frame.id > 0 && frame.params?.channel === 'ahp-root://' &&
            Object.keys(frame).length === 4 && Object.keys(frame.params).length === 1) return frame.id;
    } catch { /* The ordinary request handler validates other frames. */ }
}

// Keep responding between requests and after model registration completes.
export function answerHostPings(socket: WebSocket) {
    function receive(data: RawData, binary: boolean) {
        const id = pingId(data, binary);
        if (id === undefined || socket.readyState !== WebSocket.OPEN) return;
        try {
            socket.send(JSON.stringify({ jsonrpc: '2.0', id, result: null }), error => {
                if (error) socket.terminate();
            });
        } catch { socket.terminate(); }
    }
    socket.on('message', receive);
    socket.once('close', () => socket.off('message', receive));
}
