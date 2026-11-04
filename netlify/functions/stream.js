const https = require('https');
const http = require('http');
const { URL } = require('url');

function fetchWithRedirects(targetUrl, headers, maxRedirects = 5) {
    return new Promise((resolve, reject) => {
        if (maxRedirects < 0) {
            return reject(new Error('Too many HTTP redirects'));
        }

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

            req.on('timeout', () => {
                req.destroy();
                reject(new Error('Upstream stream connection timed out'));
            });

            req.on('error', (err) => {
                reject(err);
            });
        } catch (e) {
            reject(e);
        }
    });
}

exports.handler = async function(event, context) {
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
            'Accept': '*/*'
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
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => {
                const buffer = Buffer.concat(chunks);
                if (isPlaylist) {
                    const playlistBody = buffer.toString('utf8');
                    const baseUrl = effectiveUrl.substring(0, effectiveUrl.lastIndexOf('/') + 1);
                    const lines = playlistBody.split(/\r?\n/);
                    const rewritten = lines.map(line => {
                        const trimmed = line.trim();
                        if (!trimmed || trimmed.startsWith('#')) return line;
                        const fullSegUrl = trimmed.startsWith('http') ? trimmed : (baseUrl + trimmed);
                        return `/proxy/stream?url=${encodeURIComponent(fullSegUrl)}&referer=${encodeURIComponent(referer)}&ua=${encodeURIComponent(userAgent)}`;
                    }).join('\n');

                    resolve({
                        statusCode: res.statusCode || 200,
                        headers: { ...headers, 'Content-Type': 'application/vnd.apple.mpegurl' },
                        body: rewritten
                    });
                } else {
                    resolve({
                        statusCode: res.statusCode || 200,
                        headers: { ...headers, 'Content-Type': contentType },
                        isBase64Encoded: true,
                        body: buffer.toString('base64')
                    });
                }
            });

            res.on('error', (err) => {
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
