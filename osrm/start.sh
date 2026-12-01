#!/bin/sh
# Baja el mapa de Honduras (Geofabrik), lo prepara con MLD y abre el ruteador.
# La primera vez tarda. Si /data ya tiene el grafo, solo arranca.
set -eu
DATA="${OSRM_DATA:-/data}"
PBF="$DATA/honduras-latest.osm.pbf"
BASE="$DATA/honduras-latest"
URL="${OSRM_PBF_URL:-https://download.geofabrik.de/central-america/honduras-latest.osm.pbf}"
mkdir -p "$DATA"
if [ ! -f "$BASE.osrm.datasource_names" ]; then
  if [ ! -f "$PBF" ]; then
    echo "Descargando Honduras desde Geofabrik…"
    wget -O "$PBF" "$URL"
  fi
  echo "Extrayendo (coche)…"
  osrm-extract -p /opt/car.lua "$PBF"
  echo "Partiendo MLD…"
  osrm-partition "$BASE.osrm"
  echo "Personalizando MLD…"
  osrm-customize "$BASE.osrm"
fi
echo "OSRM listo en el puerto ${PORT:-5000}"
exec osrm-routed --algorithm mld --ip 0.0.0.0 --port "${PORT:-5000}" "$BASE.osrm"
