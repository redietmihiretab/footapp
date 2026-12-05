/**
 * Red8Foot - Spatial Navigation & TV Remote Control Engine
 * Manages D-pad directional navigation, focus states, and Tizen remote keys.
 */

const SpatialNav = (function () {
    let currentFocus = null;
    let modalStack = [];
    const FOCUS_CLASS = "focused";

    // Tizen Remote Control Key Map
    const KEYS = {
        LEFT: 37,
        UP: 38,
        RIGHT: 39,
        DOWN: 40,
        ENTER: 13,
        BACK_TIZEN: 10009,
        BACK_WEB: 27,
        BACKSPACE: 8,
        PLAY: 415,
        PAUSE: 19,
        PLAY_PAUSE: 10252,
        STOP: 413,
        FAST_FORWARD: 417,
        REWIND: 412,
        VOL_UP: 447,
        VOL_DOWN: 448,
        MUTE: 449,
        CH_UP: 427,
        CH_DOWN: 428
    };

    /**
     * Register Tizen TV hardware keys
     */
    function registerTizenKeys() {
        if (typeof tizen !== "undefined" && tizen.tvinputdevice) {
            const keysToRegister = [
                "MediaPlay",
                "MediaPause",
                "MediaPlayPause",
                "MediaStop",
                "MediaFastForward",
                "MediaRewind",
                "VolumeUp",
                "VolumeDown",
                "VolumeMute",
                "ChannelUp",
                "ChannelDown",
                "0", "1", "2", "3", "4", "5", "6", "7", "8", "9"
            ];
            keysToRegister.forEach(keyName => {
                try {
                    tizen.tvinputdevice.registerKey(keyName);
                } catch (e) {
                    // Ignore unsupported key registrations
                }
            });
            console.log("SpatialNav: Tizen TV input keys registered successfully.");
        }
    }

    /**
     * Get all currently visible and active focusable elements
     */
    function getFocusableElements() {
        const scope = modalStack.length > 0 
            ? modalStack[modalStack.length - 1].modalEl 
            : document;
        
        const candidates = scope.querySelectorAll(".focusable");
        const visible = [];
        for (let i = 0; i < candidates.length; i++) {
            const el = candidates[i];
            if (el.offsetParent === null) continue;
            if (typeof el.checkVisibility === "function") {
                if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
            } else {
                const style = window.getComputedStyle(el);
                if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") continue;
            }
            visible.push(el);
        }
        return visible;
    }

    /**
     * Set focus to a specific element
     */
    function setFocus(el, scrollToView = true) {
        if (!el) return;
        if (currentFocus && currentFocus !== el) {
            if (currentFocus.isConnected) {
                currentFocus.classList.remove(FOCUS_CLASS);
                if (currentFocus.onBlur) currentFocus.onBlur();
            }
            currentFocus = null;
        }

        currentFocus = el;
        currentFocus.classList.add(FOCUS_CLASS);

        if (scrollToView) {
            currentFocus.scrollIntoView({
                behavior: "smooth",
                block: "center",
                inline: "center"
            });
        }

        if (currentFocus.onFocus) {
            currentFocus.onFocus();
        }
    }

    /**
     * Find nearest focusable neighbor in the given direction (Euclidean distance)
     */
    function findNearestNeighbor(dir) {
        if (currentFocus && !currentFocus.isConnected) {
            currentFocus = null;
        }
        if (!currentFocus) {
            const elements = getFocusableElements();
            return elements.length > 0 ? elements[0] : null;
        }

        const elements = getFocusableElements();
        const curRect = currentFocus.getBoundingClientRect();
        const curCenterX = curRect.left + curRect.width / 2;
        const curCenterY = curRect.top + curRect.height / 2;

        let bestCandidate = null;
        let minDistance = Infinity;

        for (let i = 0; i < elements.length; i++) {
            const el = elements[i];
            if (el === currentFocus) continue;

            const targetRect = el.getBoundingClientRect();
            const targetCenterX = targetRect.left + targetRect.width / 2;
            const targetCenterY = targetRect.top + targetRect.height / 2;

            const dx = targetCenterX - curCenterX;
            const dy = targetCenterY - curCenterY;

            let isEligible = false;
            let primaryDist = 0;
            let secondaryDist = 0;

            switch (dir) {
                case "UP":
                    isEligible = dy < -10;
                    primaryDist = Math.abs(dy);
                    secondaryDist = Math.abs(dx);
                    break;
                case "DOWN":
                    isEligible = dy > 10;
                    primaryDist = Math.abs(dy);
                    secondaryDist = Math.abs(dx);
                    break;
                case "LEFT":
                    isEligible = dx < -10;
                    primaryDist = Math.abs(dx);
                    secondaryDist = Math.abs(dy);
                    break;
                case "RIGHT":
                    isEligible = dx > 10;
                    primaryDist = Math.abs(dx);
                    secondaryDist = Math.abs(dy);
                    break;
            }

            if (isEligible) {
                const distance = primaryDist + secondaryDist * 2.5;
                if (distance < minDistance) {
                    minDistance = distance;
                    bestCandidate = el;
                }
            }
        }

        return bestCandidate;
    }

    /**
     * Handle keydown events
     */
    function handleKeyDown(e) {
        const keyCode = e.keyCode || e.which;

        // Wake up player controls and reset clean screen timer on any key press
        if (typeof VideoPlayer !== "undefined" && VideoPlayer.isPlaybackActive()) {
            const wasIdle = VideoPlayer.isIdle && VideoPlayer.isIdle();
            VideoPlayer.showOSD();

            // If the TV screen was completely clean / idle, first ENTER press wakes up the screen
            // so the user can see what's playing and browse channels rather than triggering a hidden click
            if (wasIdle && keyCode === KEYS.ENTER) {
                e.preventDefault();
                e.stopPropagation();
                const activeCard = document.querySelector("#player-channels-strip .player-ch-card.active");
                const playBtn = document.getElementById("player-btn-play");
                if (activeCard) {
                    setFocus(activeCard);
                } else if (playBtn) {
                    setFocus(playBtn);
                }
                return;
            }
        }

        // 1. Back Key Handler
        if (keyCode === KEYS.BACK_TIZEN || keyCode === KEYS.BACK_WEB || keyCode === KEYS.BACKSPACE) {
            e.preventDefault();
            e.stopPropagation();

            if (modalStack.length > 0) {
                closeModal();
                return;
            }

            if (window.onTVBack) {
                const handled = window.onTVBack();
                if (handled) return;
            }

            // If at top-level, confirm exit
            if (confirm("Exit Red8Foot?")) {
                if (typeof tizen !== "undefined" && tizen.application) {
                    tizen.application.getCurrentApplication().exit();
                } else {
                    window.close();
                }
            }
            return;
        }

        // 2. Volume Keys / Keyboard Shortcuts (+ and -)
        if (keyCode === KEYS.VOL_UP || e.key === "+" || e.key === "=") {
            e.preventDefault();
            if (VideoPlayer.isPlaybackActive()) {
                VideoPlayer.adjustVolume(0.1);
                return;
            }
        }
        if (keyCode === KEYS.VOL_DOWN || e.key === "-" || e.key === "_") {
            e.preventDefault();
            if (VideoPlayer.isPlaybackActive()) {
                VideoPlayer.adjustVolume(-0.1);
                return;
            }
        }

        // 3. Channel Switcher (TV Remote CH_UP/CH_DOWN, PageUp/PageDown, [ and ])
        if (keyCode === KEYS.CH_UP || keyCode === 33 || e.key === "]") {
            if (VideoPlayer.isPlaybackActive()) {
                e.preventDefault();
                VideoPlayer.nextChannel();
                return;
            }
        }
        if (keyCode === KEYS.CH_DOWN || keyCode === 34 || e.key === "[") {
            if (VideoPlayer.isPlaybackActive()) {
                e.preventDefault();
                VideoPlayer.previousChannel();
                return;
            }
        }

        // 4. Directional Arrows
        let dir = null;
        if (keyCode === KEYS.UP) dir = "UP";
        else if (keyCode === KEYS.DOWN) dir = "DOWN";
        else if (keyCode === KEYS.LEFT) dir = "LEFT";
        else if (keyCode === KEYS.RIGHT) dir = "RIGHT";

        // If timeline track is focused, LEFT and RIGHT scrub/seek directly
        if (currentFocus && currentFocus.id === "player-timeline-track" && (dir === "LEFT" || dir === "RIGHT")) {
            e.preventDefault();
            if (VideoPlayer.isPlaybackActive()) {
                VideoPlayer.seek(dir === "RIGHT" ? 10 : -10);
            }
            return;
        }

        if (dir) {
            e.preventDefault();
            const nextEl = findNearestNeighbor(dir);
            if (nextEl) {
                setFocus(nextEl);
            }
            return;
        }

        // 4. Enter / Select
        if (keyCode === KEYS.ENTER) {
            e.preventDefault();
            if (currentFocus) {
                currentFocus.click();
            }
            return;
        }

        // 5. Media Keys forwarding
        if (window.onTVMediaKey) {
            if ([KEYS.PLAY, KEYS.PAUSE, KEYS.PLAY_PAUSE, KEYS.STOP, KEYS.FAST_FORWARD, KEYS.REWIND, KEYS.VOL_UP, KEYS.VOL_DOWN].includes(keyCode)) {
                e.preventDefault();
                window.onTVMediaKey(keyCode);
            }
        }
    }

    /**
     * Push modal into navigation stack (focus trapped inside modal)
     */
    function openModal(modalEl, initialFocusSelector = ".focusable") {
        modalStack.push({ modalEl, prevFocus: currentFocus });
        modalEl.style.display = "flex";
        const initialEl = modalEl.querySelector(initialFocusSelector) || modalEl.querySelector(".focusable");
        if (initialEl) {
            setFocus(initialEl);
        }
    }

    /**
     * Pop modal from stack and restore previous focus
     */
    function closeModal() {
        if (modalStack.length === 0) return;
        const { modalEl, prevFocus } = modalStack.pop();
        modalEl.style.display = "none";

        if (typeof VideoPlayer !== "undefined" && !VideoPlayer.isPlaybackActive()) {
            const pc = document.getElementById("player-container");
            if (pc) pc.style.display = "none";
        } else {
            const chBtn = document.getElementById("player-btn-channels");
            if (chBtn && chBtn.offsetParent !== null) {
                setFocus(chBtn);
                return;
            }
        }

        if (prevFocus && prevFocus.isConnected && prevFocus.offsetParent !== null) {
            setFocus(prevFocus);
            return;
        }
        
        // Return focus to first visible element
        const elements = getFocusableElements();
        if (elements.length > 0) {
            setFocus(elements[0]);
        }
    }

    /**
     * Initialize navigation engine
     */
    function init() {
        registerTizenKeys();
        window.addEventListener("keydown", handleKeyDown);

        // Auto focus first available element
        setTimeout(() => {
            const elements = getFocusableElements();
            if (elements.length > 0) {
                setFocus(elements[0]);
            }
        }, 150);
    }

    return {
        init,
        setFocus,
        getFocused: () => currentFocus,
        openModal,
        closeModal,
        isModalOpen: () => modalStack.length > 0,
        KEYS
    };
})();
