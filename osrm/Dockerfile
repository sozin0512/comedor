# OSRM con el mapa de Honduras (Geofabrik) y algoritmo MLD.
# Listo para Railway: el puerto lo pone la variable PORT.
FROM osrm/osrm-backend:latest
RUN apt-get update && apt-get install -y --no-install-recommends wget ca-certificates && rm -rf /var/lib/apt/lists/*
COPY start.sh /start.sh
RUN chmod +x /start.sh
EXPOSE 5000
VOLUME ["/data"]
CMD ["/start.sh"]
