const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const PORT = 8080;
const DIR = __dirname;

const mimeTypes = {
    '.html': 'text/html',
    '.css': 'text/css',
    '.js': 'application/javascript',
    '.png': 'image/png',
    '.xml': 'application/xml',
    '.json': 'application/json',
    '.ico': 'image/x-icon',
    '.m3u8': 'application/vnd.apple.mpegurl',
    '.ts': 'video/mp2t'
};

function fetchWithRedirects(targetUrl, headers, maxRedirects = 5) {
    return new Promise((resolve, reject) => {
        if (maxRedirects < 0) return reject(new Error('Too many redirects'));
        try {
            const destUrl = new URL(targetUrl);
            const client = destUrl.protocol === 'https:' ? https : http;
            const req = client.get(targetUrl, { headers, timeout: 12000 }, (res) => {
                if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                    const redirectUrl = new URL(res.headers.location, targetUrl).toString();
                    res.resume();
                    return resolve(fetchWithRedirects(redirectUrl, headers, maxRedirects - 1));
                }
                resolve({ res, effectiveUrl: targetUrl });
            });
            req.on('timeout', () => { req.destroy(); reject(new Error('Upstream timeout')); });
            req.on('error', reject);
        } catch (e) {
            reject(e);
        }
    });
}

const server = http.createServer((req, res) => {
    // Universal CORS headers
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', '*');

    if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
    }

    const parsedUrl = new URL(req.url, `http://localhost:${PORT}`);

    // =========================================================================
    // 1. STREAMING REVERSE PROXY (For TV Browser / PC Preview Testing)
    // =========================================================================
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
            'Accept': '*/*'
        };
        if (referer) {
            proxyHeaders['Referer'] = referer;
            try { proxyHeaders['Origin'] = new URL(referer).origin; } catch (e) {}
        }

        fetchWithRedirects(targetUrl, proxyHeaders)
            .then(({ res: proxyRes, effectiveUrl }) => {
                const contentType = proxyRes.headers['content-type'] || 'application/vnd.apple.mpegurl';
                res.writeHead(proxyRes.statusCode || 200, {
                    'Content-Type': contentType,
                    'Access-Control-Allow-Origin': '*'
                });

                if (contentType.includes('mpegurl') || effectiveUrl.includes('.m3u8') || targetUrl.includes('.m3u8')) {
                    let playlistBody = '';
                    proxyRes.setEncoding('utf8');
                    proxyRes.on('data', chunk => playlistBody += chunk);
                    proxyRes.on('end', () => {
                        const baseUrl = effectiveUrl.substring(0, effectiveUrl.lastIndexOf('/') + 1);
                        const lines = playlistBody.split(/\r?\n/);
                        const rewritten = lines.map(line => {
                            const trimmed = line.trim();
                            if (!trimmed || trimmed.startsWith('#')) return line;
                            const fullSegUrl = trimmed.startsWith('http') ? trimmed : (baseUrl + trimmed);
                            return `/proxy/stream?url=${encodeURIComponent(fullSegUrl)}&referer=${encodeURIComponent(referer)}&ua=${encodeURIComponent(userAgent)}`;
                        }).join('\n');

                        res.end(rewritten);
                    });
                } else {
                    proxyRes.pipe(res);
                }
            })
            .catch((err) => {
                console.error('Proxy Error:', err.message);
                res.writeHead(502, { 'Content-Type': 'text/plain' });
                res.end('Bad Gateway: ' + err.message);
            });
        return;
    }

    // =========================================================================
    // 2. STATIC FILES SERVING (Tizen App Web Content)
    // =========================================================================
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
            // SPA fallback: return index.html for unrecognized routes
            const indexPath = path.join(DIR, 'index.html');
            fs.readFile(indexPath, (readErr, content) => {
                if (readErr) {
                    res.writeHead(404);
                    res.end('404 Not Found');
                    return;
                }
                res.writeHead(200, { 'Content-Type': 'text/html' });
                res.end(content);
            });
            return;
        }

        const ext = path.extname(safePath).toLowerCase();
        const contentType = mimeTypes[ext] || 'application/octet-stream';

        res.writeHead(200, { 'Content-Type': contentType });
        const stream = fs.createReadStream(safePath);
        stream.pipe(res);
    });
});

server.listen(PORT, '0.0.0.0', () => {
    console.log(`=======================================================`);
    console.log(`  PLAYFy TV - Samsung Tizen & Web Dev Server Running   `);
    console.log(`  Local URL:   http://localhost:${PORT}                `);
    console.log(`  Network URL: http://192.168.x.x:${PORT}              `);
    console.log(`=======================================================`);
});
