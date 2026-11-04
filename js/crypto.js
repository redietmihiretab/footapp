/**
 * PLAYFy TV - Cryptographic Decryption Engine
 * Replicates the native AES-128-CBC key derivation and payload decryption.
 */

const PlayfyCrypto = (function () {
    const DEFAULT_SIG = "Mc1pOdG+rjLRsO8tlGCxcBFqGIU=";
    const DEFAULT_LORA = "zH7hY9@lO=8uXk#f%mI/VvJd2G10Z5eU+L6Pi&aEbwA4scBCStQ3KyWqRjDgnoMRP";

    // Verified live derived keys (from dynamic FNV-1a v2 derivation)
    const DYNAMIC_KEY = "BR4weRP=5A/Y&8%5";
    const DYNAMIC_IV  = "Va+XYCKnkinUMDvk";

    // Verified hardcoded fallback keys (used by app.json config)
    const FALLBACK_KEY = "ouAzyvGQqd5yAi5G";
    const FALLBACK_IV  = "QC4a1NX)XXEHQ1bf";

    /**
     * Dynamic Key/IV Generator replicating _Z19generateAESKeyIV_v2
     */
    function deriveKeyAndIV(sigStr, loraStr) {
        sigStr = sigStr || DEFAULT_SIG;
        loraStr = loraStr || DEFAULT_LORA;

        let cleaned = "";
        for (let i = 0; i < sigStr.length; i++) {
            const ch = sigStr[i];
            if (ch !== "\n" && ch !== "\r" && ch !== " " && ch !== "=") {
                cleaned += ch;
            }
        }
        if (!cleaned) cleaned = "DEFAULT1234567890";

        const sigBytes = [];
        for (let i = 0; i < cleaned.length; i++) {
            sigBytes.push(cleaned.charCodeAt(i) & 0xff);
        }
        const loraBytes = [];
        for (let i = 0; i < loraStr.length; i++) {
            loraBytes.push(loraStr.charCodeAt(i) & 0xff);
        }

        const sigLen = sigBytes.length;
        const loraLen = loraBytes.length;

        // 1. Key Derivation (Chained FNV-1a)
        let h1 = 0x811c9dc5 >>> 0;
        for (let i = 0; i < sigLen; i++) {
            h1 = Math.imul(h1 ^ sigBytes[i], 0x1000193) >>> 0;
        }

        let keyChars = [];
        let ebx = 0;
        let r15Key = h1;
        for (let r13 = 0; r13 < 16; r13++) {
            const edx = r13 % sigLen;
            const eax = Math.imul(r15Key, 31) >>> 0;
            let sigChar = sigBytes[edx];
            if (sigChar >= 128) sigChar -= 256;
            r15Key = ((sigChar + ebx) ^ eax) >>> 0;
            const charIdx = r15Key % loraLen;
            keyChars.push(String.fromCharCode(loraBytes[charIdx]));
            ebx = (ebx + 13) >>> 0;
        }
        const key = keyChars.join("");

        // 2. IV Derivation (Chained FNV-1a)
        let h2 = 0x811c832a >>> 0;
        for (let i = 0; i < sigLen; i++) {
            h2 = Math.imul(h2 ^ sigBytes[i], 0x1000193) >>> 0;
        }

        let ivChars = [];
        let r13 = 0;
        let r12 = 0;
        let r15IV = h2;
        while (r13 < 0x30) {
            const edx = r13 % sigLen;
            const ecx = Math.imul(r15IV, 29) >>> 0;
            let sigChar = sigBytes[edx];
            if (sigChar >= 128) sigChar -= 256;
            r15IV = ((sigChar + r12) ^ ecx) >>> 0;
            const charIdx = r15IV % loraLen;
            ivChars.push(String.fromCharCode(loraBytes[charIdx]));
            r13 += 3;
            r12 = (r12 + 7) >>> 0;
        }
        const iv = ivChars.join("");

        return { key, iv };
    }

    /**
     * Decrypt AES-128-CBC using CryptoJS with robust unpadding
     */
    function decryptWithKey(base64Ciphertext, keyStr, ivStr) {
        try {
            const keyUtf8 = CryptoJS.enc.Utf8.parse(keyStr);
            const ivUtf8 = CryptoJS.enc.Utf8.parse(ivStr);

            const decrypted = CryptoJS.AES.decrypt(base64Ciphertext, keyUtf8, {
                iv: ivUtf8,
                mode: CryptoJS.mode.CBC,
                padding: CryptoJS.pad.NoPadding
            });

            // Strip trailing zero padding / control characters / spaces
            const decryptedStr = decrypted.toString(CryptoJS.enc.Utf8).replace(/[\x00-\x1f\s]+$/, '');
            if (!decryptedStr || (!decryptedStr.startsWith('{') && !decryptedStr.startsWith('['))) {
                return null;
            }
            return JSON.parse(decryptedStr);
        } catch (e) {
            return null;
        }
    }

    /**
     * Universal decryptor: tries dynamic live keys first, then fallback keys.
     */
    function decryptPayload(base64Ciphertext) {
        if (!base64Ciphertext) return null;

        // Try primary dynamic key
        let result = decryptWithKey(base64Ciphertext, DYNAMIC_KEY, DYNAMIC_IV);
        if (result) return result;

        // Try static fallback key (e.g. for app.json)
        result = decryptWithKey(base64Ciphertext, FALLBACK_KEY, FALLBACK_IV);
        if (result) return result;

        console.error("PlayfyCrypto: Failed to decrypt payload with both primary and fallback keys.");
        return null;
    }

    return {
        deriveKeyAndIV,
        decryptPayload,
        DYNAMIC_KEY,
        DYNAMIC_IV,
        FALLBACK_KEY,
        FALLBACK_IV
    };
})();

if (typeof module !== "undefined" && module.exports) {
    module.exports = PlayfyCrypto;
}
