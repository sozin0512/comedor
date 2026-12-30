# Worker de archivos nuevos (Cloudflare Workers, plan gratis)

Los archivos **nuevos** de HonduRaite se suben a Cloudflare R2 con una URL firmada. Los que **ya están** en Firebase Storage no se copian y se siguen abriendo con su URL de Firebase.

Este directorio es el único servicio. El `server/` de Node (pensado para Railway) se quitó: el trial de Railway venció y Josue aprobó Workers.

La app sigue en Firebase hasta cambiar una línea. En `js/config.js`:

```js
storageProvider: 'firebase', // pasar a 'r2' cuando el Worker responda
storageServiceUrl: 'https://honduraite-storage.<subdomain>.workers.dev',
```

`<subdomain>` es el subdominio de la cuenta. `npx wrangler deploy` lo imprime en la URL `*.workers.dev`. Mientras `storageProvider` sea `'firebase'`, esa URL no se usa.

## Qué hace

1. `POST /v1/presign/upload`, `POST /v1/presign/read`, `POST /v1/objects/delete`, `GET /health`. El JSON es el mismo de antes.
2. Verifica el ID token con `jose` contra el JWKS de Google (`https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com`). Exige `iss` `https://securetoken.google.com/comedor-86278`, `aud` `comedor-86278`, `exp`, `iat` y `sub`.
3. Lee `artifacts/{appId}/roles/{uid}` por la REST de Firestore. El access token sale de la cuenta de servicio: JWT RS256 con WebCrypto (`jose`) y se cambia en `https://oauth2.googleapis.com/token`. El JWKS y ese token se guardan en el isolate para no repetir el trabajo en cada request (límite de CPU del plan gratis).
4. Firma PUT y GET de R2 con SigV4 (API S3) en WebCrypto. La firma del PUT incluye `Content-Type` y `Content-Length`. `aws4fetch` no sirve en el Worker para eso: omite esas cabeceras salvo `allHeaders`, y al armar el `Request` Workers rechaza `Content-Length`. El test compara la firma con `aws4fetch` (`allHeaders: true`) y tiene que coincidir. Buckets: `R2_BUCKET=honduraite-fotos` (privado) y `R2_PUBLIC_BUCKET=honduraite-public`. `R2_PUBLIC_URL` es `https://pub-30e1c6e2fd8545b79eab841f0a255ff1.r2.dev`.

Permisos, tamaños y quién es staff: igual que antes. El resumen está en los comentarios de `src/permissions.js` y `src/staff.js`.

## Variables

En `wrangler.toml` `[vars]` (no son secretos):

| Nombre | Valor |
| --- | --- |
| `APP_ID` | `comayagua-vip-pro-v4` |
| `FIREBASE_PROJECT_ID` | `comedor-86278` |
| `R2_BUCKET` | `honduraite-fotos` |
| `R2_PUBLIC_BUCKET` | `honduraite-public` |
| `R2_PUBLIC_URL` | `https://pub-30e1c6e2fd8545b79eab841f0a255ff1.r2.dev` |

Secretos (`wrangler secret put`). No van en git ni en el toml:

| Secreto | Qué es |
| --- | --- |
| `R2_ACCOUNT_ID` | Account ID de Cloudflare (barra lateral de R2, o el tramo de `dash.cloudflare.com/<ACCOUNT_ID>/r2`) |
| `R2_ACCESS_KEY_ID` | Access Key ID del token R2 Object Read & Write, limitado a los dos buckets |
| `R2_SECRET_ACCESS_KEY` | Secret de ese token. Se muestra una sola vez |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | JSON completo de la cuenta de servicio de Firebase (Project settings → Service accounts → Generate new private key) |

## Avisos sin Firestore

Los pushes de viaje nuevo y de pedido nuevo no leen Firestore. Los teléfonos están en D1 (`PUSH_DB`, base `honduraite-push`). El esquema es `schema/001_push.sql`.

Crear la base, aplicar el esquema, desplegar y sembrar (solo cuando Firestore responde) está descrito para Josue en el informe del PR. No forma parte de un `wrangler deploy` automático.

`POST /v1/push/register` y `POST /v1/push/status` guardan el token y si el conductor está en línea. `POST /v1/trips/notify-new` y `POST /v1/orders/notify-new` reciben el viaje o el pedido en el cuerpo. El cron reintenta la bandeja de D1.

`POST /v1/auth/resolve-phone` (público, con límite por IP y teléfono) traduce un teléfono hondureño al correo de la cuenta. Lee D1 (`auth_phone_index`, `verifications`) y, si falta, consulta Firestore/Auth con la cuenta de servicio. `POST /v1/auth/sync-phone` (con sesión) guarda el teléfono del perfil. Esquema: `schema/008_auth_phone_index.sql`. El Worker también crea esas tablas si faltan.

`GET /v1/settings/fixed-fares` (público, caché 30 s) devuelve las tarifas de pasajeros guardadas en D1. Si la tabla está vacía, siembra la configuración vigente y la sirve, sin leer Firestore. `POST /v1/settings/fixed-fares` solo lo acepta el admin (el panel no deja al supervisor guardar tarifas). Esquema: `schema/009_fixed_fares.sql`. El Worker también crea `fixed_fares` si falta.

El plan completo para salir de Firestore está en `docs/migracion-cloudflare.md`.

## Desplegar

Desde la raíz del repo, con la cuenta de Cloudflare de Josue (la misma de los buckets):

```bash
cd worker
npm install
npx wrangler login
npx wrangler deploy
```

`wrangler deploy` imprime la URL, con la forma `https://honduraite-storage.<subdomain>.workers.dev`. Esa es `storageServiceUrl` en `js/config.js` (sustituye `<subdomain>`).

Después, los cuatro secretos. Cada comando pide el valor en la terminal (no lo pongas en el historial si puedes pegarlo y borrar la línea):

```bash
npx wrangler secret put R2_ACCOUNT_ID
npx wrangler secret put R2_ACCESS_KEY_ID
npx wrangler secret put R2_SECRET_ACCESS_KEY
npx wrangler secret put FIREBASE_SERVICE_ACCOUNT_JSON < /ruta/a/la/cuenta-de-servicio.json
```

El último lee el archivo JSON entero. No subas ese archivo al repo.

Comprobar:

```bash
curl -sS https://honduraite-storage.<subdomain>.workers.dev/health
```

Tiene que responder `{"ok":true}`. Recién entonces, en `js/config.js`, cambia `storageProvider` a `'r2'`.

Pruebas locales (sin credenciales y sin red a Google ni a Cloudflare):

```bash
npm test
```

## CORS del Worker

El Worker responde `Access-Control-Allow-Origin` solo si el `Origin` es uno de estos:

- `https://honduraite.com`
- `https://www.honduraite.com`
- `https://comedor-86278.web.app`
- `https://comedor-86278.firebaseapp.com`
- `http://localhost`, `http://localhost:5500`, `http://localhost:5000`
- `http://127.0.0.1:5500`, `http://127.0.0.1:5000`
- `capacitor://localhost`
- `https://localhost`

Métodos: `GET`, `POST`, `OPTIONS`. Cabeceras: `Authorization`, `Content-Type`.

## CORS de los dos buckets

En **honduraite-fotos** y **honduraite-public** → Settings → CORS Policy, pega `worker/cors.bucket.json`:

```json
[
  {
    "AllowedOrigins": [
      "https://honduraite.com",
      "https://www.honduraite.com",
      "https://comedor-86278.web.app",
      "https://comedor-86278.firebaseapp.com",
      "http://localhost",
      "http://localhost:5500",
      "http://localhost:5000",
      "http://127.0.0.1:5500",
      "http://127.0.0.1:5000",
      "capacitor://localhost",
      "https://localhost"
    ],
    "AllowedMethods": ["GET", "PUT", "HEAD"],
    "AllowedHeaders": ["Content-Type", "Content-Length"],
    "ExposeHeaders": ["ETag", "Content-Type", "Content-Length", "Content-Range", "Accept-Ranges"],
    "MaxAgeSeconds": 3600
  }
]
```

`honduraite-fotos` no lleva dominio público. `honduraite-public` ya tiene `https://pub-30e1c6e2fd8545b79eab841f0a255ff1.r2.dev`. Un dominio público en el bucket privado dejaría las cédulas y los depósitos a la vista.

## Buckets

Siguen siendo dos. R2 no puede hacer público solo un prefijo.

- `honduraite-fotos`: verificación, reenvíos, depósitos, encuestas, documentos del vehículo, perfil, fotos del vehículo, marketplace. Solo URL firmada.
- `honduraite-public`: logos, productos, `settings/`, `public/` (APK y tonos). La app guarda la URL de `R2_PUBLIC_URL`.
