/**
 * Configuración central de HonduRaite.
 * Edita aquí API keys, Map ID y correos de admin.
 */
export const APP_CONFIG = {
    /** Sube este número cada vez que publicas cambios (y el mismo valor en version.json). */
    appVersion: '2026.10.26.156',
    /** Push nativo Android (auto: google-services.json + paquete APK) */
    androidFcmEnabled: true,
    firebase: {
        apiKey: "AIzaSyCJfh_J-5gx25yl0OWV5a7-8tLfbI0cjRQ",
        authDomain: "comedor-86278.firebaseapp.com",
        projectId: "comedor-86278",
        storageBucket: "comedor-86278.firebasestorage.app",
        messagingSenderId: "1081425728323",
        appId: "1:1081425728323:web:f7fabcacc19a8f0daf15f6"
    },
    /** Clave Web Push (VAPID) — Firebase Console → Configuración → Cloud Messaging → Certificados web */
    messaging: {
        vapidKey: "BHHLzBz4GMpiAdNjSMZdbn9bW95nm5A25FtHDatN935Yt-S9591TdzG7BF3tI2EkZNJIbJ_6lKPr2bSNB5Jn5m4"
    },
    appId: "comayagua-vip-pro-v4",
    /**
     * Archivos NUEVOS (verificación, documentos del vehículo, depósitos, logos,
     * productos y el resto de rutas de storage.rules) van a Cloudflare R2.
     * Una URL ya guardada de Firebase se sigue leyendo desde Firebase.
     */
    storageProvider: 'r2',
    /** Worker de URLs firmadas. Sin barra final. */
    storageServiceUrl: 'https://honduraite-storage.honduraite.workers.dev',
    /**
     * Dónde vive el viaje en curso.
     * 'auto': se crea en D1; si el Worker no responde, sigue Firestore.
     * 'cloudflare': solo D1. 'firestore': solo Firestore.
     * Encender 'cloudflare' después de desplegar el Worker y aplicar 002_trips.sql.
     */
    tripBackend: 'auto',
    /** Base pública de logos y productos (bucket honduraite-public), sin barra final. */
    r2PublicUrl: 'https://pub-30e1c6e2fd8545b79eab841f0a255ff1.r2.dev',
    googleMaps: {
        // Misma clave para Maps JS API (debe tener Places, Routes y Maps habilitados)
        apiKey: "AIzaSyBCpZ209ORRrbbEDTx0wNUMei0kHXyCZYQ",
        // Map ID REAL (proporcionado por usuario)
        mapId: "4655e840c3f48bfce8dd4ead",
        defaultCenter: { lat: 14.4513, lng: -87.6374 },
        countryRestriction: ["hn"],
        // Máximo permitido por Places API (metros)
        locationBiasRadius: 50000
    },
    /**
     * 'osm' (predeterminado): no se carga Google Maps. Mapa MapLibre + OpenFreeMap,
     * búsqueda Photon y rutas OSRM.
     * 'google': el script de Maps se carga como antes (hace falta facturación).
     */
    mapProvider: 'osm',
    /**
     * Servidor OSRM. Vacío = demo público router.project-osrm.org
     * (el mismo respaldo de la rama de tarifas). La línea pide overview=full.
     */
    osrmUrl: '',
    serviceZones: {
        enabled: true,
        defaultZoneId: "comayagua",
        allowManualZoneSelection: true,
        alwaysShowZonePicker: true,
        forceManualIfOutsideCountryKm: 200,
        /**
         * Desborde a ciudades cercanas del MISMO departamento.
         * Al pedir: solo la ciudad. A los 15s: ciudades cercanas (Tegucigalpa ↔ Talanga).
         * Nunca cruza departamento (Francisco Morazán ↮ Comayagua).
         * nearbyCitySpillKm = distancia máx. entre centros de ciudad.
         */
        enableNearbyCitySpill: true,
        nearbyCitySpillKm: 80,
        /** Radio inicial para ofertas: solo conductores en línea MUY cerca del pasajero. */
        tripOfferNearRadiusKm: 8,
        /** Cobertura fija por ciudad (km desde el centro). No configurable por el usuario. */
        defaultCityCoverageKm: 14,
        cityCoverageKm: {
            comayagua: 25,
            siguatepeque: 14,
            tegucigalpa: 22,
            comayaguela: 22,
            "san-pedro-sula": 22,
            choloma: 16,
            "la-ceiba": 18,
            "la-lima": 14,
            danli: 14,
            choluteca: 16,
            "santa-rosa-copan": 12,
            roatan: 12,
            utila: 10,
            talanga: 12,
            "valle-angeles": 10
        }
    },
    /** Único admin de la app (permisos supremos). No se puede asignar desde la app; solo este correo. */
    adminEmails: ["josuesoza0513@gmail.com"],
    /**
     * SOLO RESPALDO. El % de comisión que se cobra y se muestra sale de Firestore
     * (platformConfig/main.commissionPercentage, y commissionByService por servicio), que se cambia en
     * Admin → Comisión de plataforma / Panel Viajes → Ajustes › Comisiones. Este número solo se usa si
     * ese documento no carga. Mantenlo igual al valor real para que nunca se vean dos números distintos.
     */
    commissionPercent: 10,
    referrals: {
        /** Quien ingresa con código — al meter el código (registro) */
        newUserAmount: 20,
        /** Quien compartió el código — cuando el referido completa su primer viaje */
        referrerAmount: 50
    },
    support: {
        /** Soporte humano (Honduras +504). Único número de soporte de la app. */
        whatsapp: '50495733866',
        /**
         * Chatbot para PEDIR viajes por WhatsApp (+1 469-387-6894). No es soporte:
         * los botones «Pedir viaje por WhatsApp» del login/home usan este.
         */
        bookingBotWhatsapp: '14693876894',
        label: 'Soporte HonduRaite',
        hours: '24/7',
    },
    stores: {
        /**
         * Zona +18 de Tiendas. Solo la ven mayores de edad confirmados (fecha de nacimiento) y staff.
         * Pon false para ocultarla a todos (p. ej. si Google Play pide otra clasificación de contenido).
         */
        adultZoneEnabled: true,
    },
    /**
     * Tutoriales en YouTube (se abren desde Perfil y el menú).
     * Pega el link completo, p. ej. https://youtu.be/XXXX o https://www.youtube.com/watch?v=XXXX
     */
    tutorials: {
        passengerYoutube: '',
        driverYoutube: '',
    },
};