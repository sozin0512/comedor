# Salir de Firestore sin apagar HonduRaite

La facturación de Google del proyecto `comedor-86278` está cortada. El plan gratis de Firestore se agota (HTTP 429) casi todos los días, más o menos de 11:00 a 18:00 hora de Honduras, y no vuelve hasta cerca de las 02:00. Mientras tanto la app no puede leer ni escribir. El primer corte que se siente en la calle es el aviso: sin lectura de Firestore el Worker no manda el push, y la pantalla del conductor o del negocio no enciende.

FCM se queda. El envío de notificaciones no se cobra. Firebase Auth también puede quedarse: el ID token se verifica con las claves públicas de Google, sin leer Firestore.

R2 ya guarda los archivos nuevos. El resto se mueve por fases. Cada fase deja la anterior funcionando. No hay un apagón.

## Qué hay hoy

| Pieza | Dónde está | Qué pasa cuando Firestore se agota |
| --- | --- | --- |
| Archivos nuevos | R2, vía el Worker | Siguen |
| Aviso de viaje y de pedido | D1 + FCM (este cambio) | Sigue, si el teléfono ya se registró en D1 |
| Viajes, pedidos, saldo, chat | Firestore | Se detienen |
| Ubicación del conductor | `drivers_location` en Firestore | El mapa del pasajero se congela |
| Quién es staff | Documento `roles` en Firestore | El Worker de archivos aún lo lee para carpetas privadas |
| Sesión | Firebase Auth | Sigue |

## Fase 1. Avisos sin Firestore

Ya está en este cambio.

- D1 guarda el token, el rol, si está en línea, la zona o ciudad, el tipo de vehículo, la tienda y la última ubicación.
- La app llama `POST /v1/push/register` al guardar el token y `POST /v1/push/status` al ponerse en línea o en pausa. Firestore se sigue escribiendo si responde. El aviso no depende de eso.
- `POST /v1/trips/notify-new` y `POST /v1/orders/notify-new` traen el viaje o el pedido en el cuerpo. El Worker elige destinatarios en D1 y manda el mismo FCM de siempre: solo datos, prioridad alta, `wake: 1`, canal `hondu_wa_alert_v10`.
- El cron de cada minuto reintenta la bandeja de D1. Ya no barre viajes en Firestore.
- La sesión de esos endpoints es el ID token. No se lee el documento de roles.

Qué toca: `worker/`, `js/fcm-push.js`, el botón de en línea y el aviso al crear viaje o pedido.

Riesgo: un teléfono que no abrió la app nueva no está en D1 y no suena hasta registrarse o hasta correr la semilla. Por eso el script de semilla copia los tokens cuando la cuota responde.

## Fase 2. Lecturas que todos piden

Varias pantallas leen lo mismo una y otra vez: lista de conductores, ajustes, zonas, tarifas, catálogo de tiendas.

Esas listas pasan a D1 (o a la caché del Worker, que ya existe para una de ellas). La app lee el Worker. Un trabajo de noche, cuando hay cuota, refresca D1 desde Firestore. Durante el día la pantalla abre igual.

Qué toca: los listeners de `appSettings`, zonas, tiendas y el roster. No el viaje en curso.

Riesgo: un cambio del admin tarda hasta el próximo refresco. Para tarifas y zonas eso se puede aceptar si el refresco es de unos minutos en la noche, y al guardar el admin escribe también al Worker.

## Fase 3a. El viaje en curso, primer corte

Ya está escrito, sin desplegar. La fuente del viaje nuevo es D1, en la misma base `honduraite-push` (`2fa633b4-2698-4d5e-926b-ce134d853b37`): no hace falta otra base y no se corre la migración hasta que Josué lo apruebe (`worker/schema/002_trips.sql`).

El tiempo real es un Durable Object por viaje con WebSocket que hiberna. Un cambio de estado es un mensaje; el rato en silencio no cuenta contra el plan gratis. Si el socket no abre (Safari en segundo plano), el pasajero o el conductor pregunta ese viaje cada 8 segundos. El tablero de ofertas no usa un socket por conductor: pregunta la lista cada 12 segundos y solo con la pantalla visible. El GPS sigue fuera de este canal. Un punto cada pocos segundos se comería las 100.000 peticiones diarias del plan gratis; eso es la fase 4, un objeto por ciudad.

`APP_CONFIG.tripBackend` vale `auto`: el viaje nuevo se crea en D1 y, si el Worker todavía no tiene la ruta, se usa Firestore. `cloudflare` apaga el respaldo. `firestore` deja todo como hoy. Firebase Auth no cambia: el Worker solo verifica el ID token.

## Fase 3. El viaje en curso

Un Durable Object por viaje guarda el estado que hoy es el documento `trips`: pedido, oferta, aceptación, llegada, chat corto, precio. El cliente escribe y escucha por el Worker (WebSocket o peticiones cortas). El Object es la fuente mientras el viaje está vivo.

Cuando Firestore responde, el Object copia el viaje allá para el historial y para lo que todavía no se movió. Si no responde, el viaje igual avanza.

Al terminar, el viaje se archiva en D1 y el Object se puede borrar.

Qué toca: crear viaje, oferta al conductor, PIN, estados, chat del viaje, comisión al cerrar. Es el cambio más grande de la app porque casi toda la pantalla del viaje lee ese documento.

Riesgo: dos escritores (app y un proceso viejo) pueden pisarse. Durante la transición solo el Object acepta cambios del viaje activo. Firestore queda como copia.

## Fase 4. El carro en el mapa

La ubicación en vivo no debe ser una escritura a Firestore cada pocos segundos. Un Durable Object por ciudad (o uno por conductor, con hibernación) recibe el punto y lo reparte a los pasajeros que tienen ese viaje abierto.

El pasajero deja de escuchar `drivers_location`. El conductor sigue mandando el punto como ahora, pero al Worker.

Qué toca: el pulso GPS del conductor y el mapa del pasajero. El aviso de la fase 1 solo necesita la última zona, no el rastro completo.

Riesgo: si el Object se duerme, el primer punto del minuto tarda un despertar. Para un mapa cada 3 segundos alcanza.

## Fase 5. El resto de las colecciones

Cada colección de Firestore cae en D1, en R2 o se deja de usar.

| Colección (bajo `artifacts/{app}/public/data`) | A dónde |
| --- | --- |
| `trips` activos | Durable Object (fase 3); el historial a D1 |
| `drivers_location` | Durable Object de la fase 4. En D1 solo queda la última zona para el aviso |
| `users` y el perfil privado | D1. Tokens de aviso ya están en `push_devices` |
| `roles` | D1. El Worker de archivos deja de leer Firestore para saber si alguien es staff |
| `store_orders`, `stores`, `store_products` | D1 |
| `appSettings`, zonas, tarifas | D1, con caché (fase 2) |
| fotos, audio, comprobantes | R2 (los nuevos ya están) |
| mensajes de chat largos | D1, o el Object del viaje si son de un viaje abierto |
| saldo y movimientos | D1, con una transacción. No se parte entre dos bases |
| tickets de soporte y reportes | D1, al final |

La copia se hace de noche: un script lee Firestore y llena D1, igual que `worker/scripts/seed-push-d1.mjs`. Se corre más de una vez. La última pasada es cuando ya nadie escribe en Firestore.

Qué toca: reglas de seguridad (pasan a ser comprobaciones del Worker), pantallas de admin, WhatsApp que hoy escribe viajes desde Cloud Functions.

Riesgo: un saldo partido entre Firestore y D1. El saldo se mueve en un solo paso, con la app leyendo solo uno de los dos.

## Fase 6. Auth

Firebase Auth no entra en la facturación que se cortó y el Worker ya verifica el ID token sin Firestore. Se queda.

Más adelante, si hiciera falta salir de Google por completo, las opciones son:

- sesiones propias (correo y teléfono) firmadas por el Worker, y D1 con el usuario;
- Cloudflare Access, que no encaja con clientes en la calle.

No es parte de las primeras fases. Cambiar de Auth obliga a que todo el mundo vuelva a entrar.

## Cómo sigue funcionando en el medio

1. Lo nuevo escribe en Cloudflare y, si Firestore responde, también allá.
2. Lo viejo sigue leyendo Firestore hasta que esa pantalla tenga su reemplazo.
3. El aviso ya no espera a Firestore. Con la semilla, suena también quien no ha abierto la versión nueva.
4. Ninguna fase apaga la anterior. Firestore se apaga cuando las pantallas que lo leen ya leen Cloudflare y el historial está copiado.

## Qué no se mueve

- FCM (gratis).
- Firebase Auth, mientras no se decida lo contrario.
- Los archivos que ya están en Firebase Storage se abren con su URL vieja. No se copian a R2.
- El APK no cambia para el aviso: el mismo data-only de alta prioridad enciende `HonduMessagingService`.
