/**
 * Red8Foot - Main Application Controller
 * Focused on Live & Upcoming Football with League filters.
 */

document.addEventListener("DOMContentLoaded", async function () {
    // 1. Initialize Subsystems
    SpatialNav.init();
    VideoPlayer.init();
    initClock();

    // 2. Global Back Key & Last-Page Navigation Hook
    window.returnToLastPage = function () {
        playRequestToken++;
        if (SpatialNav.isModalOpen()) {
            SpatialNav.closeModal();
        }
        const playerContainer = document.getElementById("player-container");
        if (VideoPlayer.isPlaybackActive() || (playerContainer && playerContainer.style.display !== "none")) {
            VideoPlayer.stop();
        }
        const activeTab = document.querySelector(".content-tab.active");
        if (activeTab) {
            const catChannelsView = document.getElementById("category-channels-view");
            const focusScope = (activeTab.id === "tab-channels" && catChannelsView && catChannelsView.style.display !== "none")
                ? catChannelsView
                : activeTab;
            const restoreEl = focusScope.querySelector(".grid-card.last-selected") || focusScope.querySelector(".focusable");
            if (restoreEl) SpatialNav.setFocus(restoreEl);
        }
    };

    window.goBackToHome = window.returnToLastPage;

    window.onTVBack = function () {
        if (SpatialNav.isModalOpen()) {
            SpatialNav.closeModal();
            return true;
        }

        const playerContainer = document.getElementById("player-container");
        if (VideoPlayer.isPlaybackActive() || (playerContainer && playerContainer.style.display !== "none")) {
            window.returnToLastPage();
            return true;
        }

        // If in category view inside Channels, return to categories
        const catChannelsView = document.getElementById("category-channels-view");
        if (catChannelsView && catChannelsView.style.display !== "none") {
            catChannelsView.style.display = "none";
            document.getElementById("channels-categories-view").style.display = "block";
            const lastCat = document.querySelector("#categories-grid .grid-card.last-selected") || document.querySelector("#categories-grid .focusable");
            if (lastCat) SpatialNav.setFocus(lastCat);
            return true;
        }

        // Return to previous tab in history
        if (tabHistory.length > 0) {
            const prevTab = tabHistory.pop();
            switchTab(prevTab, false);
            const activeTabBtn = document.querySelector(`.nav-tab[data-tab="${prevTab}"]`);
            if (activeTabBtn) SpatialNav.setFocus(activeTabBtn);
            return true;
        }

        // Return to first navigation tab if not already there
        const activeTabBtn = document.querySelector(".nav-tab.active");
        const liveTabBtn = document.getElementById("tab-btn-live");
        if (activeTabBtn && activeTabBtn !== liveTabBtn) {
            switchTab("live", false);
            SpatialNav.setFocus(liveTabBtn);
            return true;
        }

        return false;
    };

    // Close server/channel drawer when clicking backdrop
    const streamModal = document.getElementById("stream-modal");
    if (streamModal) {
        streamModal.addEventListener("click", (e) => {
            if (e.target === streamModal && SpatialNav.isModalOpen()) {
                SpatialNav.closeModal();
            }
        });
    }

    // 3. Tab Switching
    const tabButtons = document.querySelectorAll(".nav-tab");
    tabButtons.forEach(btn => {
        btn.addEventListener("click", () => {
            const targetTab = btn.getAttribute("data-tab");
            switchTab(targetTab);
        });
    });

    // 4. Restore Session State & Initial Load
    try {
        restoreSessionState();
        await loadAppConfig();
        const savedTab = getSavedSessionTab();
        if (savedTab && savedTab !== "live") {
            switchTab(savedTab);
        } else {
            await loadFootballEvents();
        }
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
function getSavedSessionTab() {
    try {
        return sessionStorage.getItem("red8foot_tab") || "live";
    } catch (e) {
        return "live";
    }
}

function saveSessionState() {
    try {
        sessionStorage.setItem("red8foot_filter", currentFilter);
        sessionStorage.setItem("red8foot_league", currentLeagueFilter);
    } catch (e) {}
}

function restoreSessionState() {
    try {
        const f = sessionStorage.getItem("red8foot_filter");
        const l = sessionStorage.getItem("red8foot_league");
        if (f === "live" || f === "upcoming") currentFilter = f;
        if (l) currentLeagueFilter = l;
    } catch (e) {}
}

const tabHistory = [];

function switchTab(tabId, pushHistory = true) {
    const currentActive = document.querySelector(".nav-tab.active")?.getAttribute("data-tab");
    if (pushHistory && currentActive && currentActive !== tabId) {
        tabHistory.push(currentActive);
        if (tabHistory.length > 5) tabHistory.shift();
    }
    try {
        sessionStorage.setItem("red8foot_tab", tabId);
    } catch (e) {}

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
        case "settings":
            loadSettings();
            break;
    }
}

/**
 * 1. App Configuration
 */
async function loadAppConfig() {
    try {
        await PlayfyAPI.fetchAppConfig();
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
 * 2. Football Events Tab with Filters: Live (with League sub-filters) & Upcoming
 */
let cachedFootballEvents = [];
let currentFilter = "live"; // "live" | "upcoming"
let currentLeagueFilter = "all";

const LEAGUE_FILTERS = [
    { id: "all", label: "All Leagues", keywords: [] },
    { id: "premier-league", label: "Premier League", keywords: ["premier league", "epl"] },
    { id: "laliga", label: "LaLiga", keywords: ["laliga", "la liga"] },
    { id: "serie-a", label: "Serie A", keywords: ["serie a"] },
    { id: "champions-league", label: "Champions League", keywords: ["champions league", "ucl"] },
    { id: "bundesliga", label: "Bundesliga", keywords: ["bundesliga"] },
    { id: "ligue-1", label: "Ligue 1", keywords: ["ligue 1"] },
    { id: "europa-league", label: "Europa League", keywords: ["europa league", "uel"] }
];

function matchesLeagueFilter(ev, leagueId) {
    if (!leagueId || leagueId === "all") return true;
    const preset = LEAGUE_FILTERS.find(l => l.id === leagueId);
    const leagueName = ((ev.eventInfo && ev.eventInfo.eventName) || "").toLowerCase();
    const title = (ev.title || "").toLowerCase();
    if (preset) {
        return preset.keywords.some(kw => leagueName.includes(kw) || title.includes(kw));
    }
    return leagueName === leagueId;
}

async function loadFootballEvents() {
    const grid = document.getElementById("live-events-grid");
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

        // Render Primary Filter Pills: Live & Upcoming only
        renderFilterPills();
        renderLeaguePills();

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

    const liveCount = cachedFootballEvents.filter(ev => checkIsLive(ev.eventInfo?.startTime, ev.eventInfo?.endTime)).length;
    const upcomingCount = cachedFootballEvents.length - liveCount;

    const filters = [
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
            saveSessionState();
            document.querySelectorAll(".category-pill").forEach(p => p.classList.remove("active"));
            pill.classList.add("active");
            renderLeaguePills();
            applyEventFilter(currentFilter);
        });

        pillsContainer.appendChild(pill);
    });
}

function renderLeaguePills() {
    const leagueBar = document.getElementById("live-league-pills");
    if (!leagueBar) return;

    if (currentFilter !== "live") {
        leagueBar.style.display = "none";
        leagueBar.innerHTML = "";
        return;
    }

    leagueBar.style.display = "flex";
    leagueBar.innerHTML = "";

    const liveEvents = cachedFootballEvents.filter(ev => checkIsLive(ev.eventInfo?.startTime, ev.eventInfo?.endTime));

    LEAGUE_FILTERS.forEach(lg => {
        const count = lg.id === "all"
            ? liveEvents.length
            : liveEvents.filter(ev => matchesLeagueFilter(ev, lg.id)).length;

        const pill = document.createElement("div");
        pill.className = `league-pill focusable ${currentLeagueFilter === lg.id ? 'active' : ''}`;
        pill.textContent = lg.id === "all" ? `All Leagues (${count})` : `${lg.label}${count > 0 ? ` (${count})` : ""}`;
        pill.setAttribute("tabindex", "0");

        pill.addEventListener("click", () => {
            currentLeagueFilter = lg.id;
            saveSessionState();
            leagueBar.querySelectorAll(".league-pill").forEach(p => p.classList.remove("active"));
            pill.classList.add("active");
            applyEventFilter(currentFilter);
        });

        leagueBar.appendChild(pill);
    });
}

function applyEventFilter(filterType) {
    let filtered = [];

    if (filterType === "live") {
        filtered = cachedFootballEvents.filter(ev => checkIsLive(ev.eventInfo?.startTime, ev.eventInfo?.endTime));
        if (currentLeagueFilter !== "all") {
            filtered = filtered.filter(ev => matchesLeagueFilter(ev, currentLeagueFilter));
        }
    } else {
        filtered = cachedFootballEvents.filter(ev => !checkIsLive(ev.eventInfo?.startTime, ev.eventInfo?.endTime));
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

    const fragment = document.createDocumentFragment();
    events.forEach((ev, evIdx) => {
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
                    <img class="team-flag" src="${flagA}" loading="lazy" decoding="async" onerror="this.src='icon.png'">
                    <span class="team-name">${teamA}</span>
                </div>
                ${teamB ? `<div class="vs-divider">VS</div>
                <div class="team-block">
                    <img class="team-flag" src="${flagB}" loading="lazy" decoding="async" onerror="this.src='icon.png'">
                    <span class="team-name">${teamB}</span>
                </div>` : ''}
            </div>
            <div class="event-time">${formatEventTime(info.startTime)}</div>
        `;

        card.addEventListener("click", () => {
            document.querySelectorAll(".grid-card").forEach(c => c.classList.remove("last-selected"));
            card.classList.add("last-selected");
            playMatchDefault(ev.id, ev.title, ev.formats, events, evIdx);
        });

        fragment.appendChild(card);
    });
    grid.appendChild(fragment);
}

/**
 * 3. Channels Tab (Categories & Football Channels)
 */
const CUSTOM_TV_CATEGORIES = [
    {
        id: "custom-ethiopian-tv",
        title: "Ethiopian TV",
        image: "https://flagcdn.com/w160/et.png",
        catLink: "https://iptv-org.github.io/iptv/countries/et.m3u"
    },
    {
        id: "custom-mbc-tv",
        title: "MBC Channels",
        image: "https://i.imgur.com/CiA3plN.png",
        customChannels: [
            { id: "mbc-1", title: "MBC 1", image: "https://i.imgur.com/CiA3plN.png", link: "https://shd-gcp-live.edgenextcdn.net/live/bitmovin-mbc-1/15cf99af5de54063fdabfefe66adc075/index.m3u8" },
            { id: "mbc-3-usa", title: "MBC 3", image: "https://i.imgur.com/PVt8OPN.png", link: "https://shd-gcp-live.edgenextcdn.net/live/bitmovin-mbc-3-usa/5d58265a862a476dc7f97694addb5ded/index.m3u8" },
            { id: "mbc-4", title: "MBC 4", image: "https://i.imgur.com/BcXASJp.png", link: "https://shd-gcp-live.edgenextcdn.net/live/bitmovin-mbc-4/24f134f1cd63db9346439e96b86ca6ed/index.m3u8" },
            { id: "mbc-5", title: "MBC 5", image: "https://i.imgur.com/fRWaDyF.png", link: "https://shd-gcp-live.edgenextcdn.net/live/bitmovin-mbc-5/ee6b000cee0629411b666ab26cb13e9b/index.m3u8" },
            { id: "mbc-bollywood", title: "MBC Bollywood", image: "https://i.imgur.com/TTAGFHG.png", link: "https://shd-gcp-live.edgenextcdn.net/live/bitmovin-mbc-bollywood/546eb40d7dcf9a209255dd2496903764/index.m3u8" },
            { id: "mbc-drama", title: "MBC Drama", image: "https://i.imgur.com/g5PWnqp.png", link: "https://shd-gcp-live.edgenextcdn.net/live/bitmovin-mbc-drama/2c28a458e2f3253e678b07ac7d13fe71/index.m3u8" },
            { id: "mbc-plus-drama", title: "MBC+ Drama", image: "https://i.imgur.com/lxWdjXG.png", link: "https://shd-gcp-live.edgenextcdn.net/live/bitmovin-mbc-plus-drama/e37251ec2aac8f6c98f75cd0fa37cd28/index.m3u8" },
            { id: "mbc-masr", title: "MBC Masr", image: "https://i.imgur.com/o2elx0u.png", link: "https://shd-gcp-live.edgenextcdn.net/live/bitmovin-mbc-masr/956eac069c78a35d47245db6cdbb1575/index.m3u8" },
            { id: "mbc-masr-2", title: "MBC Masr 2", image: "https://i.imgur.com/KHo7Gtn.png", link: "https://shd-gcp-live.edgenextcdn.net/live/bitmovin-mbc-masr-2/754931856515075b0aabf0e583495c68/index.m3u8" },
            { id: "mbc-iraq", title: "MBC Iraq", image: "https://i.imgur.com/D0LxiPE.png", link: "https://shd-gcp-live.edgenextcdn.net/live/bitmovin-mbc-iraq/e38c44b1b43474e1c39cb5b90203691e/index.m3u8" },
            { id: "mbc-persia", title: "MBC Persia", image: "https://i.imgur.com/4FXiyjn.png", link: "https://shd-gcp-live.edgenextcdn.net/live/bitmovin-mbc-persia/818ee8e4b592dc497608f066d825bfb4/index.m3u8" }
        ]
    }
];

async function loadChannelsTab() {
    const catGrid = document.getElementById("categories-grid");
    catGrid.innerHTML = '<div class="loading-placeholder">Loading TV Categories...</div>';

    let categories = [];
    try {
        categories = await PlayfyAPI.fetchCategories();
    } catch (e) {
        console.warn("Could not fetch remote categories, using local categories:", e);
    }

    catGrid.innerHTML = "";

    // Merge remote categories with Ethiopian TV and MBC Channels
    const combined = [...(Array.isArray(categories) ? categories : [])];
    CUSTOM_TV_CATEGORIES.forEach(customCat => {
        if (!combined.some(c => (c.title || "").toLowerCase() === customCat.title.toLowerCase())) {
            combined.push(customCat);
        }
    });

    // Place Sports first, then Ethiopian TV & MBC Channels, then others
    const sortedCategories = combined.sort((a, b) => {
        const order = { "Sports": 0, "Ethiopian TV": 1, "MBC Channels": 2 };
        const oa = order[a.title] !== undefined ? order[a.title] : 99;
        const ob = order[b.title] !== undefined ? order[b.title] : 99;
        return oa - ob;
    });

    const catFragment = document.createDocumentFragment();
    sortedCategories.forEach(cat => {
        const card = document.createElement("div");
        card.className = "grid-card category-card focusable";
        card.setAttribute("tabindex", "0");

        card.innerHTML = `
            <img class="category-icon" src="${cat.image || 'icon.png'}" loading="lazy" decoding="async" onerror="this.src='icon.png'">
            <div class="category-title">${cat.title}</div>
        `;

        card.addEventListener("click", async () => {
            catGrid.querySelectorAll(".grid-card").forEach(c => c.classList.remove("last-selected"));
            card.classList.add("last-selected");
            await openCategoryChannels(cat);
        });

        catFragment.appendChild(card);
    });
    catGrid.appendChild(catFragment);
}

let categoryLoadToken = 0;
let playRequestToken = 0;

async function openCategoryChannels(category) {
    const reqToken = ++categoryLoadToken;
    document.getElementById("channels-categories-view").style.display = "none";
    const chView = document.getElementById("category-channels-view");
    chView.style.display = "block";

    document.getElementById("category-view-title").textContent = category.title;
    const grid = document.getElementById("category-channels-grid");
    grid.innerHTML = '<div class="loading-placeholder">Loading Channels...</div>';

    try {
        const channels = Array.isArray(category.customChannels)
            ? category.customChannels
            : await PlayfyAPI.fetchCategoryChannels(category);
        if (reqToken !== categoryLoadToken || chView.style.display === "none") return;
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

        const chFragment = document.createDocumentFragment();
        filteredChannels.forEach((ch, idx) => {
            const card = document.createElement("div");
            card.className = "grid-card channel-card focusable";
            card.setAttribute("tabindex", "0");

            card.innerHTML = `
                <img class="channel-logo" src="${ch.image || 'icon.png'}" loading="lazy" decoding="async" onerror="this.src='icon.png'">
                <div class="channel-title">${ch.title}</div>
            `;

            card.addEventListener("click", () => {
                grid.querySelectorAll(".grid-card").forEach(c => c.classList.remove("last-selected"));
                card.classList.add("last-selected");
                if (ch.link) {
                    if (typeof VideoPlayer !== "undefined" && VideoPlayer.enterFullscreen) {
                        VideoPlayer.enterFullscreen();
                    }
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
                    playMatchDefault(ch.id, ch.title, ch.formats, filteredChannels, idx);
                }
            });

            chFragment.appendChild(card);
        });
        grid.appendChild(chFragment);

        const firstCh = grid.querySelector(".focusable");
        if (firstCh) SpatialNav.setFocus(firstCh);

    } catch (e) {
        grid.innerHTML = '<div class="error-placeholder">Failed to load channels.</div>';
    }
}

/**
 * 4. Helper: Play an item from the horizontal playlist strip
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

function cleanServerTitle(title, idx) {
    if (!title) return `Server ${idx + 1}`;
    return title.trim().replace(/\s+/g, " ");
}

function extractQuality(stream, title) {
    if (stream.quality) return stream.quality.toUpperCase();
    const text = `${title} ${stream.link || ""}`.toUpperCase();
    if (text.includes("4K") || text.includes("UHD")) return "4K";
    if (text.includes("FHD") || text.includes("1080")) return "FHD";
    if (text.includes("SD") || text.includes("480")) return "SD";
    return "HD";
}

/**
 * 5A. Auto-play top (first) server when opening a match/channel (no modal popup)
 */
async function playMatchDefault(channelId, channelTitle, fallbackFormats, parentPlaylist = null, parentIndex = 0) {
    const reqToken = ++playRequestToken;
    // Request fullscreen synchronously on user click before async stream fetch
    if (typeof VideoPlayer !== "undefined" && VideoPlayer.enterFullscreen) {
        VideoPlayer.enterFullscreen();
    }
    try {
        let streams = await PlayfyAPI.fetchChannelStreams(channelId);
        if (reqToken !== playRequestToken) return;
        if ((!streams || streams.length === 0) && fallbackFormats && fallbackFormats.length > 0) {
            streams = fallbackFormats.map(f => ({ title: f, link: "" }));
        }
        if (!streams || streams.length === 0) {
            openStreamModal(channelId, channelTitle, fallbackFormats, parentPlaylist, parentIndex);
            return;
        }

        if (parentPlaylist && parentPlaylist.length > 0) {
            VideoPlayer.setPlaylist(parentPlaylist, parentIndex, async (targetItem, targetIdx) => {
                await playPlaylistItem(targetItem, parentPlaylist, targetIdx);
            });
        }

        const topStream = streams[0];
        const serverLabel = cleanServerTitle(topStream.title, 0);
        VideoPlayer.playStream({
            link: topStream.link,
            title: serverLabel,
            channelTitle: channelTitle,
            api: topStream.api || "",
            type: topStream.type || "0",
            streams: streams,
            currentIndex: 0
        });
    } catch (e) {
        openStreamModal(channelId, channelTitle, fallbackFormats, parentPlaylist, parentIndex);
    }
}

/**
 * 5B. Open Channel/Server switcher modal from inside the player ("Channels" button)
 */
window.openCurrentStreamChannels = function (currentStream) {
    if (!currentStream || !currentStream.streams || currentStream.streams.length === 0) return;
    const modal = document.getElementById("stream-modal");
    const titleEl = document.getElementById("modal-stream-title");
    const listEl = document.getElementById("modal-stream-list");

    titleEl.textContent = currentStream.channelTitle || "Switch Channel / Server";
    listEl.innerHTML = "";

    currentStream.streams.forEach((s, idx) => {
        const item = document.createElement("div");
        const isCurrent = idx === (currentStream.currentIndex || 0);
        item.className = `modal-list-item focusable ${isCurrent ? "active" : ""}`;
        item.setAttribute("tabindex", "0");

        const serverLabel = cleanServerTitle(s.title, idx);
        const quality = extractQuality(s, serverLabel);

        item.innerHTML = `
            <div class="stream-icon-box">
                <svg viewBox="0 0 24 24" class="stream-play-icon"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>
            </div>
            <div class="stream-info-col">
                <span class="stream-name">${serverLabel}${isCurrent ? " (Playing)" : ""}</span>
            </div>
            <span class="stream-quality">${quality}</span>
            <span class="stream-arrow">›</span>
        `;

        item.addEventListener("click", () => {
            SpatialNav.closeModal();
            VideoPlayer.playStream({
                link: s.link,
                title: serverLabel,
                channelTitle: currentStream.channelTitle,
                api: s.api || "",
                type: s.type || "0",
                streams: currentStream.streams,
                currentIndex: idx
            });
        });

        listEl.appendChild(item);
    });

    SpatialNav.openModal(modal);
    const activeItem = listEl.querySelector(".modal-list-item.active") || listEl.querySelector(".focusable");
    if (activeItem) SpatialNav.setFocus(activeItem);
};

/**
 * 5C. Stream Selection Modal (fallback)
 */
async function openStreamModal(channelId, channelTitle, fallbackFormats, parentPlaylist = null, parentIndex = 0) {
    const modal = document.getElementById("stream-modal");
    const titleEl = document.getElementById("modal-stream-title");
    const listEl = document.getElementById("modal-stream-list");

    titleEl.textContent = channelTitle || "Select Stream";
    listEl.innerHTML = '<div class="loading-placeholder">Fetching stream links...</div>';

    const playerContainer = document.getElementById("player-container");
    if (playerContainer && playerContainer.style.display === "none") {
        playerContainer.style.display = "block";
    }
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
 * 6. Settings Tab
 */
function loadSettings() {
    const clearBtn = document.getElementById("setting-clear-cache");
    if (clearBtn && !clearBtn.dataset.bound) {
        clearBtn.dataset.bound = "1";
        clearBtn.addEventListener("click", async () => {
            try { localStorage.clear(); } catch (e) {}
            try { sessionStorage.clear(); } catch (e) {}
            if (typeof PlayfyAPI !== "undefined" && PlayfyAPI.clearCache) {
                PlayfyAPI.clearCache();
            }
            cachedFootballEvents = [];
            cachedSportsChannels = [];
            if (typeof caches !== "undefined" && caches.keys) {
                try {
                    const keys = await caches.keys();
                    await Promise.all(keys.map(k => caches.delete(k)));
                } catch (e) {}
            }
            alert("Cache, memory, and session data cleared successfully.");
        });
    }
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
