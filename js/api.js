/**
 * PLAYFy TV - API Client
 * Fetches encrypted endpoints, parses data models, and handles M3U playlists.
 */

const PlayfyAPI = (function () {
    let baseUrl = "https://credibilityck.online/";
    const USER_AGENT = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Mobile Safari/537.36";

    // Bounded in-memory LRU + TTL cache for fast tab switching without unbounded growth
    const CACHE_TTL = {
        appConfig: 10 * 60 * 1000,       // 10 minutes
        liveEvents: 60 * 1000,           // 1 minute (live scores/matches change)
        highlights: 3 * 60 * 1000,       // 3 minutes
        categories: 5 * 60 * 1000,       // 5 minutes
        categoryChannels: 5 * 60 * 1000, // 5 minutes
        channelStreams: 3 * 60 * 1000    // 3 minutes (stream tokens can expire)
    };
    const MAX_CATEGORY_CACHE = 8;
    const MAX_CHANNEL_STREAM_CACHE = 20;

    const cache = {
        appConfig: null,
        liveEvents: null,
        highlights: null,
        categories: null,
        categoryChannels: new Map(),
        channelStreams: new Map()
    };
    const inFlight = new Map();

    function getCachedValue(slot, ttlMs) {
        if (!slot) return null;
        if (Date.now() - slot.ts > ttlMs) return null;
        return slot.data;
    }

    function getMapCache(map, key, ttlMs) {
        const entry = map.get(key);
        if (!entry) return null;
        if (Date.now() - entry.ts > ttlMs) {
            map.delete(key);
            return null;
        }
        // Refresh LRU order
        map.delete(key);
        map.set(key, entry);
        return entry.data;
    }

    function setMapCache(map, key, data, maxEntries) {
        if (map.has(key)) {
            map.delete(key);
        } else if (map.size >= maxEntries) {
            const oldestKey = map.keys().next().value;
            map.delete(oldestKey);
        }
        map.set(key, { data, ts: Date.now() });
    }

    function dedupeInFlight(key, fetcher) {
        if (inFlight.has(key)) {
            return inFlight.get(key);
        }
        const promise = Promise.resolve()
            .then(fetcher)
            .finally(() => {
                inFlight.delete(key);
            });
        inFlight.set(key, promise);
        return promise;
    }

    function clearCache() {
        cache.appConfig = null;
        cache.liveEvents = null;
        cache.highlights = null;
        cache.categories = null;
        cache.categoryChannels.clear();
        cache.channelStreams.clear();
        inFlight.clear();
    }

    function getCacheStats() {
        return {
            hasAppConfig: !!getCachedValue(cache.appConfig, CACHE_TTL.appConfig),
            hasLiveEvents: !!getCachedValue(cache.liveEvents, CACHE_TTL.liveEvents),
            hasHighlights: !!getCachedValue(cache.highlights, CACHE_TTL.highlights),
            hasCategories: !!getCachedValue(cache.categories, CACHE_TTL.categories),
            categoryChannelsCount: cache.categoryChannels.size,
            channelStreamsCount: cache.channelStreams.size,
            inFlightCount: inFlight.size
        };
    }

    async function fetchWithTimeout(url, options = {}, timeoutMs = 12000) {
        if (typeof AbortController === "undefined") {
            return fetch(url, options);
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            return await fetch(url, { ...options, signal: controller.signal });
        } finally {
            clearTimeout(timer);
        }
    }

    /**
     * Generic fetch and decrypt helper
     */
    async function fetchEncrypted(endpoint) {
        const url = endpoint.startsWith("http") ? endpoint : baseUrl + endpoint;
        try {
            const resp = await fetchWithTimeout(url, {
                method: "GET",
                headers: {
                    "Accept": "application/json, text/plain, */*"
                }
            });

            if (!resp.ok) {
                throw new Error(`HTTP error ${resp.status} on ${endpoint}`);
            }

            const json = await resp.json();
            if (!json || !json.data) {
                // If endpoint already returns unencrypted JSON
                return json;
            }

            const decrypted = PlayfyCrypto.decryptPayload(json.data);
            if (!decrypted) {
                throw new Error(`Failed to decrypt data from ${endpoint}`);
            }
            return decrypted;
        } catch (err) {
            console.error(`API Fetch Error [${endpoint}]:`, err);
            throw err;
        }
    }

    /**
     * 1. Application Configuration & Announcements
     */
    async function fetchAppConfig(forceRefresh = false) {
        if (!forceRefresh) {
            const cached = getCachedValue(cache.appConfig, CACHE_TTL.appConfig);
            if (cached) return cached;
        }
        return dedupeInFlight("appConfig", async () => {
            const data = await fetchEncrypted("app.json");
            cache.appConfig = { data, ts: Date.now() };
            return data;
        });
    }

    /**
     * 2. Live Events & Matches
     */
    async function fetchLiveEvents(forceRefresh = false) {
        if (!forceRefresh) {
            const cached = getCachedValue(cache.liveEvents, CACHE_TTL.liveEvents);
            if (cached) return cached;
        }
        return dedupeInFlight("liveEvents", async () => {
            const data = await fetchEncrypted("cats/live-events.json");
            cache.liveEvents = { data, ts: Date.now() };
            return data;
        });
    }

    /**
     * 3. Highlights & Match Replays
     */
    async function fetchHighlights(forceRefresh = false) {
        if (!forceRefresh) {
            const cached = getCachedValue(cache.highlights, CACHE_TTL.highlights);
            if (cached) return cached;
        }
        return dedupeInFlight("highlights", async () => {
            const data = await fetchEncrypted("cats/highlights.json");
            cache.highlights = { data, ts: Date.now() };
            return data;
        });
    }

    /**
     * 4. Channel Categories
     */
    async function fetchCategories(forceRefresh = false) {
        if (!forceRefresh) {
            const cached = getCachedValue(cache.categories, CACHE_TTL.categories);
            if (cached) return cached;
        }
        return dedupeInFlight("categories", async () => {
            const data = await fetchEncrypted("cc.json");
            cache.categories = { data, ts: Date.now() };
            return data;
        });
    }

    /**
     * 5. Channels in Category (JSON endpoint or M3U link)
     */
    async function fetchCategoryChannels(category, forceRefresh = false) {
        const title = category.title || category.name;
        const catLink = category.catLink;

        if (!forceRefresh) {
            const cached = getMapCache(cache.categoryChannels, title, CACHE_TTL.categoryChannels);
            if (cached) return cached;
        }

        return dedupeInFlight(`cat:${title}`, async () => {
            if (catLink && catLink !== "null" && catLink.startsWith("http")) {
                // Category powered by an external M3U file
                try {
                    const resp = await fetchWithTimeout(catLink, {}, 12000);
                    const m3uText = await resp.text();
                    const channels = parseM3U(m3uText);
                    setMapCache(cache.categoryChannels, title, channels, MAX_CATEGORY_CACHE);
                    return channels;
                } catch (err) {
                    console.error(`Failed to fetch category M3U for ${title}:`, err);
                }
            }

            // Fallback to internal cats/<title_slug>.json
            const slug = title.toLowerCase().replace(/ /g, "-");
            try {
                const data = await fetchEncrypted(`cats/${slug}.json`);
                setMapCache(cache.categoryChannels, title, data, MAX_CATEGORY_CACHE);
                return data;
            } catch (err) {
                console.warn(`Category slug cats/${slug}.json not found or empty:`, err);
                return [];
            }
        });
    }

    /**
     * 6. Stream URLs for a specific Channel or Live Event
     */
    async function fetchChannelStreams(channelId, forceRefresh = false) {
        if (!forceRefresh) {
            const cached = getMapCache(cache.channelStreams, channelId, CACHE_TTL.channelStreams);
            if (cached) return cached;
        }
        return dedupeInFlight(`ch:${channelId}`, async () => {
            const data = await fetchEncrypted(`channels/${channelId}.json`);
            setMapCache(cache.channelStreams, channelId, data, MAX_CHANNEL_STREAM_CACHE);
            return data;
        });
    }

    /**
     * 7. IPTV M3U / M3U8 Playlist Parser
     * Extracts #EXTINF metadata (tvg-id, tvg-name, tvg-logo, group-title) and stream links.
     */
    function parseM3U(m3uContent) {
        const lines = m3uContent.split(/\r?\n/);
        const channels = [];
        let currentItem = null;

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            if (!line) continue;

            if (line.startsWith("#EXTINF:")) {
                currentItem = {
                    id: String(channels.length + 1),
                    title: "Unknown Channel",
                    image: "",
                    link: ""
                };

                // Extract tvg-logo
                const logoMatch = line.match(/tvg-logo="([^"]+)"/i);
                if (logoMatch) currentItem.image = logoMatch[1];

                // Extract channel name (after last comma)
                const commaIdx = line.lastIndexOf(",");
                if (commaIdx !== -1) {
                    currentItem.title = line.substring(commaIdx + 1).trim();
                }
            } else if (!line.startsWith("#") && currentItem) {
                currentItem.link = line;
                channels.push(currentItem);
                currentItem = null;
            }
        }
        return channels;
    }

    /**
     * Parse stream headers from link syntax (e.g. url|Referer=...|User-Agent=...)
     */
    function parseStreamUrl(rawUrl) {
        if (!rawUrl) return { url: "", headers: {} };
        const parts = rawUrl.split("|");
        const cleanUrl = parts[0].trim();
        const headers = {};

        for (let i = 1; i < parts.length; i++) {
            const part = parts[i].trim();
            const eqIdx = part.indexOf("=");
            if (eqIdx !== -1) {
                const key = part.substring(0, eqIdx).trim();
                const val = part.substring(eqIdx + 1).trim();
                headers[key] = val;
            }
        }
        return { url: cleanUrl, headers };
    }

    return {
        fetchAppConfig,
        fetchLiveEvents,
        fetchHighlights,
        fetchCategories,
        fetchCategoryChannels,
        fetchChannelStreams,
        parseM3U,
        parseStreamUrl,
        clearCache,
        getCacheStats,
        setBaseUrl: (newUrl) => { baseUrl = newUrl; }
    };
})();

if (typeof module !== "undefined" && module.exports) {
    module.exports = PlayfyAPI;
}

