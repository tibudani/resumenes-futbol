# Resúmenes de fútbol

Web estática para consultar resúmenes de partidos (filtros por competición, temporada,
equipo y jornada, más buscador). Los vídeos se enlazan desde YouTube; no se aloja nada.

## Cómo funciona

- `update.mjs` lee los canales de `channels.json`, detecta qué vídeos son
  resúmenes de partido (equipos, resultado, jornada, temporada, competición) y los guarda
  en `videos.json`.
- `index.html` + `app.js` + `style.css` pintan esos datos. No hay servidor ni base de datos.
- `.github/workflows/update.yml` ejecuta el actualizador cada 3 horas y sube los cambios.

## Puesta en marcha

1. Sube la carpeta a un repositorio de GitHub y activa **Settings → Pages** (rama `main`, raíz).
2. (Muy recomendable) Crea una clave de la **YouTube Data API v3** en Google Cloud Console y
   guárdala en **Settings → Secrets → Actions** como `YOUTUBE_API_KEY`. Es gratis; el
   actualizador gasta unas pocas unidades al día de las 10.000 disponibles.
3. Lanza una vez **Actions → Actualizar resúmenes → Run workflow** marcando *backfill*
   para traer el histórico de cada canal.

Sin clave funciona igual, pero sólo lee los últimos ~15 vídeos de cada canal (RSS), así que
no hay histórico y se pueden escapar partidos si un canal publica mucho entre ejecuciones.

## Añadir canales o competiciones

Edita `channels.json`: cada fuente lleva el `channelId` (empieza por `UC…`) y unas
reglas para decidir la competición según el título. `teams.json` unifica los nombres
de equipo (p. ej. "FC BAYERN MÜNCHEN" y "Bayern" → "Bayern Múnich"); lo que no esté ahí se
muestra tal cual aparece en el título.

Ejecución local: `node update.mjs` (Node 20 o superior). `--debug` lista los
títulos descartados para ajustar reglas.
