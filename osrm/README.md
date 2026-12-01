# OSRM de Honduras

Servidor de rutas por calle para la cotización de HonduRaite. No usa Google Routes.

El mapa es el extracto de Honduras de Geofabrik. El algoritmo es MLD (partition + customize).

## Railway

1. Crea un servicio desde este folder (`osrm/`).
2. El Dockerfile ya arranca `start.sh`.
3. Pon un volumen en `/data` para no volver a procesar el mapa en cada reinicio.
4. Railway inyecta `PORT`. El script lo respeta.
5. Cuando el servicio responda, copia la URL pública (sin barra final) en `APP_CONFIG.osrmUrl` y en `OSRM_URL` de las functions.

La primera vez descarga el `.osm.pbf`, extrae, parte y personaliza. Puede tardar varios minutos. Los siguientes arranques solo encienden el ruteador.

## Probar

```
curl "$URL/route/v1/driving/-87.6378,14.4513;-87.6534,14.4606?overview=false"
```

La respuesta trae `routes[0].distance` (metros) y `routes[0].duration` (segundos).

## Mientras no haya servidor propio

La app y el script de comparación usan `https://router.project-osrm.org`. Ese demo es solo para pruebas: tiene límite y no es el mapa que vamos a cobrar en producción.
