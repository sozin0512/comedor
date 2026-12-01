/**
 * Orígenes del navegador y de la app. La APK nueva carga https://honduraite.com.
 * Las APK ya instaladas siguen en https://comedor-86278.web.app hasta que se
 * actualicen, así que ese origen se queda. capacitor://localhost y
 * https://localhost están en cors.json.
 */
export const DEFAULT_ORIGINS = Object.freeze([
    'https://honduraite.com',
    'https://www.honduraite.com',
    'https://comedor-86278.web.app',
    'https://comedor-86278.firebaseapp.com',
    'http://localhost',
    'http://localhost:5500',
    'http://localhost:5000',
    'http://127.0.0.1:5500',
    'http://127.0.0.1:5000',
    'capacitor://localhost',
    'https://localhost',
]);
