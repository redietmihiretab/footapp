/**
 * Red8Foot - Video Playback Engine
 * Supports Samsung Tizen AVPlay (hardware-accelerated) with HTML5 Video / HLS.js fallback.
 * Includes Volume Control (+ / -) and Fullscreen Management.
 */

const VideoPlayer = (function () {
    let isTizen = false;
    let isPlaying = false;
    let hlsInstance = null;
    let videoEl = null;
    let playerContainer = null;
    let osdTimer = null;
    let volumeTimer = null;
    let currentStream = null;
    let currentVolume = 1.0; // 0.0 to 1.0
    let timelineTimer = null;
    let isSeeking = false;
    let timelineTrackEl = null;
    let timelineProgressEl = null;
    let timelineBufferedEl = null;
    let timelineThumbEl = null;
    let timeCurrentEl = null;
    let timeTotalEl = null;
    let hasAttemptedProxy = false;
    let hasAttemptedShakaFallback = false;
    let hasEstablishedConnection = false;
    let reconnectAttempts = 0;
    const MAX_RECONNECT_ATTEMPTS = 5;
    let reconnectTimer = null;
    let stallTimer = null;
    let lastMediaRecoveryTime = 0;
    let activePlaybackUrl = "";
    let activeIsProxy = false;
    let originalTargetUrl = "";
    let currentHeaders = {};
    let shakaInstance = null;
    let playlistChannels = [];
    let currentPlaylistIndex = -1;
    let playlistSelectCallback = null;
    let channelStripEl = null;
    let channelCountEl = null;
    let isIdleState = false;
    let intentionalFullscreenExit = false;
    let playbackSessionId = 0;
    let stripScrollTimer = null;

    function loadSavedVolume() {
        try {
            const saved = localStorage.getItem("red8foot_volume");
            if (saved !== null) {
                const parsed = parseFloat(saved);
                if (!isNaN(parsed) && parsed >= 0 && parsed <= 1) {
                    currentVolume = parsed;
                }
            }
        } catch (e) {}
    }

    /**
     * Check if running on Samsung Tizen TV
     */
    function checkIsTizen() {
        return typeof window.webapis !== "undefined" && typeof window.webapis.avplay !== "undefined";
    }

    /**
     * Initialize Video Player DOM and Listeners
     */
    function init() {
        isTizen = checkIsTizen();
        loadSavedVolume();
        videoEl = document.getElementById("tv-video-element");
        playerContainer = document.getElementById("player-container");

        // Install Shaka Player polyfills for DASH & ClearKey DRM
        if (typeof shaka !== "undefined") {
            try {
                shaka.polyfill.installAll();
                console.log(`VideoPlayer: Shaka Player polyfills installed. Supported: ${shaka.Player.isBrowserSupported()}`);
            } catch (e) {
                console.warn("VideoPlayer: Shaka polyfills init error:", e);
            }
        }

        console.log(`VideoPlayer: Initialized. Engine: ${isTizen ? "Samsung AVPlay" : "HTML5 Video (HLS.js / Shaka Player)"}`);

        // Hook into TV media keys
        window.onTVMediaKey = handleMediaKey;

        // Activity listeners to show OSD & reset idle cleanliness timer
        playerContainer.addEventListener("mousemove", showOSD);
        playerContainer.addEventListener("mousedown", showOSD);
        playerContainer.addEventListener("touchstart", showOSD, { passive: true });
        playerContainer.addEventListener("click", showOSD);
        if (videoEl) {
            videoEl.addEventListener("dblclick", toggleFullscreen);
        }

        // Bind OSD buttons
        document.getElementById("player-btn-play")?.addEventListener("click", togglePlayPause);

        // If user presses Escape in browser fullscreen, return to last page
        const onFullscreenChange = () => {
            const inFs = !!(document.fullscreenElement || document.webkitFullscreenElement);
            if (!inFs && isPlaying && !intentionalFullscreenExit) {
                if (typeof window.returnToLastPage === "function") {
                    window.returnToLastPage();
                } else {
                    stop();
                }
            }
            if (!inFs) intentionalFullscreenExit = false;
        };
        document.addEventListener("fullscreenchange", onFullscreenChange);
        document.addEventListener("webkitfullscreenchange", onFullscreenChange);
        document.getElementById("player-btn-channels")?.addEventListener("click", () => {
            if (typeof window.openCurrentStreamChannels === "function") {
                window.openCurrentStreamChannels(currentStream);
            }
        });

        // Top Horizontal Channel Carousel elements & listeners
        channelStripEl = document.getElementById("player-channels-strip");
        channelCountEl = document.getElementById("player-channel-count");

        document.getElementById("player-strip-btn-prev")?.addEventListener("click", () => {
            if (channelStripEl) channelStripEl.scrollBy({ left: -320, behavior: "smooth" });
            showOSD();
        });
        document.getElementById("player-strip-btn-next")?.addEventListener("click", () => {
            if (channelStripEl) channelStripEl.scrollBy({ left: 320, behavior: "smooth" });
            showOSD();
        });

        if (channelStripEl) {
            channelStripEl.addEventListener("wheel", (e) => {
                if (e.deltaY !== 0) {
                    e.preventDefault();
                    channelStripEl.scrollLeft += e.deltaY;
                    showOSD();
                }
            }, { passive: false });

            channelStripEl.addEventListener("click", (e) => {
                const card = e.target.closest(".player-ch-card");
                if (!card) return;
                const idx = parseInt(card.dataset.index, 10);
                if (!isNaN(idx)) selectChannelByIndex(idx);
            });

            channelStripEl.addEventListener("focusin", (e) => {
                const card = e.target.closest(".player-ch-card");
                if (!card) return;
                card.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
                showOSD();
            });
        }

        // Timeline elements & click/scrub handler
        timelineTrackEl = document.getElementById("player-timeline-track");
        timelineProgressEl = document.getElementById("player-timeline-progress");
        timelineBufferedEl = document.getElementById("player-timeline-buffered");
        timelineThumbEl = document.getElementById("player-timeline-thumb");
        timeCurrentEl = document.getElementById("player-time-current");
        timeTotalEl = document.getElementById("player-time-total");

        if (timelineTrackEl) {
            timelineTrackEl.addEventListener("click", onTimelineClick);
        }

        // HTML5 video element timeupdate, progress, and connection stability watchers
        if (videoEl) {
            videoEl.addEventListener("timeupdate", updateTimeline);
            videoEl.addEventListener("progress", updateBuffered);
            videoEl.addEventListener("durationchange", updateTimeline);
            videoEl.addEventListener("playing", onVideoPlaying);
            videoEl.addEventListener("waiting", onVideoStalled);
            videoEl.addEventListener("stalled", onVideoStalled);
        }
    }

    /**
     * Open and play a stream URL
     */
    function playStream(streamInfo) {
        const sessionId = ++playbackSessionId;
        currentStream = streamInfo;
        hasEstablishedConnection = false;
        reconnectAttempts = 0;
        clearStabilityTimers();
        hideError();
        setConnectionStatus("connecting");
        const rawUrl = streamInfo.link || streamInfo.url;
        const title = streamInfo.title || "Live Stream";
        const subtitle = streamInfo.channelTitle || "";

        // Parse custom headers (syntax: url|Referer=...|User-Agent=...)
        const { url, headers } = PlayfyAPI.parseStreamUrl(rawUrl);

        console.log(`VideoPlayer: Playing "${title}" -> ${url}`, headers);

        // Update OSD info
        document.getElementById("player-title").textContent = title;
        document.getElementById("player-subtitle").textContent = subtitle;
        const channelsBtn = document.getElementById("player-btn-channels");
        if (channelsBtn) {
            channelsBtn.style.display = (streamInfo.streams && streamInfo.streams.length > 0) ? "inline-flex" : "none";
        }
        showLoading("Connecting to stream...");

        // Auto highlight current channel in top channel strip if present
        if (playlistChannels && playlistChannels.length > 0) {
            const foundIdx = playlistChannels.findIndex(ch => {
                const chTitle = (ch.title || ch.name || "").toLowerCase();
                const chSub = (ch.channelTitle || "").toLowerCase();
                const curT = title.toLowerCase();
                const curSub = subtitle.toLowerCase();
                return (chTitle && (chTitle === curT || chTitle === curSub)) ||
                       (chSub && (chSub === curT || chSub === curSub)) ||
                       (ch.id && (ch.id === streamInfo.channelId || ch.id === streamInfo.id));
            });
            if (foundIdx !== -1) {
                currentPlaylistIndex = foundIdx;
                updateChannelStripActive();
            }
        }

        // Show player container & enter fullscreen
        playerContainer.style.display = "block";
        isPlaying = true;
        enterFullscreen();

        // Focus the play/pause button by default
        const playBtn = document.getElementById("player-btn-play");
        if (playBtn) SpatialNav.setFocus(playBtn);

        showOSD();

        // Start Tizen AVPlay timeline polling interval if on Tizen
        if (timelineTimer) clearInterval(timelineTimer);
        if (isTizen) {
            timelineTimer = setInterval(updateTimeline, 500);
        }

        // Keep Samsung TV screen awake (turn off TV screensaver during playback)
        if (typeof webapis !== "undefined" && webapis.appcommon && webapis.appcommon.setScreenSaver) {
            try {
                webapis.appcommon.setScreenSaver(webapis.appcommon.AppCommonScreenSaverState.SCREEN_SAVER_OFF);
            } catch (e) {}
        }

        // Detect MPEG-DASH (.mpd or type === "1" or ClearKey DRM api present)
        const isDash = url.includes(".mpd") || streamInfo.type === "1" || streamInfo.type === 1;

        if (isDash) {
            console.log(`VideoPlayer: Stream is MPEG-DASH. Engine: Shaka Player (ClearKey DRM)`);
            if (isTizen) stopAVPlay();
            playWithShaka(url, headers, streamInfo.api, sessionId);
        } else if (isTizen) {
            playWithAVPlay(url, headers);
        } else {
            playWithHLS(url, headers);
        }
    }

    /**
     * Samsung Tizen AVPlay implementation (TV Hardware Acceleration)
     */
    function playWithAVPlay(url, headers) {
        try {
            stopAVPlay();

            webapis.avplay.open(url);
            webapis.avplay.setDisplayRect(0, 0, 1920, 1080);
            webapis.avplay.setDisplayMethod("PLAYER_DISPLAY_MODE_LETTER_BOX");

            // In Tizen AVPlay, custom headers are configured via setStreamingProperty
            if (headers["User-Agent"]) {
                webapis.avplay.setStreamingProperty("USER_AGENT", headers["User-Agent"]);
            }
            if (headers["Referer"]) {
                webapis.avplay.setStreamingProperty("CUSTOM_MESSAGE", `Referer=${headers["Referer"]}`);
            }

            // AVPlay Event Listeners
            const listener = {
                onbufferingstart: function () {
                    showLoading("Buffering...");
                },
                onbufferingprogress: function (percent) {
                    showLoading(`Buffering (${percent}%)...`);
                },
                onbufferingcomplete: function () {
                    hasEstablishedConnection = true;
                    reconnectAttempts = 0;
                    setConnectionStatus("stable");
                    hideLoading();
                },
                oncurrentplaytime: function (currentTime) {},
                onevent: function (eventType, eventData) {
                    console.log("AVPlay event:", eventType, eventData);
                },
                onerror: function (errorType) {
                    console.error("AVPlay error:", errorType);
                    if (hasEstablishedConnection && reconnectAttempts < 3 && isPlaying) {
                        reconnectAttempts++;
                        setConnectionStatus("reconnecting");
                        showLoading(`Reconnecting (${reconnectAttempts}/3)...`);
                        clearTimeout(reconnectTimer);
                        reconnectTimer = setTimeout(() => {
                            if (isPlaying) playWithAVPlay(url, headers);
                        }, 1500 * reconnectAttempts);
                        return;
                    }
                    setConnectionStatus("offline");
                    showError(`Playback error: ${errorType}`);
                }
            };

            webapis.avplay.setListener(listener);

            webapis.avplay.prepareAsync(function () {
                console.log("AVPlay: Prepared successfully. Starting playback...");
                hasEstablishedConnection = true;
                reconnectAttempts = 0;
                setConnectionStatus("stable");
                webapis.avplay.play();
                hideLoading();
            }, function (err) {
                console.error("AVPlay prepareAsync failed:", err);
                setConnectionStatus("offline");
                showError("Stream connection failed.");
            });

        } catch (e) {
            console.error("AVPlay exception:", e);
            showError("Unable to initialize AVPlay.");
        }
    }

    /**
     * Stop and close Tizen AVPlay
     */
    function stopAVPlay() {
        if (!isTizen) return;
        try {
            webapis.avplay.setListener(null);
        } catch (e) {}
        try {
            const state = webapis.avplay.getState();
            if (state === "PLAYING" || state === "PAUSED") {
                webapis.avplay.stop();
            }
            webapis.avplay.close();
        } catch (e) {}
    }

    /**
     * Parse ClearKey DRM keys from api string
     * e.g. "f3df7843080ae743bf865dc5fdf64c68:567c863bc12eb74788ea74888c042e1b"
     */
    function parseClearKeys(apiString) {
        const clearKeys = {};
        if (!apiString || typeof apiString !== "string") return clearKeys;
        const pairs = apiString.trim().split(/[,\s]+/);
        for (const pair of pairs) {
            const colonIdx = pair.indexOf(':');
            if (colonIdx !== -1) {
                const kid = pair.substring(0, colonIdx).trim().replace(/-/g, '').toLowerCase();
                const key = pair.substring(colonIdx + 1).trim().replace(/-/g, '').toLowerCase();
                if (kid && key) {
                    clearKeys[kid] = key;
                }
            }
        }
        return clearKeys;
    }

    /**
     * Stop and cleanup Shaka Player instance
     */
    async function stopShaka() {
        if (shakaInstance) {
            try {
                await shakaInstance.destroy();
            } catch (e) {}
            shakaInstance = null;
        }
    }

    /**
     * Stop and cleanup HLS.js instance
     */
    function stopHLS() {
        if (hlsInstance) {
            try {
                hlsInstance.destroy();
            } catch (e) {}
            hlsInstance = null;
        }
    }

    /**
     * MPEG-DASH + ClearKey DRM implementation via Shaka Player
     */
    async function playWithShaka(targetUrl, headers, apiString, sessionId = playbackSessionId) {
        stopHLS();
        await stopShaka();
        if (sessionId !== playbackSessionId || !isPlaying) return;

        if (videoEl) {
            videoEl.pause();
            videoEl.removeAttribute("src");
            videoEl.load();
            videoEl.volume = currentVolume;
        }

        if (typeof shaka === "undefined" || !shaka.Player.isBrowserSupported()) {
            console.error("Shaka Player is not available or browser does not support MSE/EME.");
            showError("MPEG-DASH stream playback is not supported on this browser.");
            return;
        }

        try {
            showLoading("Connecting to DASH stream...");
            const player = new shaka.Player();
            shakaInstance = player;
            await player.attach(videoEl);
            if (sessionId !== playbackSessionId || !isPlaying) {
                await player.destroy().catch(() => {});
                if (shakaInstance === player) shakaInstance = null;
                return;
            }

            // Configure ClearKey DRM if keys provided
            const clearKeys = parseClearKeys(apiString);
            if (Object.keys(clearKeys).length > 0) {
                console.log("VideoPlayer: Configuring Shaka ClearKey DRM:", clearKeys);
                player.configure({
                    drm: {
                        clearKeys: clearKeys
                    }
                });
            }

            // Stream buffer & retry tuning for live sports DASH (bounded MSE memory)
            player.configure({
                streaming: {
                    bufferingGoal: 12,
                    rebufferingGoal: 2,
                    bufferBehind: 10,
                    lowLatencyMode: false,
                    inaccurateManifestTolerance: 2,
                    retryParameters: {
                        maxAttempts: 5,
                        baseDelay: 1000,
                        backoffFactor: 2,
                        fuzzFactor: 0.5,
                        timeout: 20000
                    }
                },
                manifest: {
                    retryParameters: {
                        maxAttempts: 4,
                        baseDelay: 1000,
                        backoffFactor: 2,
                        fuzzFactor: 0.5,
                        timeout: 15000
                    },
                    dash: {
                        ignoreMinBufferTime: true
                    }
                }
            });

            player.addEventListener("error", (event) => {
                if (sessionId !== playbackSessionId || !isPlaying) return;
                const errDetail = event.detail || {};
                console.error("Shaka Player error event:", errDetail);
                // Only treat CRITICAL errors (severity === 2) as fatal
                const isCritical = typeof shaka !== "undefined" && shaka.util && shaka.util.Error
                    ? errDetail.severity === shaka.util.Error.Severity.CRITICAL
                    : errDetail.severity === 2;
                if (!isCritical) return;

                if (hasEstablishedConnection && reconnectAttempts < 3 && isPlaying) {
                    reconnectAttempts++;
                    setConnectionStatus("reconnecting");
                    showLoading(`Reconnecting DASH stream (${reconnectAttempts}/3)...`);
                    stopShaka();
                    clearTimeout(reconnectTimer);
                    reconnectTimer = setTimeout(() => {
                        if (isPlaying && sessionId === playbackSessionId) {
                            playWithShaka(targetUrl, headers, apiString, sessionId);
                        }
                    }, 1500 * reconnectAttempts);
                    return;
                }

                stopShaka();
                setConnectionStatus("offline");
                handleStreamFailure(false);
            });

            await player.load(targetUrl);
            if (sessionId !== playbackSessionId || !isPlaying) {
                await player.destroy().catch(() => {});
                if (shakaInstance === player) shakaInstance = null;
                return;
            }
            console.log("VideoPlayer: DASH stream loaded successfully via Shaka Player.");
            hasEstablishedConnection = true;
            reconnectAttempts = 0;
            setConnectionStatus("stable");
            videoEl.play().catch(e => console.warn("Autoplay policy blocked:", e));
            hideLoading();

        } catch (err) {
            if (sessionId !== playbackSessionId || !isPlaying) return;
            console.error("VideoPlayer: Shaka load failed:", err);
            await stopShaka();
            handleStreamFailure(false);
        }
    }

    /**
     * HTML5 Video + HLS.js implementation (Browser / Testing / Fallback)
     * Strategy:
     * 1. Try playing stream URL directly first (no proxy overhead, zero latency, works with CORS-enabled CDN streams).
     * 2. If direct playback encounters network/CORS/403 error and custom headers (Referer/UA) exist,
     *    automatically retry through the /proxy/stream endpoint.
     * 3. If stream fails completely, offer instant "Next Server" switching.
     */
    function playWithHLS(targetUrl, headers) {
        stopShaka();
        stopHLS();

        if (videoEl) {
            videoEl.pause();
            videoEl.removeAttribute("src");
            videoEl.load();
        }

        // Apply volume
        if (videoEl) videoEl.volume = currentVolume;

        originalTargetUrl = targetUrl;
        currentHeaders = headers || {};
        hasAttemptedProxy = false;
        hasAttemptedShakaFallback = false;

        // Try direct playback first
        loadHlsJs(targetUrl, false);
    }

    function clearStabilityTimers() {
        if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
        }
        if (stallTimer) {
            clearTimeout(stallTimer);
            stallTimer = null;
        }
    }

    function setConnectionStatus(state) {
        const badge = document.getElementById("player-conn-badge");
        if (!badge) return;
        badge.className = `card-badge badge-conn badge-conn-${state}`;
        if (state === "stable") badge.textContent = "● STABLE";
        else if (state === "reconnecting") badge.textContent = "↻ RECONNECTING";
        else if (state === "offline") badge.textContent = "✕ OFFLINE";
        else badge.textContent = "◌ CONNECTING";
    }

    function onVideoPlaying() {
        if (!isPlaying) return;
        hasEstablishedConnection = true;
        reconnectAttempts = 0;
        clearStabilityTimers();
        setConnectionStatus("stable");
        hideLoading();
    }

    function onVideoStalled() {
        if (!isPlaying || !videoEl || videoEl.paused || !hasEstablishedConnection) return;
        if (stallTimer) return;
        stallTimer = setTimeout(() => {
            stallTimer = null;
            if (!isPlaying || !videoEl || videoEl.paused) return;
            if (hlsInstance && reconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
                reconnectAttempts++;
                console.warn(`VideoPlayer: Stream stalled, attempting recovery (${reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS})`);
                setConnectionStatus("reconnecting");
                showLoading(`Buffering / Reconnecting (${reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS})...`);
                try {
                    hlsInstance.startLoad();
                } catch (e) {
                    loadHlsJs(activePlaybackUrl, activeIsProxy);
                }
            }
        }, 12000);
    }

    function loadHlsJs(url, isProxy) {
        activePlaybackUrl = url;
        activeIsProxy = isProxy;

        if (typeof Hls !== "undefined" && Hls.isSupported()) {
            hlsInstance = new Hls({
                maxBufferLength: 15,
                maxMaxBufferLength: 30,
                maxBufferSize: 20 * 1000 * 1000,
                backBufferLength: 8,
                enableWorker: true,
                lowLatencyMode: false,
                liveSyncDurationCount: 3,
                liveMaxLatencyDurationCount: 10,
                manifestLoadingTimeOut: 15000,
                manifestLoadingMaxRetry: 4,
                manifestLoadingRetryDelay: 1000,
                levelLoadingTimeOut: 15000,
                levelLoadingMaxRetry: 4,
                levelLoadingRetryDelay: 1000,
                fragLoadingTimeOut: 20000,
                fragLoadingMaxRetry: 6,
                fragLoadingRetryDelay: 1000
            });

            hlsInstance.loadSource(url);
            hlsInstance.attachMedia(videoEl);

            hlsInstance.on(Hls.Events.MANIFEST_PARSED, function () {
                hasEstablishedConnection = true;
                reconnectAttempts = 0;
                setConnectionStatus("stable");
                videoEl.play().catch(e => console.warn("Autoplay policy blocked:", e));
                hideLoading();
            });

            hlsInstance.on(Hls.Events.FRAG_LOADED, function () {
                if (reconnectAttempts > 0 || stallTimer) {
                    reconnectAttempts = 0;
                    clearStabilityTimers();
                    setConnectionStatus("stable");
                    hideLoading();
                }
                hasEstablishedConnection = true;
            });

            hlsInstance.on(Hls.Events.ERROR, function (event, data) {
                if (!data.fatal) return;

                switch (data.type) {
                    case Hls.ErrorTypes.NETWORK_ERROR: {
                        console.warn(`HLS.js network error (established=${hasEstablishedConnection}, attempt=${reconnectAttempts + 1}, isProxy=${isProxy}):`, data.details);

                        // If manifestParsingError occurred, fallback to Shaka Player (DASH)
                        if (data.details === "manifestParsingError") {
                            if (typeof shaka !== "undefined" && shaka.Player.isBrowserSupported() && !hasAttemptedShakaFallback) {
                                hasAttemptedShakaFallback = true;
                                console.log("HLS manifest parsing error: attempting fallback to Shaka Player (DASH)...");
                                stopHLS();
                                playWithShaka(originalTargetUrl, currentHeaders, currentStream?.api);
                                return;
                            }
                            stopHLS();
                            setConnectionStatus("offline");
                            handleStreamFailure(isProxy);
                            return;
                        }

                        const ref = currentHeaders["Referer"] || currentHeaders["referer"];
                        const ua = currentHeaders["User-Agent"] || currentHeaders["user-agent"] || "";

                        // Initial connection failed (e.g. 403/CORS) -> switch to /proxy/stream
                        if (!isProxy && !hasAttemptedProxy && !hasEstablishedConnection) {
                            hasAttemptedProxy = true;
                            console.log("Direct stream failed. Retrying through /proxy/stream...");
                            showLoading("Retrying via stream proxy...");
                            stopHLS();
                            const proxyUrl = `/proxy/stream?url=${encodeURIComponent(originalTargetUrl)}&referer=${encodeURIComponent(ref || "")}&ua=${encodeURIComponent(ua)}`;
                            loadHlsJs(proxyUrl, true);
                            return;
                        }

                        // Once connection is established, auto-reconnect on transient glitches/timeouts
                        if (hasEstablishedConnection && reconnectAttempts < MAX_RECONNECT_ATTEMPTS && isPlaying) {
                            reconnectAttempts++;
                            const delay = Math.min(6000, 1200 * reconnectAttempts);
                            setConnectionStatus("reconnecting");
                            showLoading(`Reconnecting to server (${reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS})...`);
                            clearTimeout(reconnectTimer);
                            reconnectTimer = setTimeout(() => {
                                if (!isPlaying) return;
                                if (data.details === "manifestLoadError" || data.details === "levelLoadError" || !hlsInstance) {
                                    stopHLS();
                                    loadHlsJs(url, isProxy);
                                } else {
                                    hlsInstance.startLoad();
                                }
                            }, delay);
                            return;
                        }

                        // Initial connection failed with hard HTTP error (502/504/404) or retries exhausted
                        stopHLS();
                        setConnectionStatus("offline");
                        handleStreamFailure(isProxy);
                        break;
                    }
                    case Hls.ErrorTypes.MEDIA_ERROR: {
                        const now = Date.now();
                        console.error("HLS.js fatal media error, recovering...");
                        if (now - lastMediaRecoveryTime < 5000) {
                            hlsInstance.swapAudioCodec();
                        }
                        lastMediaRecoveryTime = now;
                        hlsInstance.recoverMediaError();
                        break;
                    }
                    default:
                        console.error("HLS.js unrecoverable fatal error:", data);
                        stopHLS();
                        setConnectionStatus("offline");
                        handleStreamFailure(isProxy);
                        break;
                }
            });
        } else {
            // Native video element support
            videoEl.src = url;
            videoEl.play().then(() => {
                hasEstablishedConnection = true;
                setConnectionStatus("stable");
                hideLoading();
            }).catch(() => {
                setConnectionStatus("offline");
                handleStreamFailure(isProxy);
            });
        }
    }

    /**
     * Volume Adjustment (+ / -)
     */
    function adjustVolume(delta) {
        currentVolume = Math.max(0, Math.min(1.0, currentVolume + delta));
        currentVolume = Math.round(currentVolume * 10) / 10; // 0.1 steps

        if (videoEl) {
            videoEl.volume = currentVolume;
        }
        try {
            localStorage.setItem("red8foot_volume", String(currentVolume));
        } catch (e) {}

        // Show Volume HUD
        const hud = document.getElementById("player-volume-hud");
        const fill = document.getElementById("volume-bar-fill");
        const text = document.getElementById("volume-text");

        if (hud && fill && text) {
            const pct = Math.round(currentVolume * 100);
            fill.style.width = `${pct}%`;
            text.textContent = `${pct}%`;
            hud.classList.add("visible");

            clearTimeout(volumeTimer);
            volumeTimer = setTimeout(() => {
                hud.classList.remove("visible");
            }, 2000);
        }

        showOSD();
    }

    /**
     * Fullscreen Management
     */
    function enterFullscreen() {
        if (isTizen || !playerContainer) return;
        if (navigator.userActivation && !navigator.userActivation.isActive) return;
        if (!document.fullscreenElement && !document.webkitFullscreenElement) {
            try {
                if (playerContainer.requestFullscreen) {
                    playerContainer.requestFullscreen().catch(() => {});
                } else if (playerContainer.webkitRequestFullscreen) {
                    playerContainer.webkitRequestFullscreen();
                }
            } catch (e) {}
        }
    }

    function exitFullscreen() {
        if (isTizen) return;
        if (document.fullscreenElement || document.webkitFullscreenElement) {
            intentionalFullscreenExit = true;
            try {
                if (document.exitFullscreen) {
                    document.exitFullscreen().catch(() => {});
                } else if (document.webkitExitFullscreen) {
                    document.webkitExitFullscreen();
                }
            } catch (e) {}
        }
    }

    function toggleFullscreen() {
        if (!document.fullscreenElement && !document.webkitFullscreenElement) {
            enterFullscreen();
        } else {
            exitFullscreen();
        }
        showOSD();
    }

    /**
     * Stop playback and close player view
     */
    function stop() {
        console.log("VideoPlayer: Stopping playback...");
        playbackSessionId++;
        isPlaying = false;
        currentStream = null;
        hasAttemptedProxy = false;
        hasAttemptedShakaFallback = false;
        hasEstablishedConnection = false;
        reconnectAttempts = 0;
        clearStabilityTimers();

        if (timelineTimer) {
            clearInterval(timelineTimer);
            timelineTimer = null;
        }
        if (osdTimer) {
            clearTimeout(osdTimer);
            osdTimer = null;
        }
        if (volumeTimer) {
            clearTimeout(volumeTimer);
            volumeTimer = null;
        }
        if (stripScrollTimer) {
            clearTimeout(stripScrollTimer);
            stripScrollTimer = null;
        }
        resetTimelineUI();

        if (isTizen) {
            stopAVPlay();
        }

        stopHLS();
        stopShaka();

        if (videoEl) {
            videoEl.pause();
            videoEl.removeAttribute("src");
            videoEl.load();
        }

        isIdleState = false;
        if (playerContainer) {
            playerContainer.classList.remove("idle");
            playerContainer.style.display = "none";
        }
        exitFullscreen();
        document.body.classList.remove("player-idle");
        hideLoading();
        hideError();
        const channelsBtn = document.getElementById("player-btn-channels");
        if (channelsBtn) channelsBtn.style.display = "none";

        // Restore Samsung TV screen saver
        if (typeof webapis !== "undefined" && webapis.appcommon && webapis.appcommon.setScreenSaver) {
            try {
                webapis.appcommon.setScreenSaver(webapis.appcommon.AppCommonScreenSaverState.SCREEN_SAVER_ON);
            } catch (e) {}
        }
    }

    /**
     * Toggle Play / Pause
     */
    function togglePlayPause() {
        if (!isPlaying) return;

        if (isTizen && !shakaInstance) {
            try {
                const state = webapis.avplay.getState();
                if (state === "PLAYING") {
                    webapis.avplay.pause();
                    updatePlayBtn(false);
                } else if (state === "PAUSED") {
                    webapis.avplay.play();
                    updatePlayBtn(true);
                }
            } catch (e) {}
        } else if (videoEl) {
            if (videoEl.paused) {
                videoEl.play();
                updatePlayBtn(true);
            } else {
                videoEl.pause();
                updatePlayBtn(false);
            }
        }
        showOSD();
    }

    function updatePlayBtn(isNowPlaying) {
        const iconPause = document.getElementById("player-icon-pause");
        const iconPlay = document.getElementById("player-icon-play");
        if (iconPause && iconPlay) {
            iconPause.style.display = isNowPlaying ? "block" : "none";
            iconPlay.style.display = isNowPlaying ? "none" : "block";
        }
    }

    /**
     * TV Media Key handler
     */
    function handleMediaKey(keyCode) {
        if (!isPlaying) return;
        const K = SpatialNav.KEYS;
        switch (keyCode) {
            case K.PLAY:
            case K.PAUSE:
            case K.PLAY_PAUSE:
                togglePlayPause();
                break;
            case K.STOP:
                stop();
                break;
            case K.FAST_FORWARD:
                seek(10);
                break;
            case K.REWIND:
                seek(-10);
                break;
            case K.VOL_UP:
                adjustVolume(0.1);
                break;
            case K.VOL_DOWN:
                adjustVolume(-0.1);
                break;
        }
    }

    function seek(seconds) {
        if (isTizen && !shakaInstance) {
            try {
                const cur = webapis.avplay.getCurrentTime();
                const dur = webapis.avplay.getDuration();
                let nextTime = cur + seconds * 1000;
                if (dur > 0) nextTime = Math.max(0, Math.min(dur, nextTime));
                webapis.avplay.seekTo(nextTime);
            } catch (e) {}
        } else if (videoEl && !isNaN(videoEl.duration) && isFinite(videoEl.duration)) {
            videoEl.currentTime = Math.max(0, Math.min(videoEl.duration, videoEl.currentTime + seconds));
        }
        updateTimeline();
        showOSD();
    }

    /**
     * Format seconds to HH:MM:SS or MM:SS
     */
    function formatTime(seconds) {
        if (!seconds || isNaN(seconds) || seconds < 0 || !isFinite(seconds)) return "00:00";
        const h = Math.floor(seconds / 3600);
        const m = Math.floor((seconds % 3600) / 60);
        const s = Math.floor(seconds % 60);
        if (h > 0) {
            return `${h}:${m < 10 ? '0' : ''}${m}:${s < 10 ? '0' : ''}${s}`;
        }
        return `${m < 10 ? '0' : ''}${m}:${s < 10 ? '0' : ''}${s}`;
    }

    /**
     * Update playback timeline and track progress
     */
    function updateTimeline() {
        if (!isPlaying || isSeeking) return;

        let currentTime = 0;
        let duration = 0;

        if (isTizen && !shakaInstance) {
            try {
                currentTime = (webapis.avplay.getCurrentTime() || 0) / 1000;
                duration = (webapis.avplay.getDuration() || 0) / 1000;
            } catch (e) {}
        } else if (videoEl) {
            currentTime = videoEl.currentTime || 0;
            duration = videoEl.duration || 0;
        }

        const isLive = !duration || isNaN(duration) || !isFinite(duration) || duration <= 0;

        if (timeCurrentEl) {
            timeCurrentEl.textContent = formatTime(currentTime);
        }

        if (timeTotalEl) {
            timeTotalEl.textContent = isLive ? "LIVE" : formatTime(duration);
        }

        const pct = isLive ? 100 : Math.min(100, Math.max(0, (currentTime / duration) * 100));

        if (timelineProgressEl) {
            timelineProgressEl.style.width = `${pct}%`;
        }
        if (timelineThumbEl) {
            timelineThumbEl.style.left = `${pct}%`;
        }

        if ((!isTizen || shakaInstance) && videoEl) {
            updateBuffered();
        }
    }

    /**
     * Update buffered range fill on timeline
     */
    function updateBuffered() {
        if (!videoEl || !timelineBufferedEl || !videoEl.duration || !isFinite(videoEl.duration)) return;
        try {
            const buffered = videoEl.buffered;
            if (buffered && buffered.length > 0) {
                const loadedEnd = buffered.end(buffered.length - 1);
                const bufPct = Math.min(100, Math.max(0, (loadedEnd / videoEl.duration) * 100));
                timelineBufferedEl.style.width = `${bufPct}%`;
            }
        } catch (e) {}
    }

    /**
     * Seek when user clicks on timeline track
     */
    function onTimelineClick(e) {
        if (!timelineTrackEl || !isPlaying) return;
        const rect = timelineTrackEl.getBoundingClientRect();
        const clickX = e.clientX - rect.left;
        const pct = Math.max(0, Math.min(1, clickX / rect.width));

        let duration = 0;
        if (isTizen) {
            try {
                duration = (webapis.avplay.getDuration() || 0) / 1000;
            } catch (e) {}
        } else if (videoEl) {
            duration = videoEl.duration || 0;
        }

        if (duration > 0 && isFinite(duration)) {
            const targetTime = duration * pct;
            if (isTizen) {
                try {
                    webapis.avplay.seekTo(targetTime * 1000);
                } catch (e) {}
            } else if (videoEl) {
                videoEl.currentTime = targetTime;
            }
            updateTimeline();
        }
        showOSD();
    }

    function resetTimelineUI() {
        if (timelineProgressEl) timelineProgressEl.style.width = "0%";
        if (timelineBufferedEl) timelineBufferedEl.style.width = "0%";
        if (timelineThumbEl) timelineThumbEl.style.left = "0%";
        if (timeCurrentEl) timeCurrentEl.textContent = "00:00";
        if (timeTotalEl) timeTotalEl.textContent = "00:00";
    }

    /**
     * OSD & Fullscreen Screen Cleanliness (Auto-hide cursor & UI when idle)
     */
    function showOSD() {
        if (!playerContainer) return;
        isIdleState = false;
        playerContainer.classList.remove("idle");
        document.body.classList.remove("player-idle");

        const osd = document.getElementById("player-osd");
        if (osd) osd.classList.add("visible");

        clearTimeout(osdTimer);
        osdTimer = setTimeout(() => {
            const errorVisible = document.getElementById("player-error")?.classList.contains("visible");
            const modalOpen = SpatialNav?.isModalOpen && SpatialNav.isModalOpen();
            if (isPlaying && !errorVisible && !modalOpen) {
                // If cursor is not moving or TV remote is idle, make screen 100% clean
                isIdleState = true;
                playerContainer.classList.add("idle");
                document.body.classList.add("player-idle");
                if (osd) osd.classList.remove("visible");
                if (document.activeElement && playerContainer.contains(document.activeElement)) {
                    document.activeElement.blur();
                }
            }
        }, 2500);
    }

    function showLoading(msg) {
        const spinner = document.getElementById("player-spinner");
        const statusText = document.getElementById("player-status-text");
        if (spinner) spinner.style.display = "flex";
        if (statusText) statusText.textContent = msg || "Loading...";
    }

    function hideLoading() {
        const spinner = document.getElementById("player-spinner");
        if (spinner) spinner.style.display = "none";
    }

    function handleStreamFailure(isProxy) {
        hideLoading();
        const errView = document.getElementById("player-error");
        const errMsg = document.getElementById("player-error-msg");
        const nextBtn = document.getElementById("player-btn-next");
        const retryBtn = document.getElementById("player-btn-retry");

        let msg = isProxy
            ? "Stream server offline or proxy unavailable. Please choose another stream."
            : "Stream server offline (404/403 or CORS). Please choose another stream.";

        if (errView) {
            errView.classList.add("visible");
            if (errMsg) errMsg.textContent = msg;

            if (currentStream && currentStream.streams && currentStream.streams.length > 1) {
                const nextIdx = ((currentStream.currentIndex || 0) + 1) % currentStream.streams.length;
                const nextStream = currentStream.streams[nextIdx];
                if (nextBtn) {
                    nextBtn.style.display = "inline-flex";
                    nextBtn.textContent = `Try Next Server (${nextIdx + 1}/${currentStream.streams.length})`;
                    nextBtn.onclick = function () {
                        hideError();
                        const serverTitle = nextStream.title || `Server ${nextIdx + 1}`;
                        playStream({
                            link: nextStream.link || nextStream.url,
                            title: serverTitle,
                            channelTitle: currentStream.channelTitle,
                            api: nextStream.api || "",
                            type: nextStream.type || "0",
                            streams: currentStream.streams,
                            currentIndex: nextIdx
                        });
                    };
                    SpatialNav.setFocus(nextBtn);
                    return;
                }
            } else if (nextBtn) {
                nextBtn.style.display = "none";
            }

            if (retryBtn) SpatialNav.setFocus(retryBtn);
        }
    }

    function showError(msg) {
        hideLoading();
        const errView = document.getElementById("player-error");
        const errMsg = document.getElementById("player-error-msg");
        const nextBtn = document.getElementById("player-btn-next");
        if (nextBtn) nextBtn.style.display = "none";
        if (errView) {
            errView.classList.add("visible");
            if (errMsg) errMsg.textContent = msg;
            const retryBtn = document.getElementById("player-btn-retry");
            if (retryBtn) SpatialNav.setFocus(retryBtn);
        }
    }

    function hideError() {
        const errView = document.getElementById("player-error");
        if (errView) errView.classList.remove("visible");
        const nextBtn = document.getElementById("player-btn-next");
        if (nextBtn) {
            nextBtn.style.display = "none";
            nextBtn.onclick = null;
        }
    }

    /**
     * Playlist / Top Horizontal Channel Carousel Management
     */
    function setPlaylist(channels, currentIndex = 0, onSelectCallback = null) {
        playlistChannels = Array.isArray(channels) ? channels : [];
        currentPlaylistIndex = (currentIndex >= 0 && currentIndex < playlistChannels.length) ? currentIndex : 0;
        playlistSelectCallback = onSelectCallback;
        renderChannelStrip();
    }

    function renderChannelStrip() {
        if (!channelStripEl) return;
        channelStripEl.innerHTML = "";

        const stripContainer = document.getElementById("player-channels-strip-container");
        if (!playlistChannels || playlistChannels.length === 0) {
            if (channelCountEl) channelCountEl.style.display = "none";
            if (stripContainer) stripContainer.style.display = "none";
            return;
        }

        if (stripContainer) stripContainer.style.display = "flex";
        if (channelCountEl) {
            channelCountEl.textContent = `${playlistChannels.length} CHANNELS`;
            channelCountEl.style.display = "inline-block";
        }

        const MAX_STRIP_ITEMS = 60;
        const total = playlistChannels.length;
        let startIdx = 0;
        let endIdx = total;
        if (total > MAX_STRIP_ITEMS) {
            const half = Math.floor(MAX_STRIP_ITEMS / 2);
            startIdx = Math.max(0, Math.min(total - MAX_STRIP_ITEMS, currentPlaylistIndex - half));
            endIdx = startIdx + MAX_STRIP_ITEMS;
        }

        const fragment = document.createDocumentFragment();
        for (let idx = startIdx; idx < endIdx; idx++) {
            const ch = playlistChannels[idx];
            const card = document.createElement("div");
            const isActive = idx === currentPlaylistIndex;
            card.className = `player-ch-card focusable ${isActive ? "active" : ""}`;
            card.setAttribute("tabindex", "0");
            card.setAttribute("role", "button");
            card.dataset.index = idx;

            const title = ch.title || ch.name || `Channel ${idx + 1}`;
            const subtitle = ch.channelTitle || ch.subtitle || (ch.eventInfo?.eventName) || (isActive ? "PLAYING" : "LIVE");
            const image = ch.image || ch.logo || ch.tvgLogo || ch.eventInfo?.teamAFlag || "icon.png";

            card.innerHTML = `
                <div class="player-ch-logo-box">
                    <img class="player-ch-logo" src="${image}" loading="lazy" decoding="async" onerror="this.src='icon.png'" alt="${title}">
                </div>
                <div class="player-ch-info">
                    <span class="player-ch-name">${title}</span>
                    <span class="player-ch-sub">
                        ${isActive ? '<span class="player-ch-status-dot"></span>PLAYING' : subtitle}
                    </span>
                </div>
            `;

            fragment.appendChild(card);
        }
        channelStripEl.appendChild(fragment);

        // Scroll active item into view
        if (stripScrollTimer) clearTimeout(stripScrollTimer);
        stripScrollTimer = setTimeout(() => {
            stripScrollTimer = null;
            updateChannelStripActive();
        }, 120);
    }

    function updateChannelStripActive() {
        if (!channelStripEl) return;
        const cards = channelStripEl.querySelectorAll(".player-ch-card");
        cards.forEach((c) => {
            const idx = parseInt(c.dataset.index, 10);
            const isAct = idx === currentPlaylistIndex;
            c.classList.toggle("active", isAct);
            const sub = c.querySelector(".player-ch-sub");
            if (sub && playlistChannels[idx]) {
                const ch = playlistChannels[idx];
                const originalSub = ch.channelTitle || ch.subtitle || (ch.eventInfo?.eventName) || "LIVE";
                sub.innerHTML = isAct ? '<span class="player-ch-status-dot"></span>PLAYING' : originalSub;
            }
            if (isAct) {
                c.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
            }
        });
    }

    function selectChannelByIndex(idx) {
        if (!playlistChannels || idx < 0 || idx >= playlistChannels.length) return;
        currentPlaylistIndex = idx;
        updateChannelStripActive();
        showOSD();

        const target = playlistChannels[idx];
        if (playlistSelectCallback) {
            playlistSelectCallback(target, idx);
        } else if (target.link) {
            playStream({
                link: target.link,
                title: target.title || "Live Channel",
                channelTitle: target.channelTitle || "",
                api: target.api || "",
                type: target.type || "0"
            });
        }
    }

    function nextChannel() {
        if (!playlistChannels || playlistChannels.length === 0) return;
        const nextIdx = (currentPlaylistIndex + 1) % playlistChannels.length;
        selectChannelByIndex(nextIdx);
    }

    function previousChannel() {
        if (!playlistChannels || playlistChannels.length === 0) return;
        const prevIdx = (currentPlaylistIndex - 1 + playlistChannels.length) % playlistChannels.length;
        selectChannelByIndex(prevIdx);
    }

    return {
        init,
        playStream,
        stop,
        togglePlayPause,
        adjustVolume,
        toggleFullscreen,
        enterFullscreen,
        exitFullscreen,
        seek,
        showOSD,
        setPlaylist,
        renderChannelStrip,
        nextChannel,
        previousChannel,
        getPlaylist: () => playlistChannels,
        isIdle: () => isIdleState,
        isPlaybackActive: () => isPlaying
    };
})();
