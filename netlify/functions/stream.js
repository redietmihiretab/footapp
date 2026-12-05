const https = require('https');
const http = require('http');
const { URL } = require('url');

const httpAgent = new http.Agent({ keepAlive: true, keepAliveMsecs: 15000, maxSockets: 32, maxFreeSockets: 8 });
const httpsAgent = new https.Agent({ keepAlive: true, keepAliveMsecs: 15000, maxSockets: 32, maxFreeSockets: 8 });
const MAX_RESPONSE_BYTES = 6 * 1024 * 1024; // 6 MB Netlify function payload cap

function buildProxyUrl(target, referer, userAgent) {
    return `/proxy/stream?url=${encodeURIComponent(target)}&referer=${encodeURIComponent(referer)}&ua=${encodeURIComponent(userAgent)}`;
}

function rewriteM3U8(playlistBody, effectiveUrl, referer, userAgent) {
    return playlistBody.split(/\r?\n/).map(line => {
        const trimmed = line.trim();
        if (!trimmed) return line;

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
        if (maxRedirects < 0) {
            return reject(new Error('Too many HTTP redirects'));
        }

        try {
            const destUrl = new URL(targetUrl);
            const isHttps = destUrl.protocol === 'https:';
            const client = isHttps ? https : http;
            const agent = isHttps ? httpsAgent : httpAgent;

            const req = client.get(targetUrl, { headers, agent, timeout: 18000 }, (res) => {
                if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                    const redirectUrl = new URL(res.headers.location, targetUrl).toString();
                    res.resume();
                    return resolve(fetchWithRedirects(redirectUrl, headers, maxRedirects - 1));
                }
                resolve({ res, effectiveUrl: targetUrl });
            });

            req.on('timeout', () => {
                req.destroy(new Error('Upstream stream connection timed out'));
            });

            req.on('error', reject);
        } catch (e) {
            reject(e);
        }
    });
}

exports.handler = async function(event) {
    const headers = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': '*',
        'Cache-Control': 'no-cache, no-store, must-revalidate'
    };

    if (event.httpMethod === 'OPTIONS') {
        return { statusCode: 204, headers };
    }

    const targetUrl = event.queryStringParameters?.url;
    const referer = event.queryStringParameters?.referer || '';
    const userAgent = event.queryStringParameters?.ua || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

    if (!targetUrl) {
        return { statusCode: 400, headers, body: 'Missing target URL' };
    }

    try {
        const reqHeaders = {
            'User-Agent': userAgent,
            'Accept': '*/*',
            'Accept-Encoding': 'identity',
            'Connection': 'keep-alive'
        };
        if (referer) {
            reqHeaders['Referer'] = referer;
            try { reqHeaders['Origin'] = new URL(referer).origin; } catch (e) {}
        }

        const { res, effectiveUrl } = await fetchWithRedirects(targetUrl, reqHeaders);
        const contentType = res.headers['content-type'] || 'application/vnd.apple.mpegurl';
        const isPlaylist = contentType.includes('mpegurl') || effectiveUrl.includes('.m3u8') || targetUrl.includes('.m3u8');

        return await new Promise((resolve) => {
            const chunks = [];
            let totalBytes = 0;
            let settled = false;
            res.on('data', chunk => {
                if (settled) return;
                totalBytes += chunk.length;
                if (totalBytes > MAX_RESPONSE_BYTES) {
                    settled = true;
                    res.destroy();
                    resolve({
                        statusCode: 502,
                        headers,
                        body: 'Upstream response exceeds maximum allowed buffer size'
                    });
                    return;
                }
                chunks.push(chunk);
            });
            res.on('end', () => {
                if (settled) return;
                settled = true;
                const buffer = Buffer.concat(chunks);
                if (isPlaylist) {
                    const rewritten = rewriteM3U8(buffer.toString('utf8'), effectiveUrl, referer, userAgent);
                    resolve({
                        statusCode: res.statusCode || 200,
                        headers: { ...headers, 'Content-Type': 'application/vnd.apple.mpegurl' },
                        body: rewritten
                    });
                } else {
                    resolve({
                        statusCode: res.statusCode || 200,
                        headers: { ...headers, 'Content-Type': contentType, 'Cache-Control': 'public, max-age=60' },
                        isBase64Encoded: true,
                        body: buffer.toString('base64')
                    });
                }
            });

            res.on('error', (err) => {
                if (settled) return;
                settled = true;
                resolve({
                    statusCode: 502,
                    headers,
                    body: 'Stream reading error: ' + err.message
                });
            });
        });

    } catch (e) {
        return {
            statusCode: 502,
            headers,
            body: 'Stream Proxy Gateway Error: ' + e.message
        };
    }
};
