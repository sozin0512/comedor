import { getStorage, ref, uploadString, uploadBytes, getDownloadURL } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-storage.js";
import { APP_CONFIG } from "./config.js";
import { getStorageProvider, readRoute } from "./storage-routing.js";

export function initStorage(app) {
    return getStorage(app);
}

export function isDataUrl(value) {
    return typeof value === "string" && value.startsWith("data:");
}

function appConfig() {
    if (typeof window !== "undefined" && window.APP_CONFIG) return window.APP_CONFIG;
    return APP_CONFIG;
}

function useR2() {
    return getStorageProvider(appConfig()) === "r2";
}

let getIdToken = async () => {
    const user = typeof window !== "undefined" ? window.auth?.currentUser : null;
    if (!user?.getIdToken) throw new Error("Inicia sesión para subir archivos.");
    return user.getIdToken();
};

/** La app inyecta el token de Firebase Auth (auth.currentUser.getIdToken). */
export function setStorageAuth(fn) {
    if (typeof fn === "function") getIdToken = fn;
}

function serviceBase() {
    const url = String(appConfig().storageServiceUrl || "").trim().replace(/\/$/, "");
    if (!url) throw new Error("Falta la dirección del servicio de archivos.");
    return url;
}

function fetchSignal(ms) {
    try {
        if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
            return AbortSignal.timeout(ms);
        }
    } catch (_) {}
    return undefined;
}

async function postService(pathname, body, { auth = true } = {}) {
    const headers = { "Content-Type": "application/json" };
    if (auth) {
        headers.Authorization = `Bearer ${await getIdToken()}`;
    } else {
        try {
            const token = await getIdToken();
            if (token) headers.Authorization = `Bearer ${token}`;
        } catch (_) {}
    }
    const res = await fetch(`${serviceBase()}${pathname}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: fetchSignal(20000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        const err = new Error(data.message || "No se pudo preparar el archivo.");
        err.code = data.error || String(res.status);
        throw err;
    }
    return data;
}

function dataUrlToBlob(dataUrl) {
    const raw = String(dataUrl || '');
    const match = raw.match(/^data:([^;]+);base64,(.+)$/);
    if (!match) throw new Error('Foto inválida');
    const mime = match[1] || 'image/jpeg';
    const bin = atob(match[2]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
}

function putPresigned(uploadUrl, blob, headers, onProgress) {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("PUT", uploadUrl);
        const extra = headers || {};
        Object.keys(extra).forEach((name) => {
            if (String(name).toLowerCase() === "content-length") return;
            if (extra[name]) xhr.setRequestHeader(name, extra[name]);
        });
        xhr.onload = () => {
            if (xhr.status >= 200 && xhr.status < 300) resolve();
            else reject(new Error("No se pudo subir el archivo."));
        };
        xhr.onerror = () => reject(new Error("No se pudo subir el archivo."));
        if (typeof onProgress === "function") {
            xhr.upload.onprogress = (event) => {
                if (!event.lengthComputable) return;
                onProgress({ bytesTransferred: event.loaded, totalBytes: event.total });
            };
        }
        xhr.send(blob);
    });
}

async function uploadBlobR2(blob, storagePath, contentType, onProgress) {
    const type = contentType || blob.type || "image/jpeg";
    const signed = await postService("/v1/presign/upload", {
        path: storagePath,
        contentType: type,
        contentLength: blob.size,
    });
    await putPresigned(signed.uploadUrl, blob, signed.headers, onProgress);
    if (!signed.stored) throw new Error("El servicio no devolvió la referencia del archivo.");
    return signed.stored;
}

export async function uploadDataUrl(storage, dataUrl, storagePath) {
    if (useR2()) {
        const blob = dataUrlToBlob(dataUrl);
        return uploadBlobR2(blob, storagePath, blob.type || "image/jpeg");
    }
    const storageRef = ref(storage, storagePath);
    try {
        const blob = dataUrlToBlob(dataUrl);
        await uploadBytes(storageRef, blob, { contentType: blob.type || 'image/jpeg' });
    } catch (_) {
        await uploadString(storageRef, dataUrl, 'data_url');
    }
    return getDownloadURL(storageRef);
}

export async function uploadFile(storage, file, storagePath, opts = {}) {
    const type = opts.contentType || file?.type || 'image/jpeg';
    if (useR2()) return uploadBlobR2(file, storagePath, type, opts.onProgress);
    const storageRef = ref(storage, storagePath);
    await uploadBytes(storageRef, file, { contentType: type });
    return getDownloadURL(storageRef);
}

/** Si es base64 o File lo sube; si ya es URL o referencia la devuelve tal cual. */
export async function resolvePhotoUrl(storage, value, storagePath) {
    if (!value) return null;
    if (!isDataUrl(value) && !(value instanceof File) && typeof value !== 'string') return value;
    if (value instanceof File) {
        return uploadFile(storage, value, storagePath);
    }
    if (!isDataUrl(value)) return value;
    return uploadDataUrl(storage, value, storagePath);
}

const readCache = new Map();
const readInflight = new Map();

/**
 * Firebase y URLs públicas se devuelven igual.
 * Una referencia r2:// o una ruta artifacts/ pide un GET firmado (o la URL pública, si el servicio dice que lo es).
 */
export async function resolveReadableUrl(value) {
    const route = readRoute(value, appConfig());
    if (route.action === "empty") return "";
    if (route.action === "use") return route.url;
    const refKey = route.ref;
    const hit = readCache.get(refKey);
    if (hit && hit.exp > Date.now()) return hit.url;
    if (readInflight.has(refKey)) return readInflight.get(refKey);
    const pending = (async () => {
        const data = await postService("/v1/presign/read", { ref: refKey }, { auth: false });
        const url = data.url || "";
        if (url && data.kind === "signed") {
            const ttl = Math.max(15, Number(data.expiresIn) || 900);
            readCache.set(refKey, { url, exp: Date.now() + Math.max(5, ttl - 30) * 1000 });
        }
        return url;
    })();
    readInflight.set(refKey, pending);
    try {
        return await pending;
    } finally {
        readInflight.delete(refKey);
    }
}

export async function deleteStoredObject(pathOrRef) {
    await postService("/v1/objects/delete", { path: pathOrRef });
}

/**
 * Avisa al Worker que se creó un viaje, para que suene a los conductores con la app
 * cerrada (antes lo hacía Cloud Functions). No espera ni falla: si no responde,
 * el Worker lo revisa solo cada minuto.
 */
function plainTime(value) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value?.toMillis === "function") return value.toMillis();
    if (value instanceof Date) return value.getTime();
    return Date.now();
}

/** Lo que el Worker necesita para elegir conductores, sin leer Firestore. */
export function tripAlertSnapshot(trip) {
    const t = trip || {};
    return {
        status: t.status || "pending",
        serviceType: t.serviceType || "auto",
        serviceZoneId: t.serviceZoneId || t.cityId || null,
        cityId: t.cityId || null,
        origin: String(t.origin || "").slice(0, 80),
        destination: String(t.destination || "").slice(0, 80),
        originLat: t.originLat ?? null,
        originLng: t.originLng ?? null,
        price: t.price || "",
        priceNum: t.priceNum ?? null,
        createdAt: plainTime(t.createdAt),
        declinedDriverIds: Array.isArray(t.declinedDriverIds) ? t.declinedDriverIds.slice(0, 40) : [],
        offeredToDriverId: t.offeredToDriverId || null,
        candidateDriverIds: Array.isArray(t.candidateDriverIds) ? t.candidateDriverIds.slice(0, 40) : [],
        offerPhase: t.offerPhase || null,
        offerExpiresAtMs: t.offerExpiresAtMs || null,
        rideCategory: t.rideCategory || null,
        storeDelivery: t.storeDelivery === true,
        createdByMerchant: t.createdByMerchant === true,
        merchantId: t.merchantId || null,
        deliveryZoneName: t.deliveryZoneName || null,
        originPlaceName: t.originPlaceName || null,
        deliveryVehicle: t.deliveryVehicle || t.deliveryDetails?.deliveryVehicle || null,
        allowedDriverVehicles: Array.isArray(t.allowedDriverVehicles) ? t.allowedDriverVehicles : null,
        deliveryDetails: t.deliveryDetails?.restaurant ? { restaurant: String(t.deliveryDetails.restaurant).slice(0, 40) } : null,
        scheduledFor: t.scheduledFor || null,
        staffCreatedBy: t.staffCreatedBy || null,
        staffCreatedClientClaimed: t.staffCreatedClientClaimed === true,
        isDemandSimulation: t.isDemandSimulation === true,
        driverId: t.driverId || null,
        createdVia: t.createdVia || null,
        storeOrderId: t.storeOrderId || null,
    };
}

export function notifyTripCreated(tripId, trip) {
    const id = String(tripId || "").trim();
    if (!id) return;
    postService("/v1/trips/notify-new", { tripId: id, trip: tripAlertSnapshot(trip) }).catch((err) => {
        console.warn("[push] viaje", err?.message || err);
    });
}

export function notifyOrderCreated(orderId, order) {
    const id = String(orderId || "").trim();
    if (!id || !order?.ownerId) return;
    const items = Array.isArray(order.items) ? order.items.slice(0, 3).map((item) => ({
        qty: item?.qty || 1,
        name: String(item?.name || "producto").slice(0, 40),
    })) : [];
    postService("/v1/orders/notify-new", {
        orderId: id,
        order: {
            ownerId: order.ownerId,
            status: order.status || "pending",
            storeId: order.storeId || "",
            storeName: order.storeName || "",
            clientName: order.clientName || "",
            items,
            itemsTotal: order.itemsTotal ?? null,
        },
    }).catch((err) => {
        console.warn("[push] pedido", err?.message || err);
    });
}

/** Guarda el teléfono y el estado en D1. Firestore sigue aparte, si responde. */
export function registerPushDirectory(payload) {
    postService("/v1/push/register", payload || {}).catch((err) => {
        console.warn("[push] directorio", err?.message || err);
    });
}

export function syncPushStatus(payload) {
    postService("/v1/push/status", payload || {}).catch((err) => {
        console.warn("[push] estado", err?.message || err);
    });
}

const tripEventTimers = new Map();

/**
 * Avisa al Worker que este usuario cambió un viaje (aceptó, ofertó, llegó, chat,
 * canceló…). El Worker compara con lo que ya avisó y manda el push a la otra
 * parte. Varios cambios seguidos del mismo viaje van en un solo aviso.
 */
export function notifyTripChanged(tripId) {
    const id = String(tripId || "").trim();
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(id)) return;
    clearTimeout(tripEventTimers.get(id));
    tripEventTimers.set(id, setTimeout(() => {
        tripEventTimers.delete(id);
        postService("/v1/trips/notify-event", { tripId: id }).catch(() => {});
    }, 600));
}

/** Lista pública con caché del Worker (p. ej. "drivers-roster"). Devuelve { at, items } . */
export async function fetchPublicDataset(name) {
    return postService("/v1/public/dataset", { name: String(name || "") });
}

/** Ruta de Firestore → id del viaje, o "" si no es un viaje. */
export function tripIdFromPath(path) {
    const m = /(?:^|\/)public\/data\/trips\/([^/]+)$/.exec(String(path || ""));
    return m ? m[1] : "";
}

if (typeof window !== "undefined") {
    window.hrNotifyTripCreated = notifyTripCreated;
    window.hrNotifyTripChanged = notifyTripChanged;
    window.hrNotifyOrderCreated = notifyOrderCreated;
    window.hrSyncPushStatus = syncPushStatus;
    window.hrRegisterPushDirectory = registerPushDirectory;
}

function mediaAttr(el) {
    if (!el || el.nodeType !== 1 || !el.getAttribute) return "";
    const src = el.getAttribute("src");
    if (src && src.startsWith("r2:")) return "src";
    const href = el.getAttribute("href");
    if (href && href.startsWith("r2:")) return "href";
    return "";
}

/**
 * Las plantillas ponen r2:// en el src. Esto lo cambia por una URL firmada
 * cuando el nodo entra al documento. Con el proveedor en firebase no hay
 * referencias r2:// y no hace ninguna petición.
 */
export function installStoredMediaHydrator() {
    if (typeof document === "undefined" || typeof window === "undefined") return;
    window.hrResolveReadableUrl = resolveReadableUrl;
    if (window.__hrMediaHydrator) return;
    window.__hrMediaHydrator = true;

    const hydrate = (el) => {
        const attr = mediaAttr(el);
        if (!attr) return;
        const raw = el.getAttribute(attr);
        if (!raw || el.getAttribute("data-hr-loading") === raw) return;
        el.setAttribute("data-hr-loading", raw);
        resolveReadableUrl(raw).then((url) => {
            if (url && el.getAttribute(attr) === raw) el.setAttribute(attr, url);
        }).catch(() => {}).finally(() => {
            if (el.getAttribute("data-hr-loading") === raw) el.removeAttribute("data-hr-loading");
        });
    };
    const scanAdded = (node) => {
        hydrate(node);
        if (node.querySelectorAll) node.querySelectorAll("img, audio, video, source, a").forEach(hydrate);
    };
    const obs = new MutationObserver((records) => {
        for (const rec of records) {
            if (rec.type === "attributes") hydrate(rec.target);
            else rec.addedNodes.forEach(scanAdded);
        }
    });
    if (document.documentElement) {
        obs.observe(document.documentElement, {
            subtree: true,
            childList: true,
            attributes: true,
            attributeFilter: ["src", "href"],
        });
        scanAdded(document.documentElement);
    }
}
