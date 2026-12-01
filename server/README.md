# Servicio de archivos nuevos (Cloudflare R2)

Los archivos **nuevos** de HonduRaite (verificación del conductor, documentos del vehículo, depósitos, logos y fotos de productos, y el resto de rutas de `storage.rules`) se suben a Cloudflare R2 con una URL firmada. Los archivos que **ya están** en Firebase Storage no se copian y se siguen abriendo con su URL de Firebase.

La app no cambia de comportamiento hasta que `APP_CONFIG.storageProvider` pase de `'firebase'` a `'r2'`. Este servicio no se despliega solo: hay que crearlo en Railway (u otro Node) cuando Josue tenga el bucket y las llaves.

## Qué hace

1. Recibe el ID token de Firebase (`Authorization: Bearer`) y lo verifica con `firebase-admin` `verifyIdToken`.
2. Compara la ruta, el tipo y el tamaño con las mismas reglas que `storage.rules`.
3. Devuelve una URL firmada de R2 (API S3: `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`) para subir (`PUT`) o leer (`GET`).
4. Logos, fotos de productos, `settings/` y `public/` (APK, tonos) se guardan en el bucket público y la app guarda la URL `R2_PUBLIC_URL/...`. El resto se guarda como `r2://artifacts/...` y se lee con una URL firmada de corta duración.

## Arranque

En Railway, el **Root Directory** de este servicio es `server`. El comando de inicio es `npm start` (`node src/index.js`). Escucha `0.0.0.0` y el puerto `PORT` (Railway lo inyecta; en local es 8080).

```bash
cd server
npm install
npm test
npm start
```

Salud: `GET /health` → `{ "ok": true }`.

## Variables de entorno

| Variable | Obligatoria | Uso |
| --- | --- | --- |
| `R2_ACCOUNT_ID` | sí | Account ID de Cloudflare |
| `R2_ACCESS_KEY_ID` | sí | Access Key ID del token de R2 |
| `R2_SECRET_ACCESS_KEY` | sí | Secret del token de R2. No va en el repo |
| `R2_BUCKET` | sí | Bucket **privado**. Sugerencia: `honduraite-private` |
| `R2_PUBLIC_BUCKET` | muy recomendada | Bucket **público**. Sugerencia: `honduraite-public`. Si se omite, los archivos públicos caen en `R2_BUCKET` y el proceso avisa por consola |
| `R2_PUBLIC_URL` | sí | Base HTTPS sin barra final. Es el origen público del bucket público |
| `FIREBASE_PROJECT_ID` | sí, salvo que venga en el JSON | `comedor-86278` |
| `FIREBASE_CLIENT_EMAIL` | sí, salvo JSON o ADC | `client_email` de la cuenta de servicio |
| `FIREBASE_PRIVATE_KEY` | sí, salvo JSON o ADC | `private_key`. En Railway los saltos de línea pueden ir como `\n`; el proceso los convierte |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | alternativa | El JSON completo de la cuenta de servicio, en una sola variable. Sustituye a las tres anteriores |
| `GOOGLE_APPLICATION_CREDENTIALS` | alternativa | Ruta a un archivo JSON de cuenta de servicio (solo si el disco del servicio lo tiene) |
| `APP_ID` | no | Prefijo de rutas. Por defecto `comayagua-vip-pro-v4` |
| `PORT` | no | Por defecto `8080` |
| `ALLOWED_ORIGINS` | no | Lista separada por comas. Si falta, se usan los orígenes de abajo |
| `PRESIGN_UPLOAD_EXPIRES` | no | Segundos de la URL de subida. Por defecto 900. Entre 60 y 7 días |
| `PRESIGN_READ_EXPIRES` | no | Segundos de la URL de lectura. Por defecto 900 |

Hay una plantilla en `server/.env.example`. No subas un `.env` con llaves.

`verifyIdToken` exige que el token sea del proyecto Firebase de esas credenciales. El claim `role` (admin o supervisor) y el documento `artifacts/{appId}/roles/{uid}` salen de la misma cuenta.

## CORS del servicio (el Node, no el bucket)

El navegador llama `POST /v1/presign/upload` y `POST /v1/presign/read` con `Authorization` y `Content-Type`. El servicio responde `Access-Control-Allow-Origin` solo si el `Origin` está en la lista. No usa `*`.

Orígenes por defecto:

- `https://honduraite.com`
- `https://www.honduraite.com`
- `https://comedor-86278.web.app` (la app Android carga esta página: `capacitor.config.json`)
- `https://comedor-86278.firebaseapp.com`
- `http://localhost`, `http://localhost:5500`, `http://localhost:5000`
- `http://127.0.0.1:5500`, `http://127.0.0.1:5000`
- `capacitor://localhost`
- `https://localhost`

Métodos: `GET`, `POST`, `OPTIONS`. Cabeceras permitidas: `Authorization`, `Content-Type`.

## Endpoints

Todos los POST llevan JSON.

`POST /v1/presign/upload` (exige token)

```json
{ "path": "artifacts/comayagua-vip-pro-v4/users/UID/verification/selfie.jpg", "contentType": "image/jpeg", "contentLength": 120000 }
```

Respuesta: `uploadUrl` (PUT), `headers` (hay que mandar ese `Content-Type`; el navegador pone `Content-Length` con el mismo tamaño declarado), `stored` (lo que se guarda en Firestore) y `expiresIn`. La firma incluye `Content-Type` y `Content-Length`, así que un PUT con otro tipo o con más bytes no pasa.

`POST /v1/presign/read`

```json
{ "ref": "r2://artifacts/comayagua-vip-pro-v4/users/UID/verification/selfie.jpg" }
```

También acepta la ruta `artifacts/...`, una URL `https://….r2.dev/...` o una URL de Firebase. Una URL de Firebase se devuelve igual, sin firmar nada en R2: el archivo viejo se sigue leyendo de Firebase. Una ruta pública devuelve la URL de `R2_PUBLIC_URL` sin firma. Una ruta privada exige dueño o staff y devuelve un GET firmado.

`POST /v1/objects/delete` borra un objeto nuevo si la regla lo permite (el APK lo borra solo el admin; un documento de verificación, el dueño). No toca Firebase.

## Rutas, tamaños y tipos

La clave del objeto es la misma ruta que hoy en Firebase, por ejemplo `artifacts/comayagua-vip-pro-v4/users/{uid}/deposits/{ts}.jpg`.

| Ruta | Lectura | Escritura | Tamaño | Tipo |
| --- | --- | --- | --- | --- |
| `users/{uid}/verification/**`, `resubmit/**`, `deposits/**` | dueño o staff | dueño | &lt; 10 MB | imagen, PDF u octet-stream (o tipo vacío) |
| `users/{uid}/surveys/**` | dueño o staff | dueño | &lt; 8 MB si es audio; una imagen entra por la regla general si es &lt; 10 MB | audio/* o imagen/PDF |
| `users/{uid}/store_logos/**`, `store_products/**` | público | dueño | &lt; 12 MB | imagen, PDF u octet-stream |
| `users/{uid}/vehicles/{id}/docs/**` (licencia, revisión, antecedentes) | dueño o staff | dueño | &lt; 10 MB | imagen, PDF u octet-stream |
| `users/{uid}/vehicles/**` (fotos), perfil, marketplace y el resto | cualquier usuario autenticado | dueño | &lt; 10 MB | imagen, PDF u octet-stream |
| `settings/**`, `public/**` (tonos, etc.) | público | solo admin | &lt; 200 MB (tope de este servicio; la regla de Firebase no pone tope) | cualquiera |
| `public/apk/{archivo}` | público | solo admin | &lt; 200 MB | `application/vnd.android.package-archive`, `application/octet-stream` u otro `application/*` |

Lo que no encaja en esas rutas se rechaza. El `appId` de la ruta tiene que ser `APP_ID`.

## Cómo se decide el staff

Ver el comentario de `server/src/staff.js`. Resumen:

1. Correo de Auth `josuesoza0513@gmail.com` → admin. Igual que la app (`APP_CONFIG.adminEmails`), `firestore.rules` y `functions/roles.js`.
2. UID `GOsIqh5xgoSsx8lRC0ZXxLYVUEm2` → admin. Solo está en `storage.rules`, como respaldo.
3. Si existe `artifacts/{appId}/roles/{uid}`, ese `role` manda (aunque el token esté viejo). Staff si es `admin` o `supervisor`.
4. Si no hay documento, el custom claim `role` del ID token.
5. Si tampoco, el correo `sozajob146@gmail.com` (`functions/roles.js`) o `soportehonduraite01@gmail.com` (`firestore.rules` `isSupervisor`) → supervisor.

El `role` del perfil de Firestore no cuenta: el usuario puede cambiarlo.

Diferencia consciente con `storage.rules`: allí `isStaff()` devuelve solo `isAdmin()`, así que un supervisor no pasa la regla de Storage. En la app el supervisor sí revisa documentos (la URL de descarga de Firebase ya se las muestra). Este servicio deja leer lo privado al dueño **o** al staff de confianza, supervisores incluidos. Un supervisor no puede escribir en la carpeta de otra persona, ni subir el APK, ni cambiar `settings/`.

## Buckets separados

Sí: **privado y público tienen que ser buckets distintos**, no solo prefijos.

R2 enciende el dominio público (`r2.dev` o un dominio propio) para **todo** el bucket. No hay acceso público por prefijo. Si el mismo bucket guarda `verification/` y `store_logos/` y se enciende el dominio público, la cédula quedaría en una URL adivinable.

- `honduraite-private`: sin acceso público. Solo URLs firmadas.
- `honduraite-public`: con `r2.dev` o dominio propio. Ahí solo van logos, productos, `settings/` y `public/` (APK y tonos).

La distribución de carpetas dentro de cada bucket sigue siendo la ruta `artifacts/...`.

## Pasos en el panel de Cloudflare

1. Entra a [dash.cloudflare.com](https://dash.cloudflare.com) → **R2 Object Storage**.
2. Crea el bucket privado: **Create bucket** → nombre `honduraite-private`. No actives el subdominio `r2.dev` ni un dominio propio en este bucket.
3. Crea el bucket público: **Create bucket** → nombre `honduraite-public`.
4. Abre `honduraite-public` → **Settings**.
   - Para probar: **Public Development URL** / **Allow Access** (subdominio `r2.dev`). Cloudflare muestra una URL `https://pub-xxxxxxxx.r2.dev`. Esa URL, sin barra al final y sin una ruta de objeto, es `R2_PUBLIC_URL`.
   - Para producción conviene un dominio propio en el mismo bucket (**Custom Domains**, por ejemplo `cdn.honduraite.com`). Entonces `R2_PUBLIC_URL` es `https://cdn.honduraite.com` (el esquema y el host, sin barra final). El dominio propio no se pone en el bucket privado.
5. **Account ID**: en la página de R2, columna derecha, “Account ID”. También es el tramo de `https://dash.cloudflare.com/<ACCOUNT_ID>/r2`. Ese valor es `R2_ACCOUNT_ID`.
6. **Manage R2 API Tokens** → **Create API token**.
   - Permiso: **Object Read & Write**.
   - Aplícalo a los dos buckets (`honduraite-private` y `honduraite-public`). Si el formulario solo deja un bucket, crea el token a nivel de cuenta con Object Read & Write (es más amplio; lo ideal es limitarlo a esos dos).
   - Al crearlo, Cloudflare muestra **Access Key ID** y **Secret Access Key** una sola vez. Son `R2_ACCESS_KEY_ID` y `R2_SECRET_ACCESS_KEY`.
7. En **los dos** buckets → **Settings** → **CORS Policy**, pega el JSON de abajo (el mismo archivo está en `server/cors.bucket.json`).
8. Firebase Console → configuración del proyecto → **Cuentas de servicio** → **Generar nueva clave privada**. De ese JSON salen `project_id`, `client_email` y `private_key`. No lo subas a git. Ponlo en las variables del servicio de Railway, no en Firebase Hosting ni en la app.
9. Cuando el servicio responda en `GET /health`, en `js/config.js` (y solo entonces) se puede poner `storageProvider: 'r2'` y `storageServiceUrl` con la URL HTTPS del servicio, sin barra final. Hasta ese cambio la app sigue subiendo a Firebase.

### CORS del bucket (pegar tal cual)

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

`comedor-86278.web.app` está porque la app Android no navega en `capacitor://localhost`: `capacitor.config.json` carga `https://comedor-86278.web.app`. `capacitor://localhost` y `https://localhost` están porque `cors.json` de Firebase ya los usa. Si el formulario de Cloudflare rechaza `capacitor://localhost`, déjalo fuera: el WebView de producción no lo necesita.

La subida del navegador es un `PUT` directo a la URL firmada, con la cabecera `Content-Type` que devolvió el servicio. El `GET` hace falta para mostrar la foto y para armar el PDF (la imagen se pide con CORS).

## Límites conocidos

- No migra objetos viejos. Una URL `firebasestorage.googleapis.com` o `*.firebasestorage.app` se sigue usando tal cual.
- Lo privado y lo que solo puede ver un usuario autenticado (perfil, vehículo, marketplace) se guarda como `r2://ruta`. La app pide una URL firmada al mostrarlo. Dura 15 minutos y se vuelve a pedir. No sirve como `src` permanente.
- Logos y productos guardan una URL HTTPS pública en el mismo campo (`photoUrl`, etc.).
- Activar el dominio público en el bucket privado publica también cédulas y depósitos.
- `vehicles/{id}/docs/` (licencia, revisión, antecedentes) lo leen el dueño o el staff. En `storage.rules` cualquier usuario autenticado puede leer toda la carpeta `vehicles/`. Las fotos del vehículo que no están en `docs/` siguen igual: cualquier sesión iniciada.
- Este repositorio no crea el servicio en Railway ni cambia Firebase. El flag por defecto sigue en `firebase`.
