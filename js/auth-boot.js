/**
 * Login ligero: se carga antes que app.js para poder ingresar
 * mientras el resto de la app baja en segundo plano.
 */
import { initializeApp, getApps } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js';
import {
    getAuth,
    initializeAuth,
    indexedDBLocalPersistence,
    onAuthStateChanged,
    signInWithEmailAndPassword,
    createUserWithEmailAndPassword,
    setPersistence,
    browserLocalPersistence,
    GoogleAuthProvider,
    OAuthProvider,
    signInWithPopup,
    signInWithRedirect,
    getRedirectResult,
    signInWithCredential,
    browserPopupRedirectResolver
} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js';
import { APP_CONFIG } from './config.js?v=2026.10.26.180';
import {
    saveUserLogin,
    loadDriverLogin,
    restoreDriverLoginForm,
    fillDriverLoginForm,
    shouldSkipDriverAutoLogin,
    clearSkipDriverAutoLogin,
    shouldKeepSession
} from './driver-session.js?v=2026.10.26.180';
import { applyAuthRoleUi } from './auth-ui.js?v=2026.10.26.180';
import { initInstallHomeUi } from './pwa-install.js?v=2026.10.26.180';
window.APP_CONFIG = APP_CONFIG;

function getPersistentAuth(app) {
    try {
        return initializeAuth(app, {
            persistence: [indexedDBLocalPersistence, browserLocalPersistence]
        });
    } catch (_) {
        return getAuth(app);
    }
}

function isEmailLike(value) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim());
}

function authErrorMessage(err, context = 'login') {
    const code = err?.code || '';
    if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
        return 'Correo/teléfono o contraseña incorrectos.';
    }
    if (code === 'auth/invalid-email') return 'Correo electrónico no válido.';
    if (code === 'auth/email-already-in-use') return 'Este correo ya está registrado.';
    if (code === 'auth/weak-password') return 'La contraseña debe tener al menos 6 caracteres.';
    if (code === 'auth/too-many-requests') return 'Demasiados intentos. Espera un momento e intenta de nuevo.';
    if (code === 'auth/network-request-failed') return 'Sin conexión. Revisa tu internet.';
    return err?.message || 'Error de autenticación.';
}

function toast(msg, type) {
    if (typeof window.showToast === 'function') {
        window.showToast(msg, type);
        return;
    }
    try { alert(msg); } catch (_) {}
}

function getAuthMode() {
    return window.__hrAuthMode === 'register' ? 'register' : 'login';
}

window.updateRole = function (role) {
    applyAuthRoleUi(role);
};

window.restoreLastRoleSelection = function () {
    let saved = 'client';
    try { saved = localStorage.getItem('lastUserRole') || 'client'; } catch (_) {}
    applyAuthRoleUi(saved);
};

window.setAuthMode = function (mode) {
    window.__hrAuthMode = mode === 'register' ? 'register' : 'login';
    const loginBtn = document.getElementById('btn-auth-login');
    const registerBtn = document.getElementById('btn-auth-register');
    const submitBtn = document.getElementById('auth-submit-btn');
    const forgotLink = document.getElementById('auth-forgot-link');
    const identifierField = document.getElementById('email-field');
    if (mode === 'login') {
        if (loginBtn) loginBtn.className = 'flex-1 py-2 text-center text-blue-600 border-b-2 border-blue-600 transition-all';
        if (registerBtn) registerBtn.className = 'flex-1 py-2 text-center text-gray-400 border-b-2 border-transparent transition-all';
        if (submitBtn && !submitBtn.disabled) submitBtn.innerText = 'INICIAR SESIÓN';
        forgotLink?.classList.remove('hidden');
        if (identifierField) identifierField.placeholder = 'Correo o teléfono (+504…)';
    } else {
        if (loginBtn) loginBtn.className = 'flex-1 py-2 text-center text-gray-400 border-b-2 border-transparent transition-all';
        if (registerBtn) registerBtn.className = 'flex-1 py-2 text-center text-blue-600 border-b-2 border-blue-600 transition-all';
        if (submitBtn && !submitBtn.disabled) submitBtn.innerText = 'CREAR NUEVA CUENTA';
        forgotLink?.classList.add('hidden');
        if (identifierField) identifierField.placeholder = 'Correo electrónico';
    }
};

function resetSubmit() {
    const submitBtn = document.getElementById('auth-submit-btn');
    if (!submitBtn) return;
    submitBtn.disabled = false;
    submitBtn.innerText = getAuthMode() === 'register' ? 'CREAR NUEVA CUENTA' : 'INICIAR SESIÓN';
}

function withTimeout(promise, ms, label) {
    return Promise.race([
        promise,
        new Promise((_, reject) => setTimeout(() => reject(new Error(label || 'timeout')), ms))
    ]);
}

function isGuestTripLink() {
    try {
        const q = String(location.search || '') + String(location.hash || '');
        return /[?&]trip=/.test(q) || /staffTrip=/.test(q);
    } catch (_) {
        return false;
    }
}

function hideLoginScreen() {
    const login = document.getElementById('login-screen');
    if (login) login.style.display = 'none';
    try { document.documentElement.setAttribute('data-hr-restore-session', '1'); } catch (_) {}
}

function revealLoginScreen() {
    window.__hrAuthReady = true;
    window._authModalExplicitlyOpen = true;
    try { document.documentElement.removeAttribute('data-hr-restore-session'); } catch (_) {}
    document.getElementById('hr-entering-shell')?.remove();
    const login = document.getElementById('login-screen');
    if (login) login.style.display = 'flex';
    const boot = document.getElementById('hr-boot-loading');
    if (boot) {
        window.__hrBootDismissed = true;
        window.__hrAppReady = true;
        boot.classList.add('hr-boot-hide');
        setTimeout(() => { try { boot.remove(); } catch (_) {} }, 400);
    }
}

function enterGuestBrowseMode() {
    window.__hrAuthReady = true;
    window._isGuestBrowseMode = true;
    try { document.documentElement.removeAttribute('data-hr-restore-session'); } catch (_) {}
    document.getElementById('hr-entering-shell')?.remove();
    if (!window._authModalExplicitlyOpen) {
        const login = document.getElementById('login-screen');
        if (login) login.style.display = 'none';
    }
    const appInterface = document.getElementById('app-interface');
    if (appInterface) appInterface.style.display = 'flex';
    const boot = document.getElementById('hr-boot-loading');
    if (boot) {
        window.__hrBootDismissed = true;
        window.__hrAppReady = true;
        boot.classList.add('hr-boot-hide');
        setTimeout(() => { try { boot.remove(); } catch (_) {} }, 400);
    }
    try { window.ensureMapsLoaded?.(); } catch (_) {}
    loadAppRuntime();
}

function closeAuthModalToGuest() {
    window._authModalExplicitlyOpen = false;
    window._pendingAuthForServiceCallback = null;
    window._pendingWantToBeDriver = false;
    const banner = document.getElementById('login-service-reason-banner');
    if (banner) banner.classList.add('hidden');
    const login = document.getElementById('login-screen');
    if (login) login.style.display = 'none';
    if (!window.currentUser) {
        enterGuestBrowseMode();
    } else {
        const appInterface = document.getElementById('app-interface');
        if (appInterface) appInterface.style.display = 'flex';
    }
}

function openGuestAuthModal(options = {}) {
    const role = options.role === 'driver' ? 'driver' : 'client';
    const mode = options.mode === 'register' ? 'register' : 'login';
    window._authModalExplicitlyOpen = true;
    const banner = document.getElementById('login-service-reason-banner');
    const titleEl = document.getElementById('login-service-reason-title');
    const subEl = document.getElementById('login-service-reason-sub');
    const iconEl = document.getElementById('login-service-reason-icon');
    if (banner) {
        if (options.reasonTitle) {
            if (iconEl) iconEl.textContent = options.icon || '✨';
            if (titleEl) titleEl.textContent = options.reasonTitle;
            if (subEl) subEl.textContent = options.reasonSub || 'Tus datos del viaje o carrito se mantienen guardados.';
            banner.classList.remove('hidden');
        } else {
            banner.classList.add('hidden');
        }
    }
    try { window.updateRole?.(role); } catch (_) {}
    try { window.setAuthMode?.(mode); } catch (_) {}
    revealLoginScreen();
}

function showEnteringShell(text) {
    hideLoginScreen();
    let el = document.getElementById('hr-entering-shell');
    if (!el) {
        el = document.createElement('div');
        el.id = 'hr-entering-shell';
        el.style.cssText = 'position:fixed;inset:0;z-index:40000;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#e8e6e0;padding:1.5rem;text-align:center';
        el.innerHTML = '<div style="width:2rem;height:2rem;border:3px solid rgba(30,41,59,.15);border-top-color:#2563eb;border-radius:50%;animation:hr-spin .8s linear infinite"></div>'
            + '<p style="margin-top:1rem;font-weight:800;color:#0f172a" id="hr-entering-text"></p>'
            + '<p style="margin-top:.4rem;font-size:.75rem;color:#64748b;font-weight:600">El mapa y el resto siguen cargando atrás</p>'
            + '<button type="button" id="hr-entering-reload" style="display:none;margin-top:1.1rem;padding:.55rem 1.1rem;border:0;border-radius:.75rem;background:#2563eb;color:#fff;font-weight:800;cursor:pointer">Recargar</button>';
        document.body.appendChild(el);
        setTimeout(function () {
            var btn = document.getElementById('hr-entering-reload');
            var t = document.getElementById('hr-entering-text');
            if (!document.getElementById('hr-entering-shell')) return;
            if (t) t.textContent = 'Está tardando más de lo normal.';
            if (btn) {
                btn.style.display = 'inline-block';
                btn.onclick = function () { location.reload(); };
            }
        }, 20000);
    }
    el.hidden = false;
    el.style.display = 'flex';
    const t = document.getElementById('hr-entering-text');
    if (t) t.textContent = text || 'Sesión iniciada. Abriendo tu cuenta…';
}

function selectedAuthRole() {
    return document.getElementById('role-driver')?.classList.contains('bg-white')
        || localStorage.getItem('lastUserRole') === 'driver'
        ? 'driver'
        : 'client';
}

async function runAuth() {
    if (typeof window.__hrFullExecuteAuth === 'function' && window.__hrFullExecuteAuth !== runAuth) {
        return window.__hrFullExecuteAuth();
    }
    const identifier = document.getElementById('email-field')?.value?.trim() || '';
    const pass = document.getElementById('pass-field')?.value?.trim() || '';
    if (!identifier || !pass) {
        toast('Ingresa tus credenciales completas.');
        return;
    }
    const mode = getAuthMode();
    if (mode === 'login' && !isEmailLike(identifier) && typeof window.__hrFullExecuteAuth !== 'function') {
        const submitBtn = document.getElementById('auth-submit-btn');
        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.innerText = 'CARGANDO…';
        }
        toast('Un segundo, estamos abriendo tu cuenta…');
        const started = Date.now();
        const wait = setInterval(() => {
            if (typeof window.__hrFullExecuteAuth === 'function') {
                clearInterval(wait);
                window.__hrFullExecuteAuth();
            } else if (Date.now() - started > 20000) {
                clearInterval(wait);
                resetSubmit();
                toast('Usa tu correo para entrar, o espera un momento y vuelve a tocar Ingresar.');
            }
        }, 200);
        return;
    }
    const submitBtn = document.getElementById('auth-submit-btn');
    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerText = mode === 'login' ? 'ENTRANDO…' : 'CREANDO CUENTA…';
    }
    try {
        const app = getApps()[0] || initializeApp(APP_CONFIG.firebase);
        const auth = getPersistentAuth(app);
        try { await withTimeout(setPersistence(auth, browserLocalPersistence), 4000, 'persist'); } catch (_) {}
        window._authEntering = true;
        if (mode === 'login') {
            await withTimeout(
                signInWithEmailAndPassword(auth, identifier.toLowerCase(), pass),
                15000,
                'auth/network-request-failed'
            );
            saveUserLogin(identifier, pass, selectedAuthRole()).catch(() => {});
            showEnteringShell('Sesión iniciada. Abriendo tu cuenta…');
            try { window.ensureMapsLoaded?.(); } catch (_) {}
            loadAppRuntime();
            return;
        }
        if (!isEmailLike(identifier)) {
            resetSubmit();
            toast('Para crear cuenta necesitas un correo electrónico válido.');
            return;
        }
        const selectedRole = document.getElementById('role-driver')?.classList.contains('bg-white')
            ? 'driver'
            : 'client';
        try { localStorage.setItem('lastUserRole', selectedRole); } catch (_) {}
        await withTimeout(
            createUserWithEmailAndPassword(auth, identifier.toLowerCase(), pass),
            15000,
            'auth/network-request-failed'
        );
        saveUserLogin(identifier, pass, selectedRole).catch(() => {});
        showEnteringShell('Cuenta creada. Abriendo tu perfil…');
        try { window.ensureMapsLoaded?.(); } catch (_) {}
        loadAppRuntime();
    } catch (err) {
        window._authEntering = false;
        resetSubmit();
        revealLoginScreen();
        toast(authErrorMessage(err, mode));
    }
}

function loadAppRuntime() {
    if (window.__hrAppJsPromise) return window.__hrAppJsPromise;
    const v = window.__HR_BUILD_VERSION__ || APP_CONFIG.appVersion || '';
    window.__hrAppJsPromise = import(`./app.js?v=${v}`).catch((err) => {
        console.error('[auth-boot] app.js', err);
        window.__hrAppJsPromise = null;
        toast('No se pudo abrir HonduRaite. Recarga con Ctrl+Shift+R o ventana de incógnito.');
        throw err;
    });
    return window.__hrAppJsPromise;
}
window.loadAppRuntime = loadAppRuntime;
window.revealLoginScreen = revealLoginScreen;
window.enterGuestBrowseMode = enterGuestBrowseMode;
window.closeAuthModalToGuest = closeAuthModalToGuest;
window.openGuestAuthModal = openGuestAuthModal;

let bootAuthSettled = false;
let silentReloginTried = false;

async function attemptSilentRelogin() {
    if (silentReloginTried || window._authEntering || window.currentUser) return;
    silentReloginTried = true;

    if (shouldSkipDriverAutoLogin()) {
        clearSkipDriverAutoLogin();
        restoreDriverLoginForm().catch(() => {});
        enterGuestBrowseMode();
        return;
    }

    if (isGuestTripLink()) {
        loadAppRuntime();
        return;
    }

    const creds = await loadDriverLogin().catch(() => null);
    if (!creds?.identifier || !creds?.password) {
        enterGuestBrowseMode();
        return;
    }

    fillDriverLoginForm(creds);
    showEnteringShell('Restaurando tu sesión…');
    window._authEntering = true;
    try {
        loadAppRuntime();
        window.executeAuth?.();
    } catch (_) {
        window._authEntering = false;
        enterGuestBrowseMode();
    }
}

if (shouldKeepSession() && !shouldSkipDriverAutoLogin()) {
    showEnteringShell('Restaurando tu sesión…');
}

try {
    const bootApp = getApps()[0] || initializeApp(APP_CONFIG.firebase);
    const bootAuth = getPersistentAuth(bootApp);
    try { setPersistence(bootAuth, browserLocalPersistence).catch(() => {}); } catch (_) {}
    onAuthStateChanged(bootAuth, (user) => {
        if (user) {
            bootAuthSettled = true;
            window.__hrAuthReady = true;
            loadAppRuntime();
            return;
        }
        if (bootAuthSettled) return;
        bootAuthSettled = true;
        attemptSilentRelogin().catch(() => enterGuestBrowseMode());
    });
} catch (e) {
    console.warn('[auth-boot] auth listener', e);
    attemptSilentRelogin().catch(() => enterGuestBrowseMode());
}

try {
    const q = String(location.search || '') + String(location.hash || '');
    if (/[?&]trip=/.test(q) || /staffTrip=/.test(q)) loadAppRuntime();
} catch (_) {}

window.__hrRunAuth = runAuth;
window.showForgotPassword = function () {
    if (typeof window.__hrShowForgotPassword === 'function') {
        return window.__hrShowForgotPassword();
    }
    toast('Un segundo, estamos abriendo la recuperación…');
    loadAppRuntime();
    const started = Date.now();
    const wait = setInterval(() => {
        if (typeof window.__hrShowForgotPassword === 'function') {
            clearInterval(wait);
            window.__hrShowForgotPassword();
        } else if (Date.now() - started > 20000) {
            clearInterval(wait);
            toast('Espera un momento y vuelve a tocar «¿Olvidaste tu contraseña?».');
        }
    }, 200);
};

window.executeAuth = runAuth;

// ───────── v.85 · Entrar con Google / Apple ─────────
// Web y PWA: ventana de Google (o redirección si el navegador la bloquea).
// App de Play Store: Google NO deja iniciar sesión dentro de un WebView; solo funciona cuando la APK
// trae el plugin nativo @capacitor-firebase/authentication. Sin él, el botón no se muestra en la APK.
const nativeAuthPlugin = () => {
    try { return window.Capacitor?.isNativePlatform?.() ? (window.Capacitor?.Plugins?.FirebaseAuthentication || null) : null; } catch (_) { return null; }
};
const isNativeShell = () => { try { return window.Capacitor?.isNativePlatform?.() === true; } catch (_) { return false; } };
function socialProvider(kind) {
    if (kind === 'apple') {
        const p = new OAuthProvider('apple.com');
        p.addScope('email');
        p.addScope('name');
        p.setCustomParameters({ locale: 'es' });
        return p;
    }
    const p = new GoogleAuthProvider();
    p.setCustomParameters({ prompt: 'select_account' });
    return p;
}
function socialAuthErrorMessage(err) {
    const code = err?.code || '';
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request' || code === 'auth/user-cancelled') return '';
    if (code === 'auth/account-exists-with-different-credential') {
        return 'Ese correo ya tiene cuenta con contraseña. Entrá con tu correo y contraseña.';
    }
    if (code === 'auth/unauthorized-domain') return 'Este sitio todavía no está autorizado para entrar con Google.';
    if (code === 'auth/operation-not-allowed') return 'Este método de inicio de sesión todavía no está activado.';
    return authErrorMessage(err, 'login');
}
function afterSocialLogin() {
    showEnteringShell('Sesión iniciada. Abriendo tu cuenta…');
    try { window.ensureMapsLoaded?.(); } catch (_) {}
    loadAppRuntime();
}
async function socialLogin(kind) {
    const role = document.getElementById('role-driver')?.classList.contains('bg-white') ? 'driver' : 'client';
    try { localStorage.setItem('lastUserRole', role); } catch (_) {}
    const app = getApps()[0] || initializeApp(APP_CONFIG.firebase);
    const auth = getPersistentAuth(app);
    window._authEntering = true;
    // Web: abrir la ventana de Google YA (sin await antes); si no, el navegador la bloquea por no venir del toque.
    const popupPromise = (!isNativeShell()) ? signInWithPopup(auth, socialProvider(kind), browserPopupRedirectResolver) : null;
    try {
        const plugin = nativeAuthPlugin();
        if (plugin) {
            const res = kind === 'apple'
                ? await plugin.signInWithApple({ skipNativeAuth: true })
                : await plugin.signInWithGoogle({ skipNativeAuth: true });
            const c = res?.credential || {};
            const cred = kind === 'apple'
                ? new OAuthProvider('apple.com').credential({ idToken: c.idToken, rawNonce: c.nonce })
                : GoogleAuthProvider.credential(c.idToken, c.accessToken);
            await signInWithCredential(auth, cred);
            afterSocialLogin();
            return;
        }
        if (isNativeShell()) {
            window._authEntering = false;
            toast('Para entrar con Google actualizá la app desde Play Store.');
            return;
        }
        try {
            await popupPromise;
        } catch (err) {
            if (err?.code === 'auth/popup-blocked' || err?.code === 'auth/operation-not-supported-in-this-environment') {
                try { sessionStorage.setItem('hr_social_redirect', kind); } catch (_) {}
                await signInWithRedirect(auth, socialProvider(kind), browserPopupRedirectResolver);
                return;
            }
            throw err;
        }
        afterSocialLogin();
    } catch (err) {
        window._authEntering = false;
        revealLoginScreen();
        const msg = socialAuthErrorMessage(err);
        if (msg) toast(msg);
    }
}
window.hrSocialLogin = socialLogin;
function syncSocialButtons() {
    const wrap = document.getElementById('auth-social');
    if (!wrap) return;
    const native = isNativeShell();
    const plugin = !!nativeAuthPlugin();
    const googleOk = !native || plugin;
    const appleOk = APP_CONFIG.appleSignInEnabled === true && (!native || plugin);
    wrap.querySelector('[data-social="google"]')?.toggleAttribute('hidden', !googleOk);
    wrap.querySelector('[data-social="apple"]')?.toggleAttribute('hidden', !appleOk);
    wrap.hidden = !(googleOk || appleOk);
}
// Volver de una redirección de Google/Apple (cuando el navegador bloqueó la ventana)
(async () => {
    try { syncSocialButtons(); } catch (_) {}
    setTimeout(() => { try { syncSocialButtons(); } catch (_) {} }, 1500);
    let pending = null;
    try { pending = sessionStorage.getItem('hr_social_redirect'); } catch (_) {}
    if (!pending) return;
    try { sessionStorage.removeItem('hr_social_redirect'); } catch (_) {}
    try {
        const app = getApps()[0] || initializeApp(APP_CONFIG.firebase);
        const res = await getRedirectResult(getPersistentAuth(app), browserPopupRedirectResolver);
        if (res?.user) afterSocialLogin();
    } catch (err) {
        const msg = socialAuthErrorMessage(err);
        if (msg) toast(msg);
    }
})();
window.__hrAuthBootReady = true;

if (window.__hrPendingAuth) {
    window.__hrPendingAuth = false;
    runAuth();
}

const hint = document.getElementById('auth-load-hint');
if (hint) hint.classList.add('hidden');

try { window.restoreLastRoleSelection(); } catch (_) {}
try { initInstallHomeUi(); } catch (_) {}
