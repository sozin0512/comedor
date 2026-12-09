/** Mensaje visible cuando una pantalla no puede leer Firestore. */

export function isFirestoreQuotaError(err) {
    const blob = `${err?.code || ''} ${err?.message || ''}`;
    return /resource-exhausted|429|RESOURCE_EXHAUSTED|quota/i.test(blob);
}

export function firestoreLoadMessage(err, what = 'los datos') {
    const blob = `${err?.code || ''} ${err?.message || ''}`;
    if (isFirestoreQuotaError(err)) {
        return `No se pudo cargar ${what}: Firestore está sin cupo porque Google cortó la facturación. Intenta más tarde.`;
    }
    if (/permission|insufficient|permiso/i.test(blob)) {
        return `No se pudo cargar ${what} (permisos). Cierra sesión y vuelve a entrar.`;
    }
    if (/unavailable|deadline|timeout|network|failed to fetch/i.test(blob)) {
        return `No se pudo cargar ${what}. La lectura no respondió. Intenta de nuevo.`;
    }
    return `No se pudo cargar ${what}. Intenta de nuevo.`;
}
