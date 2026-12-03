/**
 * Prueba sin enviar ni escribir: elige conductores para un viaje real y valida
 * cada aviso con FCM validate_only.
 *   GOOGLE_TOKEN=$(gcloud auth application-default print-access-token) \
 *     node worker/scripts/dry-run-trip-alert.mjs <tripId>
 */
import { createFirestoreRest } from '../src/firestore-rest.js';
import { createTripAlerts } from '../src/trip-alerts.js';
import { sendJobs } from '../src/fcm.js';

const projectId = 'comedor-86278';
const appId = 'comayagua-vip-pro-v4';
const token = process.env.GOOGLE_TOKEN;
const getToken = async () => token;
const fetchImpl = (url, init = {}) => fetch(url, { ...init, headers: { ...(init.headers || {}), 'x-goog-user-project': projectId } });
const fs = createFirestoreRest({ projectId, getToken, fetchImpl });
let batches = 0;
const alerts = createTripAlerts({
    fs, appId, dryRun: true, log: console.log, sleep: async () => {},
    sendBatch: (jobs) => { batches += 1; return sendJobs({ projectId, getToken, fetchImpl, validateOnly: true }, jobs); },
});
const tripId = process.argv[2];
const snap = await fs.getDoc(`artifacts/${appId}/public/data/trips/${tripId}`);
// Fingir que el viaje es nuevo y nadie lo avisó, para ver a quién le llegaría hoy.
snap.data = { ...snap.data, status: 'pending', driverId: null, eligibleDriverAlertSent: false, workerAlertClaimAtMs: 0, createdAt: Date.now() - 30000, offerPhase: 'city' };
const t0 = Date.now();
console.log(await alerts.processTrip(tripId, { snap }), 'batches', batches, 'ms', Date.now() - t0);
