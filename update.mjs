#!/usr/bin/env node
// Actualizador de resúmenes: lee los canales oficiales de YouTube, detecta los
// vídeos de resumen de partido y los guarda en videos.json.
//
// Uso:
//   node update.mjs                 -> incremental (RSS, o API si hay YOUTUBE_API_KEY)
//   node update.mjs --backfill      -> histórico completo (requiere YOUTUBE_API_KEY)
//   node update.mjs --debug         -> enseña títulos descartados
//
// Sin clave de API sólo se leen los últimos ~15 vídeos de cada canal (RSS), así que
// hay que ejecutarlo a menudo. Con clave se leen más páginas y se puede hacer backfill.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const args = new Set(process.argv.slice(2));
const argVal = (name, def) => {
  const i = process.argv.indexOf(name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : def;
};
const BACKFILL = args.has('--backfill');
const DEBUG = args.has('--debug');
const API_KEY = process.env.YOUTUBE_API_KEY || '';
const PAGES = BACKFILL ? Number(argVal('--max-pages', 200)) : Number(argVal('--pages', 3));

// ───────────────────────── utilidades de texto ─────────────────────────

const decode = (s) =>
  s
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));

const stripAccents = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '');
const norm = (s) =>
  stripAccents(s.toLowerCase())
    .replace(/[^a-z0-9& ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const KEEP_UPPER = new Set(['FC', 'CF', 'SV', 'AC', 'AS', 'SC', 'UD', 'CD', 'RC', 'RB', 'PSG', 'PSV', 'AFC', 'SSC', 'OGC', 'LOSC', 'FSV', 'VFB', 'VFL', 'TSG', 'HSC', 'US', 'SS', 'RCD', 'CA']);
const titleCase = (s) =>
  s
    .split(' ')
    .map((w) => {
      if (KEEP_UPPER.has(w.toUpperCase())) return w.toUpperCase();
      if (/\d/.test(w) && w.length <= 3) return w;
      return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    })
    .join(' ');

// ───────────────────────── equipos ─────────────────────────

const teams = JSON.parse(await readFile(join(ROOT, 'teams.json'), 'utf8'));
const aliasMap = new Map();
for (const [canon, aliases] of Object.entries(teams)) {
  aliasMap.set(norm(canon), canon);
  for (const a of aliases) aliasMap.set(norm(a), canon);
}

function cleanTeam(raw) {
  let t = decode(raw)
    .replace(/\b20\d{2}\s*[/\-–]\s*\d{2,4}\b/g, '')
    .replace(/[()[\]"“”]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–:,.!]+|[\s\-–:,.!]+$/g, '');
  const key = norm(t);
  if (aliasMap.has(key)) return aliasMap.get(key);
  // quita sufijos habituales del título que se cuelan en el nombre
  t = t.replace(/\s+(highlights?|resumen|resumo|sintesi|r[ée]sum[ée]|zusammenfassung)$/i, '');
  if (t === t.toUpperCase() && /[A-ZÁÉÍÓÚÑ]/.test(t)) t = titleCase(t.toLowerCase());
  const k2 = norm(t);
  return aliasMap.get(k2) || t;
}

// ───────────────────────── análisis de títulos ─────────────────────────

const EXCLUDE =
  /rueda de prensa|press conference|conferenza|conf[ée]rence de presse|previa|preview|anteprima|entrevista|interview|reacci[oó]n|post-?match|best of|\btop \d|mejores|every goal|goals from|fan ?cam|partido completo|full match|en directo|\blive\b|trailer|podcast|\bfpl\b|\bquiz\b|#shorts|\bshorts?\b|an[aá]lisis|analysis|bonus|training|entrenamiento|goles de la jornada|best goals|compilation|classic/i;

const SCORE = String.raw`\(?(\d{1,2})\s*[-–:]\s*(\d{1,2})\)?`;
const RE_SCORE_MID = new RegExp(String.raw`^(.+?)\s+${SCORE}\s+(.+)$`);
const RE_SCORE_END = new RegExp(String.raw`^(.+?)\s*[-–]\s*(.+?)\s+${SCORE}$`);
const RE_VS = new RegExp(String.raw`^(.+?)\s+(?:vs\.?|v\.?|contre|gegen)\s+(.+?)(?:\s+${SCORE})?$`, 'i');
const RE_DASH = /^(.+?)\s*[-–]\s*(.+)$/;

const BAD_TEAM = /highlight|resumen|matchday|jornada|spieltag|giornata|journ[ée]e|champions|europa|league|liga|serie a|goal|gol\b/i;
const goodTeam = (t) => t && t.length >= 2 && t.length <= 32 && !BAD_TEAM.test(t) && /[a-zA-ZÀ-ÿ]/.test(t);

function parseSegment(seg) {
  seg = decode(seg).trim();
  // "Udinese vs. Frosinone: Extended Highlights" -> "Udinese vs. Frosinone"
  const cut = seg.replace(/\s*[:\-–]?\s*(extended\s+|cinematic\s+)?(highlights?|resumen|goals?|cinematic)\b.*$/i, '').trim();
  if (cut.length > 4) seg = cut;
  let m;
  if ((m = seg.match(RE_SCORE_MID))) return { h: m[1], a: m[4], sc: [+m[2], +m[3]] };
  if ((m = seg.match(RE_SCORE_END))) return { h: m[1], a: m[2], sc: [+m[3], +m[4]] };
  if ((m = seg.match(RE_VS))) return { h: m[1], a: m[2], sc: m[3] != null ? [+m[3], +m[4]] : null };
  // "UDINESE-FROSINONE" / "HAMBURGER SV - SCHALKE 04": sólo en mayúsculas
  if (seg === seg.toUpperCase() && (m = seg.match(RE_DASH))) return { h: m[1], a: m[2], sc: null };
  return null;
}

const MATCHDAY = /(?:jornada|matchday|matchweek|week|round|md|spieltag|giornata|journ[ée]e|\bj)\s*\.?\s*(\d{1,2})\b/i;
const HIGHLIGHT_WORD = /resumen|highlights?|resumo|sintesi|r[ée]sum[ée]|zusammenfassung|goles|\bgoals\b/i;

function seasonOf(title, iso) {
  const m = title.match(/\b(20\d{2})\s*[/\-–]\s*(\d{2,4})\b/);
  if (m) return `${m[1]}/${m[2].slice(-2)}`;
  const d = new Date(iso);
  const y = d.getUTCFullYear();
  const start = d.getUTCMonth() + 1 >= 7 ? y : y - 1;
  return `${start}/${String(start + 1).slice(-2)}`;
}

function parseTitle(rawTitle, source, publishedAt) {
  const title = decode(rawTitle).trim();
  if (EXCLUDE.test(title)) return { skip: 'excluido' };

  let comp = null;
  for (const r of source.rules) {
    if (r.default || new RegExp(r.match, 'i').test(title)) {
      comp = r.comp;
      break;
    }
  }
  if (!comp) return { skip: 'sin competición' };

  if (source.requireHighlight && !HIGHLIGHT_WORD.test(title)) return { skip: 'no es resumen' };

  const segs = title.split(/\s*[|｜]\s*/);
  let parsed = null;
  for (const s of segs) {
    parsed = parseSegment(s);
    if (parsed && goodTeam(cleanTeam(parsed.h)) && goodTeam(cleanTeam(parsed.a))) break;
    parsed = null;
  }
  if (!parsed) return { skip: 'sin partido' };

  const h = cleanTeam(parsed.h);
  const a = cleanTeam(parsed.a);
  if (norm(h) === norm(a)) return { skip: 'equipos iguales' };

  // Debe parecer un resumen: palabra clave o resultado/jornada en el título
  if (!HIGHLIGHT_WORD.test(title) && !parsed.sc && !MATCHDAY.test(title)) return { skip: 'no es resumen' };

  const md = title.match(MATCHDAY);
  return {
    video: {
      c: comp,
      s: seasonOf(title, publishedAt),
      h,
      a,
      sc: parsed.sc,
      md: md ? +md[1] : null,
    },
  };
}

// ───────────────────────── descarga de YouTube ─────────────────────────

async function fetchRss(channelId) {
  const res = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`);
  if (!res.ok) throw new Error(`RSS ${channelId}: HTTP ${res.status}`);
  const xml = await res.text();
  const out = [];
  for (const block of xml.split('<entry>').slice(1)) {
    const id = block.match(/<yt:videoId>([^<]+)</)?.[1];
    const title = block.match(/<title>([^<]*)</)?.[1];
    const published = block.match(/<published>([^<]+)</)?.[1];
    if (id && title && published) out.push({ id, title, published });
  }
  return out;
}

async function fetchApi(channelId) {
  const playlistId = 'UU' + channelId.slice(2); // lista de "subidas" del canal
  const out = [];
  let pageToken = '';
  for (let p = 0; p < PAGES; p++) {
    const url =
      'https://www.googleapis.com/youtube/v3/playlistItems?part=snippet&maxResults=50' +
      `&playlistId=${playlistId}&key=${API_KEY}` +
      (pageToken ? `&pageToken=${pageToken}` : '');
    const res = await fetch(url);
    if (!res.ok) throw new Error(`API ${channelId}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    const json = await res.json();
    for (const it of json.items || []) {
      const sn = it.snippet;
      if (!sn || /^(private|deleted) video$/i.test(sn.title)) continue;
      out.push({ id: sn.resourceId.videoId, title: sn.title, published: sn.publishedAt });
    }
    pageToken = json.nextPageToken || '';
    if (!pageToken) break;
  }
  return out;
}

// ───────────────────────── proceso principal ─────────────────────────

const config = JSON.parse(await readFile(join(ROOT, 'channels.json'), 'utf8'));
const dataPath = join(ROOT, 'videos.json');
let existing = { videos: [] };
try {
  existing = JSON.parse(await readFile(dataPath, 'utf8'));
} catch {}
const byId = new Map(existing.videos.map((v) => [v.id, v]));

if (BACKFILL && !API_KEY) {
  console.error('--backfill necesita la variable YOUTUBE_API_KEY (el RSS sólo da los últimos ~15 vídeos).');
  process.exit(1);
}
console.log(`Modo: ${API_KEY ? 'API de YouTube' : 'RSS (sin clave)'}${BACKFILL ? ' + backfill' : ''}`);

let added = 0;
let failures = 0;
for (const source of config.sources) {
  let items = [];
  try {
    items = API_KEY ? await fetchApi(source.channelId) : await fetchRss(source.channelId);
  } catch (e) {
    failures++;
    console.error(`✗ ${source.label}: ${e.message}`);
    continue;
  }
  let ok = 0;
  const dropped = {};
  for (const it of items) {
    const r = parseTitle(it.title, source, it.published);
    if (r.skip) {
      dropped[r.skip] = (dropped[r.skip] || 0) + 1;
      if (DEBUG && r.skip === 'sin partido') console.log(`   · descartado: ${decode(it.title)}`);
      continue;
    }
    ok++;
    const prev = byId.get(it.id);
    if (!prev) added++;
    byId.set(it.id, { id: it.id, t: decode(it.title), ...r.video, d: it.published, ch: source.label });
  }
  console.log(`✓ ${source.label}: ${items.length} vídeos leídos, ${ok} resúmenes (${JSON.stringify(dropped)})`);
}

// ── Disponibilidad: oculta lo bloqueado en el país configurado y marca lo no incrustable ──
const COUNTRY = (config.country || 'ES').toUpperCase();
async function checkAvailability(list) {
  if (!API_KEY) return;
  const week = Date.now() - 7 * 864e5;
  const todo = list.filter((v) => !v.ck || new Date(v.d).getTime() > week);
  for (let i = 0; i < todo.length; i += 50) {
    const batch = todo.slice(i, i + 50);
    const res = await fetch(
      `https://www.googleapis.com/youtube/v3/videos?part=contentDetails,status&id=${batch.map((v) => v.id).join(',')}&key=${API_KEY}`,
    );
    if (!res.ok) { console.error(`Disponibilidad: HTTP ${res.status}`); return; }
    const found = new Map(((await res.json()).items || []).map((it) => [it.id, it]));
    for (const v of batch) {
      const it = found.get(v.id);
      delete v.b; delete v.e;
      if (!it) { v.b = 1; v.ck = 1; continue; } // borrado o privado
      const rr = it.contentDetails?.regionRestriction;
      if (rr && ((rr.blocked || []).includes(COUNTRY) || (rr.allowed && !rr.allowed.includes(COUNTRY)))) v.b = 1;
      if (it.status?.embeddable === false) v.e = 0;
      v.ck = 1;
    }
  }
  console.log(`Disponibilidad comprobada para ${todo.length} vídeos (país ${COUNTRY}).`);
}

const videos = [...byId.values()].sort((a, b) => (a.d < b.d ? 1 : -1));
await checkAvailability(videos);
await writeFile(
  dataPath,
  JSON.stringify({ updated: new Date().toISOString(), videos }),
);
await writeFile(join(ROOT, 'competitions.json'), JSON.stringify(config.competitions));
console.log(`Total: ${videos.length} resúmenes (${added} nuevos), ${videos.filter((v) => v.b).length} bloqueados en ${COUNTRY}.`);
if (failures === config.sources.length) process.exit(1);
