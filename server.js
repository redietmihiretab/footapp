const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const PORT = process.env.PORT || 8080;
const DIR = __dirname;

// Persistent Keep-Alive agents prevent TCP/TLS handshake churn and segment drops
const httpAgent = new http.Agent({ keepAlive: true, keepAliveMsecs: 15000, maxSockets: 64, maxFreeSockets: 16 });
const httpsAgent = new https.Agent({ keepAlive: true, keepAliveMsecs: 15000, maxSockets: 64, maxFreeSockets: 16 });
const MAX_PLAYLIST_BYTES = 5 * 1024 * 1024; // 5 MB safety cap for M3U8 playlists
let cachedIndexHtml = null;

const mimeTypes = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.png': 'image/png',
    '.xml': 'application/xml',
    '.json': 'application/json',
    '.ico': 'image/x-icon',
    '.m3u8': 'application/vnd.apple.mpegurl',
    '.ts': 'video/mp2t'
};

function buildProxyUrl(target, referer, userAgent) {
    return `/proxy/stream?url=${encodeURIComponent(target)}&referer=${encodeURIComponent(referer)}&ua=${encodeURIComponent(userAgent)}`;
}

function rewriteM3U8(playlistBody, effectiveUrl, referer, userAgent) {
    return playlistBody.split(/\r?\n/).map(line => {
        const trimmed = line.trim();
        if (!trimmed) return line;

        // Rewrite URI="..." inside #EXT-X-KEY, #EXT-X-MAP, #EXT-X-MEDIA, etc.
        if (trimmed.startsWith('#')) {
            return line.replace(/URI="([^"]+)"/gi, (match, uri) => {
                try {
                    const resolved = new URL(uri, effectiveUrl).toString();
                    return `URI="${buildProxyUrl(resolved, referer, userAgent)}"`;
                } catch (e) {
                    return match;
                }
            });
        }

        try {
            const fullSegUrl = new URL(trimmed, effectiveUrl).toString();
            return buildProxyUrl(fullSegUrl, referer, userAgent);
        } catch (e) {
            return line;
        }
    }).join('\n');
}

function fetchWithRedirects(targetUrl, headers, maxRedirects = 5) {
    return new Promise((resolve, reject) => {
        if (maxRedirects < 0) return reject(new Error('Too many redirects'));
        try {
            const destUrl = new URL(targetUrl);
            const isHttps = destUrl.protocol === 'https:';
            const client = isHttps ? https : http;
            const agent = isHttps ? httpsAgent : httpAgent;

            const req = client.get(targetUrl, { headers, agent, timeout: 20000 }, (res) => {
                if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                    const redirectUrl = new URL(res.headers.location, targetUrl).toString();
                    res.resume();
                    return resolve(fetchWithRedirects(redirectUrl, headers, maxRedirects - 1));
                }
                resolve({ res, effectiveUrl: targetUrl });
            });

            req.on('timeout', () => {
                req.destroy(new Error('Upstream timeout'));
            });
            req.on('error', reject);
        } catch (e) {
            reject(e);
        }
    });
}

const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', '*');

    if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
    }

    const parsedUrl = new URL(req.url, `http://localhost:${PORT}`);

    // Health check endpoint
    if (parsedUrl.pathname === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', uptime: process.uptime() }));
        return;
    }

    // 1. STREAMING REVERSE PROXY
    if (parsedUrl.pathname === '/proxy/stream') {
        const targetUrl = parsedUrl.searchParams.get('url');
        const referer = parsedUrl.searchParams.get('referer') || '';
        const userAgent = parsedUrl.searchParams.get('ua') || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

        if (!targetUrl) {
            res.writeHead(400, { 'Content-Type': 'text/plain' });
            res.end('Missing target URL');
            return;
        }

        const proxyHeaders = {
            'User-Agent': userAgent,
            'Accept': '*/*',
            'Accept-Encoding': 'identity',
            'Connection': 'keep-alive'
        };
        if (referer) {
            proxyHeaders['Referer'] = referer;
            try { proxyHeaders['Origin'] = new URL(referer).origin; } catch (e) {}
        }

        let clientClosed = false;
        let activeProxyRes = null;
        req.on('close', () => {
            clientClosed = true;
            if (activeProxyRes && !activeProxyRes.destroyed) activeProxyRes.destroy();
        });

        fetchWithRedirects(targetUrl, proxyHeaders)
            .then(({ res: proxyRes, effectiveUrl }) => {
                if (clientClosed) {
                    proxyRes.destroy();
                    return;
                }
                activeProxyRes = proxyRes;

                const contentType = proxyRes.headers['content-type'] || 'application/vnd.apple.mpegurl';
                const isPlaylist = contentType.includes('mpegurl') || effectiveUrl.includes('.m3u8') || targetUrl.includes('.m3u8');

                const responseHeaders = {
                    'Content-Type': isPlaylist ? 'application/vnd.apple.mpegurl' : contentType,
                    'Access-Control-Allow-Origin': '*',
                    'Cache-Control': isPlaylist ? 'no-cache, no-store, must-revalidate' : 'public, max-age=60'
                };
                if (!isPlaylist && proxyRes.headers['content-length']) {
                    responseHeaders['Content-Length'] = proxyRes.headers['content-length'];
                }

                if (isPlaylist) {
                    let playlistBytes = 0;
                    const chunks = [];
                    proxyRes.on('data', chunk => {
                        playlistBytes += chunk.length;
                        if (playlistBytes > MAX_PLAYLIST_BYTES) {
                            proxyRes.destroy(new Error('Playlist exceeds maximum allowed size'));
                            return;
                        }
                        chunks.push(chunk);
                    });
                    proxyRes.on('end', () => {
                        if (clientClosed) return;
                        const playlistBody = Buffer.concat(chunks).toString('utf8');
                        res.writeHead(proxyRes.statusCode || 200, responseHeaders);
                        res.end(rewriteM3U8(playlistBody, effectiveUrl, referer, userAgent));
                    });
                    proxyRes.on('error', (err) => {
                        console.error('Proxy Playlist Read Error:', err.message);
                        if (!res.headersSent) {
                            res.writeHead(502, { 'Content-Type': 'text/plain' });
                            res.end('Bad Gateway: ' + err.message);
                        } else {
                            res.destroy();
                        }
                    });
                } else {
                    res.writeHead(proxyRes.statusCode || 200, responseHeaders);
                    proxyRes.pipe(res);
                    res.on('close', () => {
                        if (!proxyRes.destroyed) proxyRes.destroy();
                    });
                    proxyRes.on('error', (err) => {
                        console.error('Proxy Stream Pipe Error:', err.message);
                        if (!res.destroyed) res.destroy();
                    });
                }
            })
            .catch((err) => {
                console.error('Proxy Error:', err.message);
                if (!res.headersSent && !clientClosed) {
                    res.writeHead(502, { 'Content-Type': 'text/plain' });
                    res.end('Bad Gateway: ' + err.message);
                }
            });
        return;
    }

    // 2. STATIC FILES SERVING
    let reqPath = parsedUrl.pathname;
    if (reqPath === '/' || reqPath === '') reqPath = '/index.html';

    const safePath = path.normalize(path.join(DIR, reqPath));
    if (!safePath.startsWith(DIR)) {
        res.writeHead(403);
        res.end('Access Denied');
        return;
    }

    fs.stat(safePath, (err, stats) => {
        if (err || !stats.isFile()) {
            if (cachedIndexHtml) {
                res.writeHead(200, {
                    'Content-Type': 'text/html; charset=utf-8',
                    'Cache-Control': 'no-cache'
                });
                res.end(cachedIndexHtml);
                return;
            }
            const indexPath = path.join(DIR, 'index.html');
            fs.readFile(indexPath, (readErr, content) => {
                if (readErr) {
                    res.writeHead(404);
                    res.end('404 Not Found');
                    return;
                }
                cachedIndexHtml = content;
                res.writeHead(200, {
                    'Content-Type': 'text/html; charset=utf-8',
                    'Cache-Control': 'no-cache'
                });
                res.end(content);
            });
            return;
        }

        const ext = path.extname(safePath).toLowerCase();
        const contentType = mimeTypes[ext] || 'application/octet-stream';
        const etag = `"${stats.size}-${Math.floor(stats.mtimeMs)}"`;
        const isHtml = ext === '.html';
        const cacheControl = isHtml ? 'no-cache' : 'public, max-age=3600';

        if (req.headers['if-none-match'] === etag) {
            res.writeHead(304, { 'ETag': etag, 'Cache-Control': cacheControl });
            res.end();
            return;
        }

        res.writeHead(200, {
            'Content-Type': contentType,
            'Content-Length': stats.size,
            'ETag': etag,
            'Cache-Control': cacheControl
        });
        const stream = fs.createReadStream(safePath);
        stream.on('error', () => {
            if (!res.headersSent) res.writeHead(500);
            res.end();
        });
        stream.pipe(res);
    });
});

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

server.listen(PORT, '0.0.0.0', () => {
    console.log(`=======================================================`);
    console.log(`  Red8Foot - Server Running on http://localhost:${PORT} `);
    console.log(`=======================================================`);
});
