/**
 * PLAYFy TV - Main Application Controller
 * Focused purely on Football: All, Live, Upcoming filters.
 */

document.addEventListener("DOMContentLoaded", async function () {
    // 1. Initialize Subsystems
    SpatialNav.init();
    VideoPlayer.init();
    initClock();

    // 2. Global Back Key Hook
    window.onTVBack = function () {
        if (VideoPlayer.isPlaybackActive()) {
            VideoPlayer.stop();
            const activeCard = document.querySelector(".grid-card.last-selected");
            if (activeCard) {
                SpatialNav.setFocus(activeCard);
            } else {
                const first = document.querySelector(".content-tab.active .focusable");
                if (first) SpatialNav.setFocus(first);
            }
            return true;
        }

        if (SpatialNav.isModalOpen()) {
            SpatialNav.closeModal();
            return true;
        }

        // If in category view inside Channels, return to categories
        const catChannelsView = document.getElementById("category-channels-view");
        if (catChannelsView && catChannelsView.style.display !== "none") {
            catChannelsView.style.display = "none";
            document.getElementById("channels-categories-view").style.display = "block";
            const firstCat = document.querySelector("#categories-grid .focusable");
            if (firstCat) SpatialNav.setFocus(firstCat);
            return true;
        }

        // Return to first navigation tab if not already there
        const activeTabBtn = document.querySelector(".nav-tab.active");
        const liveTabBtn = document.getElementById("tab-btn-live");
        if (activeTabBtn && activeTabBtn !== liveTabBtn) {
            switchTab("live");
            SpatialNav.setFocus(liveTabBtn);
            return true;
        }

        return false;
    };

    // 3. Tab Switching
    const tabButtons = document.querySelectorAll(".nav-tab");
    tabButtons.forEach(btn => {
        btn.addEventListener("click", () => {
            const targetTab = btn.getAttribute("data-tab");
            switchTab(targetTab);
        });
    });

    // 4. Initial Load
    try {
        await loadAppConfig();
        await loadFootballEvents();
        prefetchSportsChannels();
    } catch (e) {
        console.error("Initial load error:", e);
    }
});

let cachedSportsChannels = [];

async function prefetchSportsChannels() {
    try {
        const categories = await PlayfyAPI.fetchCategories();
        const sportsCat = categories.find(c => (c.title || "").toLowerCase() === "sports") || categories[0];
        if (sportsCat) {
            const channels = await PlayfyAPI.fetchCategoryChannels(sportsCat);
            if (channels && channels.length > 0) {
                cachedSportsChannels = channels.filter(ch => {
                    const t = (ch.title || "").toLowerCase();
                    return !t.includes("boxing") && !t.includes("cricket") && !t.includes("wwe");
                });
                if (VideoPlayer.getPlaylist && VideoPlayer.getPlaylist().length === 0) {
                    VideoPlayer.setPlaylist(cachedSportsChannels, 0, (targetCh) => {
                        playPlaylistItem(targetCh, cachedSportsChannels, cachedSportsChannels.indexOf(targetCh));
                    });
                }
            }
        }
    } catch (e) {
        console.warn("Could not prefetch sports channels:", e);
    }
}

/**
 * Clock in Header
 */
function initClock() {
    function update() {
        const now = new Date();
        const hrs = String(now.getHours()).padStart(2, "0");
        const mins = String(now.getMinutes()).padStart(2, "0");
        const clockEl = document.getElementById("header-clock");
        if (clockEl) clockEl.textContent = `${hrs}:${mins}`;
    }
    update();
    setInterval(update, 30000);
}

/**
 * Tab Switcher
 */
function switchTab(tabId) {
    document.querySelectorAll(".nav-tab").forEach(btn => {
        btn.classList.toggle("active", btn.getAttribute("data-tab") === tabId);
    });

    document.querySelectorAll(".content-tab").forEach(tab => {
        tab.classList.toggle("active", tab.id === `tab-${tabId}`);
    });

    switch (tabId) {
        case "live":
            loadFootballEvents();
            break;
        case "channels":
            loadChannelsTab();
            break;
        case "highlights":
            loadHighlights();
            break;
        case "iptv":
            loadCustomIPTV();
            break;
        case "settings":
            loadSettings();
            break;
    }
}

/**
 * 1. App Configuration & Announcements
 */
async function loadAppConfig() {
    try {
        const config = await PlayfyAPI.fetchAppConfig();
        if (config && config.dataRows) {
            const msgRow = config.dataRows.find(r => r.name === "message");
            if (msgRow && msgRow.value) {
                const bannerEl = document.getElementById("announcement-banner");
                if (bannerEl) {
                    bannerEl.textContent = msgRow.value;
                    bannerEl.style.display = "block";
                }
            }
        }
    } catch (e) {
        console.warn("Could not load app config:", e);
    }
}

/**
 * Helper: Check if event is Football
 */
function isFootballEvent(item) {
    const cat = (item.category || "").toLowerCase();
    const eventCat = ((item.eventInfo && item.eventInfo.eventCat) || "").toLowerCase();
    const title = (item.title || "").toLowerCase();
    const league = ((item.eventInfo && item.eventInfo.eventName) || "").toLowerCase();

    // Check category tags
    if (cat === "football" || eventCat === "football") return true;

    // Check common football leagues / competitions if category is generic
    const footballKeywords = [
        "premier league", "laliga", "serie a", "bundesliga", "ligue 1", 
        "champions league", "europa league", "isl", "afc champions", 
        "fc ", " fc", "united", "city", "real madrid", "barcelona", 
        "arsenal", "liverpool", "chelsea", "championship", "copa"
    ];
    if (cat === "sports" || cat === "live events" || !cat) {
        return footballKeywords.some(kw => title.includes(kw) || league.includes(kw));
    }
    return false;
}

/**
 * 2. Football Events Tab with Filters: All, Live, Upcoming
 */
let cachedFootballEvents = [];
let currentFilter = "all"; // "all" | "live" | "upcoming"

async function loadFootballEvents() {
    const grid = document.getElementById("live-events-grid");
    const pillsContainer = document.getElementById("live-category-pills");
    grid.innerHTML = '<div class="loading-placeholder">Loading Football Matches...</div>';

    try {
        const data = await PlayfyAPI.fetchLiveEvents();
        const allItems = data.channels || [];

        // STRICT FILTER: ONLY Football matches
        cachedFootballEvents = allItems.filter(isFootballEvent);

        // Sort: Live events first, then by startTime ascending
        cachedFootballEvents.sort((a, b) => {
            const aLive = checkIsLive(a.eventInfo?.startTime, a.eventInfo?.endTime);
            const bLive = checkIsLive(b.eventInfo?.startTime, b.eventInfo?.endTime);
            if (aLive && !bLive) return -1;
            if (!aLive && bLive) return 1;
            const aTime = new Date(a.eventInfo?.startTime || 0).getTime();
            const bTime = new Date(b.eventInfo?.startTime || 0).getTime();
            return aTime - bTime;
        });

        // Render EXACT 3 Filter Pills: All, Live, Upcoming
        renderFilterPills();

        // Apply current filter
        applyEventFilter(currentFilter);

    } catch (err) {
        grid.innerHTML = `<div class="error-placeholder">Failed to load Football Matches.<br><button class="btn focusable" onclick="loadFootballEvents()">Retry</button></div>`;
        SpatialNav.setFocus(grid.querySelector(".focusable"));
    }
}

function renderFilterPills() {
    const pillsContainer = document.getElementById("live-category-pills");
    pillsContainer.innerHTML = "";

    // Count live and upcoming
    const liveCount = cachedFootballEvents.filter(ev => checkIsLive(ev.eventInfo?.startTime, ev.eventInfo?.endTime)).length;
    const upcomingCount = cachedFootballEvents.length - liveCount;

    const filters = [
        { id: "all", label: `All Football (${cachedFootballEvents.length})` },
        { id: "live", label: `● Live (${liveCount})` },
        { id: "upcoming", label: `Upcoming (${upcomingCount})` }
    ];

    filters.forEach(f => {
        const pill = document.createElement("div");
        pill.className = `category-pill focusable ${currentFilter === f.id ? 'active' : ''}`;
        pill.textContent = f.label;
        pill.setAttribute("tabindex", "0");

        pill.addEventListener("click", () => {
            currentFilter = f.id;
            document.querySelectorAll(".category-pill").forEach(p => p.classList.remove("active"));
            pill.classList.add("active");
            applyEventFilter(currentFilter);
        });

        pillsContainer.appendChild(pill);
    });
}

function applyEventFilter(filterType) {
    let filtered = [];

    if (filterType === "live") {
        filtered = cachedFootballEvents.filter(ev => checkIsLive(ev.eventInfo?.startTime, ev.eventInfo?.endTime));
    } else if (filterType === "upcoming") {
        filtered = cachedFootballEvents.filter(ev => !checkIsLive(ev.eventInfo?.startTime, ev.eventInfo?.endTime));
    } else {
        filtered = cachedFootballEvents;
    }

    renderEventsGrid(filtered, filterType);
}

function renderEventsGrid(events, filterType) {
    const grid = document.getElementById("live-events-grid");
    grid.innerHTML = "";

    if (events.length === 0) {
        const msg = filterType === "live" 
            ? "No football matches currently live right now." 
            : (filterType === "upcoming" ? "No upcoming matches scheduled." : "No football matches found.");
        grid.innerHTML = `<div class="empty-placeholder">${msg}</div>`;
        return;
    }

    events.forEach(ev => {
        const card = document.createElement("div");
        card.className = "grid-card event-card focusable";
        card.setAttribute("tabindex", "0");

        const info = ev.eventInfo || {};
        const isLive = checkIsLive(info.startTime, info.endTime);
        const leagueName = info.eventName || "Football";
        const teamA = info.teamA || ev.title;
        const teamB = info.teamB || "";
        const flagA = info.teamAFlag || ev.image || "icon.png";
        const flagB = info.teamBFlag || "icon.png";

        card.innerHTML = `
            <div class="card-badge ${isLive ? 'badge-live' : 'badge-upcoming'}">
                ${isLive ? '● LIVE' : 'UPCOMING'}
            </div>
            <div class="event-league">${leagueName}</div>
            <div class="event-teams">
                <div class="team-block">
                    <img class="team-flag" src="${flagA}" onerror="this.src='icon.png'">
                    <span class="team-name">${teamA}</span>
                </div>
                ${teamB ? `<div class="vs-divider">VS</div>
                <div class="team-block">
                    <img class="team-flag" src="${flagB}" onerror="this.src='icon.png'">
                    <span class="team-name">${teamB}</span>
                </div>` : ''}
            </div>
            <div class="event-time">${formatEventTime(info.startTime)}</div>
        `;

        card.addEventListener("click", () => {
            document.querySelectorAll(".grid-card").forEach(c => c.classList.remove("last-selected"));
            card.classList.add("last-selected");
            const evIdx = events.indexOf(ev);
            openStreamModal(ev.id, ev.title, ev.formats, events, evIdx);
        });

        grid.appendChild(card);
    });
}

/**
 * 3. Channels Tab (Categories & Football Channels)
 */
async function loadChannelsTab() {
    const catGrid = document.getElementById("categories-grid");
    catGrid.innerHTML = '<div class="loading-placeholder">Loading TV Categories...</div>';

    try {
        const categories = await PlayfyAPI.fetchCategories();
        catGrid.innerHTML = "";

        // Place Sports & International sports channels first
        const sortedCategories = categories.sort((a, b) => {
            if (a.title === "Sports") return -1;
            if (b.title === "Sports") return 1;
            return 0;
        });

        sortedCategories.forEach(cat => {
            const card = document.createElement("div");
            card.className = "grid-card category-card focusable";
            card.setAttribute("tabindex", "0");

            card.innerHTML = `
                <img class="category-icon" src="${cat.image || 'icon.png'}" onerror="this.src='icon.png'">
                <div class="category-title">${cat.title}</div>
            `;

            card.addEventListener("click", async () => {
                await openCategoryChannels(cat);
            });

            catGrid.appendChild(card);
        });
    } catch (e) {
        catGrid.innerHTML = '<div class="error-placeholder">Failed to load categories.</div>';
    }
}

async function openCategoryChannels(category) {
    document.getElementById("channels-categories-view").style.display = "none";
    const chView = document.getElementById("category-channels-view");
    chView.style.display = "block";

    document.getElementById("category-view-title").textContent = category.title;
    const grid = document.getElementById("category-channels-grid");
    grid.innerHTML = '<div class="loading-placeholder">Loading Channels...</div>';

    try {
        const channels = await PlayfyAPI.fetchCategoryChannels(category);
        grid.innerHTML = "";

        if (!channels || channels.length === 0) {
            grid.innerHTML = '<div class="empty-placeholder">No channels available.</div>';
            return;
        }

        // If in Sports, filter out combat/boxing/cricket only channels
        const isSportsCategory = (category.title || "").toLowerCase() === "sports";
        const filteredChannels = isSportsCategory
            ? channels.filter(ch => {
                const t = (ch.title || "").toLowerCase();
                return !t.includes("boxing") && !t.includes("cricket") && !t.includes("wwe");
            })
            : channels;

        filteredChannels.forEach((ch, idx) => {
            const card = document.createElement("div");
            card.className = "grid-card channel-card focusable";
            card.setAttribute("tabindex", "0");

            card.innerHTML = `
                <img class="channel-logo" src="${ch.image || 'icon.png'}" onerror="this.src='icon.png'">
                <div class="channel-title">${ch.title}</div>
            `;

            card.addEventListener("click", () => {
                if (ch.link) {
                    VideoPlayer.setPlaylist(filteredChannels, idx, (targetCh) => {
                        playPlaylistItem(targetCh, filteredChannels, filteredChannels.indexOf(targetCh));
                    });
                    VideoPlayer.playStream({
                        link: ch.link,
                        title: ch.title,
                        channelTitle: category.title,
                        api: ch.api || "",
                        type: ch.type || "0"
                    });
                } else {
                    openStreamModal(ch.id, ch.title, ch.formats, filteredChannels, idx);
                }
            });

            grid.appendChild(card);
        });

        const firstCh = grid.querySelector(".focusable");
        if (firstCh) SpatialNav.setFocus(firstCh);

    } catch (e) {
        grid.innerHTML = '<div class="error-placeholder">Failed to load channels.</div>';
    }
}

/**
 * 4. Highlights Tab (Football Only)
 */
async function loadHighlights() {
    const grid = document.getElementById("highlights-grid");
    grid.innerHTML = '<div class="loading-placeholder">Loading Football Highlights...</div>';

    try {
        const data = await PlayfyAPI.fetchHighlights();
        const allItems = data.channels || [];
        
        // Filter strictly to Football highlights
        const footballHighlights = allItems.filter(isFootballEvent);

        grid.innerHTML = "";

        if (footballHighlights.length === 0) {
            grid.innerHTML = '<div class="empty-placeholder">No football highlights found.</div>';
            return;
        }

        footballHighlights.forEach((h, idx) => {
            const card = document.createElement("div");
            card.className = "grid-card highlight-card focusable";
            card.setAttribute("tabindex", "0");

            const info = h.eventInfo || {};
            card.innerHTML = `
                <img class="highlight-thumb" src="${h.image || 'icon.png'}" onerror="this.src='icon.png'">
                <div class="highlight-info">
                    <div class="highlight-title">${h.title}</div>
                    <div class="highlight-league">${info.eventName || 'Football'}</div>
                </div>
            `;

            card.addEventListener("click", () => {
                openStreamModal(h.id, h.title, h.formats, footballHighlights, idx);
            });

            grid.appendChild(card);
        });
    } catch (e) {
        grid.innerHTML = '<div class="error-placeholder">Failed to load highlights.</div>';
    }
}

/**
 * Helper: Play an item from the horizontal playlist strip
 */
async function playPlaylistItem(item, playlist, index) {
    if (!item) return;
    if (item.link) {
        VideoPlayer.playStream({
            link: item.link,
            title: item.title,
            channelTitle: item.channelTitle || item.category || "Live Stream",
            api: item.api || "",
            type: item.type || "0"
        });
        return;
    }
    const itemId = item.id;
    if (!itemId) return;
    try {
        const streams = await PlayfyAPI.fetchChannelStreams(itemId);
        if (streams && streams.length > 0) {
            const firstStream = streams[0];
            const title = firstStream.title || item.title;
            VideoPlayer.playStream({
                link: firstStream.link,
                title: title,
                channelTitle: item.title,
                api: firstStream.api || "",
                type: firstStream.type || "0",
                streams: streams,
                currentIndex: 0
            });
        }
    } catch (err) {
        console.warn("Error playing playlist item:", item.title, err);
    }
}

/**
 * 5. Stream Selection Modal
 */
async function openStreamModal(channelId, channelTitle, fallbackFormats, parentPlaylist = null, parentIndex = 0) {
    const modal = document.getElementById("stream-modal");
    const titleEl = document.getElementById("modal-stream-title");
    const listEl = document.getElementById("modal-stream-list");

    titleEl.textContent = channelTitle || "Select Stream";
    listEl.innerHTML = '<div class="loading-placeholder">Fetching stream links...</div>';

    SpatialNav.openModal(modal);

    try {
        let streams = await PlayfyAPI.fetchChannelStreams(channelId);

        if (!streams || streams.length === 0) {
            if (fallbackFormats && fallbackFormats.length > 0) {
                streams = fallbackFormats.map(f => ({ title: f, link: "" }));
            }
        }

        listEl.innerHTML = "";
        if (!streams || streams.length === 0) {
            listEl.innerHTML = '<div class="empty-placeholder">No active stream servers found.</div>';
            return;
        }

        // Clean stream title helper
        function cleanServerTitle(title, idx) {
            if (!title) return `Server ${idx + 1}`;
            let clean = title.trim();
            // Remove redundant suffixes or ugly strings
            clean = clean.replace(/\s+/g, ' ');
            return clean;
        }

        // Clean quality tag helper (HD, FHD, 4K, 720p, etc.)
        function extractQuality(stream, title) {
            if (stream.quality) return stream.quality.toUpperCase();
            const text = `${title} ${stream.link || ''}`.toUpperCase();
            if (text.includes("4K") || text.includes("UHD")) return "4K";
            if (text.includes("FHD") || text.includes("1080")) return "FHD";
            if (text.includes("SD") || text.includes("480")) return "SD";
            return "HD";
        }

        streams.forEach((s, idx) => {
            const item = document.createElement("div");
            item.className = "modal-list-item focusable";
            item.setAttribute("tabindex", "0");

            const serverLabel = cleanServerTitle(s.title, idx);
            const quality = extractQuality(s, serverLabel);

            item.innerHTML = `
                <div class="stream-icon-box">
                    <svg viewBox="0 0 24 24" class="stream-play-icon"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>
                </div>
                <div class="stream-info-col">
                    <span class="stream-name">${serverLabel}</span>
                </div>
                <span class="stream-quality">${quality}</span>
                <span class="stream-arrow">›</span>
            `;

            item.addEventListener("click", () => {
                SpatialNav.closeModal();
                if (parentPlaylist && parentPlaylist.length > 0) {
                    VideoPlayer.setPlaylist(parentPlaylist, parentIndex, async (targetItem, targetIdx) => {
                        await playPlaylistItem(targetItem, parentPlaylist, targetIdx);
                    });
                }
                VideoPlayer.playStream({
                    link: s.link,
                    title: serverLabel,
                    channelTitle: channelTitle,
                    api: s.api || "",
                    type: s.type || "0",
                    streams: streams,
                    currentIndex: idx
                });
            });

            listEl.appendChild(item);
        });

        const firstStream = listEl.querySelector(".focusable");
        if (firstStream) SpatialNav.setFocus(firstStream);

    } catch (e) {
        listEl.innerHTML = '<div class="error-placeholder">Unable to load stream servers.</div>';
    }
}

/**
 * 6. Custom IPTV Tab
 */
function loadCustomIPTV() {
    const listEl = document.getElementById("iptv-playlist-channels");
    const saved = localStorage.getItem("playfy_custom_m3u");
    if (saved) {
        try {
            const channels = PlayfyAPI.parseM3U(saved);
            renderIPTVChannels(channels);
        } catch (e) {}
    } else {
        listEl.innerHTML = `
            <div class="iptv-empty-box">
                <p>Import your own M3U / M3U8 IPTV Playlist to stream live channels on your Samsung TV.</p>
                <div class="iptv-actions">
                    <button class="btn focusable" id="btn-load-demo-iptv">Load Public Demo Playlist</button>
                </div>
            </div>
        `;
        document.getElementById("btn-load-demo-iptv")?.addEventListener("click", () => {
            loadDemoIPTV();
        });
    }
}

async function loadDemoIPTV() {
    const demoUrl = "https://raw.githubusercontent.com/omarmourmiydghjd/main/refs/heads/main/banguba.m3u";
    const listEl = document.getElementById("iptv-playlist-channels");
    listEl.innerHTML = '<div class="loading-placeholder">Loading demo playlist...</div>';

    try {
        const resp = await fetch(demoUrl);
        const text = await resp.text();
        localStorage.setItem("playfy_custom_m3u", text);
        const channels = PlayfyAPI.parseM3U(text);
        renderIPTVChannels(channels);
    } catch (e) {
        listEl.innerHTML = '<div class="error-placeholder">Failed to load demo playlist.</div>';
    }
}

function renderIPTVChannels(channels) {
    const listEl = document.getElementById("iptv-playlist-channels");
    listEl.innerHTML = "";

    channels.forEach((ch, idx) => {
        const card = document.createElement("div");
        card.className = "grid-card channel-card focusable";
        card.setAttribute("tabindex", "0");

        card.innerHTML = `
            <img class="channel-logo" src="${ch.image || 'icon.png'}" onerror="this.src='icon.png'">
            <div class="channel-title">${ch.title}</div>
        `;

        card.addEventListener("click", () => {
            VideoPlayer.setPlaylist(channels, idx, (targetCh) => {
                VideoPlayer.playStream({
                    link: targetCh.link,
                    title: targetCh.title,
                    channelTitle: targetCh.group || "IPTV",
                    api: targetCh.api || "",
                    type: targetCh.type || "0"
                });
            });
            VideoPlayer.playStream({
                link: ch.link,
                title: ch.title,
                channelTitle: ch.group || "IPTV",
                api: ch.api || "",
                type: ch.type || "0"
            });
        });

        listEl.appendChild(card);
    });

    const first = listEl.querySelector(".focusable");
    if (first) SpatialNav.setFocus(first);
}

/**
 * 7. Settings Tab
 */
function loadSettings() {
    document.getElementById("setting-clear-cache")?.addEventListener("click", () => {
        localStorage.clear();
        alert("Cache and saved data cleared successfully.");
    });
}

/**
 * Timing & Status Helpers
 */
function checkIsLive(startTimeStr, endTimeStr) {
    if (!startTimeStr) return false;
    const now = new Date();
    const start = new Date(startTimeStr);
    // Standard football match length is 105 - 120 mins
    const end = endTimeStr ? new Date(endTimeStr) : new Date(start.getTime() + 2 * 3600 * 1000);
    return now >= start && now <= end;
}

function formatEventTime(startTimeStr) {
    if (!startTimeStr) return "Today";
    try {
        const d = new Date(startTimeStr);
        return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + " · " + d.toLocaleDateString([], { month: 'short', day: 'numeric' });
    } catch (e) {
        return startTimeStr;
    }
}
