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

const KEEP_UPPER = new Set(['BP', 'UE', 'SD', 'AD', 'FK', 'SK', 'BK', 'IF', 'FF', 'HSV', 'KRC', 'FC', 'CF', 'SV', 'AC', 'AS', 'SC', 'UD', 'CD', 'RC', 'RB', 'PSG', 'PSV', 'AFC', 'SSC', 'OGC', 'LOSC', 'FSV', 'VFB', 'VFL', 'TSG', 'HSC', 'US', 'SS', 'RCD', 'CA']);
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
const national = JSON.parse(await readFile(join(ROOT, 'national.json'), 'utf8'));
const aliasMap = new Map();
const nationalSet = new Set();
for (const [canon, aliases] of Object.entries(teams)) {
  aliasMap.set(norm(canon), canon);
  for (const a of aliases) aliasMap.set(norm(a), canon);
}
for (const [canon, aliases] of Object.entries(national)) {
  aliasMap.set(norm(canon), canon);
  nationalSet.add(canon);
  for (const a of aliases) aliasMap.set(norm(a), canon);
}

function cleanTeam(raw) {
  // categoría: "España Sub-21", "Spain U19", "España femenina" -> se canoniza el país y se vuelve a añadir
  const cat = decode(raw).match(/^(.*?)[\s(-]*\b(?:sub|u)[\s-]?(\d{2})\)?\s*$|^(.*?)\s+\(?(?:femenin[oa]|women'?s?)\)?\s*$/i);
  if (cat) {
    const base = cat[1] ?? cat[3];
    const suf = cat[2] ? ` Sub-${cat[2]}` : ' (F)';
    if (base && base.trim()) {
      const k = norm(base.trim());
      if (aliasMap.has(k) && nationalSet.has(aliasMap.get(k))) return aliasMap.get(k) + suf;
    }
  }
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
  /rueda de prensa|press conference|conferenza|conf[ée]rence de presse|previa|preview|anteprima|entrevista|interview|reacci[oó]n|post-?match|best of|\btop \d|mejores|every goal|goals from|fan ?cam|partido completo|full match|en directo|\blive\b|trailer|podcast|\bfpl\b|\bquiz\b|#shorts|\bshorts?\b|an[aá]lisis|analysis|bonus|training|entrenamiento|goles de la jornada|best goals|compilation|classic|f[úu]tbol sala|futsal|baloncesto|\bnba\b|liga endesa/i;

const SCORE = String.raw`[(\[]?(\d{1,2})\s*[-–:]\s*(\d{1,2})[)\]]?`;
const RE_SCORE_MID = new RegExp(String.raw`^(.+?)\s+${SCORE}\s+(.+)$`);
const RE_SCORE_END = new RegExp(String.raw`^(.+?)\s*[-–]\s*(.+?)\s+${SCORE}$`);
const RE_VS = new RegExp(String.raw`^(.+?)\s+(?:vs\.?|v\.?|contre|gegen)\s+(.+?)(?:\s+${SCORE})?$`, 'i');
const RE_DASH = /^(.+?)\s*[-–]\s*(.+)$/;

const BAD_TEAM = /highlight|resumen|matchday|jornada|spieltag|giornata|journ[ée]e|champions|europa|league|liga|serie a|goal|gol\b/i;
const goodTeam = (t) => t && t.length >= 2 && t.length <= 32 && !BAD_TEAM.test(t) && /[a-zA-ZÀ-ÿ]/.test(t);

function parseSegment(seg) {
  seg = decode(seg).trim();
  // "Extended Highlights: Shrewsbury Town vs Port Vale" -> "Shrewsbury Town vs Port Vale"
  seg = seg.replace(/^(extended\s+|full\s+)?(highlights?|resumen(\s+y\s+goles)?|goals?)\s*[:\-–]\s*/i, '');
  seg = seg.replace(/^(resumen|highlights?)\s+[^\p{L}\p{N}]+\s*/iu, '');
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

const MATCHDAY_PRE = /(\d{1,2})\s*(?:[èe]me|[èe]re|er|e|º|ª|a)?\s*(?:journ[ée]e|jornada|giornata|spieltag|fecha)\b/i;
const MATCHDAY = /(?:jornada|matchday|matchweek|week|round|md|spieltag|giornata|journ[ée]e|\bj)\s*\.?\s*(\d{1,2})\b/i;
const HIGHLIGHT_WORD = /resumen|highlights?|resumo|sintesi|r[ée]sum[ée]|zusammenfassung|goles|\bgoals\b/i;

let COMPS = {};
function seasonOf(title, iso, comp) {
  if (COMPS[comp]?.yearly) {
    const y = title.match(/\b(20\d{2})\b/);
    return y ? y[1] : String(new Date(iso).getUTCFullYear());
  }
  const m = title.match(/\b(20\d{2})\s*[/\-–]\s*(\d{2,4})\b/);
  if (m) return `${m[1]}/${m[2].slice(-2)}`;
  const d = new Date(iso);
  const y = d.getUTCFullYear();
  const start = d.getUTCMonth() + 1 >= 7 ? y : y - 1;
  return `${start}/${String(start + 1).slice(-2)}`;
}

function parseTitle(rawTitle, source, publishedAt, desc = '') {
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

  const segs = title.split(/\s*[|｜]\s*|\s+[Il]\s+/);
  let parsed = null;
  if (source.descFirst && source.descRegex && desc) {
    const m = desc.match(new RegExp(source.descRegex, 'i'));
    if (m) parsed = { h: m[1], a: m[2], sc: [+m[3], +m[4]] };
  }
  for (const s of parsed ? [] : segs) {
    parsed = parseSegment(s);
    if (parsed && goodTeam(cleanTeam(parsed.h)) && goodTeam(cleanTeam(parsed.a))) break;
    parsed = null;
  }
  // Plan B: algunos canales (Ligue 2) sólo ponen los equipos en la descripción
  if (!parsed && source.descRegex && desc) {
    const m = desc.match(new RegExp(source.descRegex, 'i'));
    if (m) parsed = { h: m[1], a: m[2], sc: [+m[3], +m[4]] };
  }
  const mdm = title.match(MATCHDAY) || title.match(MATCHDAY_PRE);
  const base = { c: comp, s: seasonOf(title, publishedAt, comp), md: mdm ? +mdm[1] : null };

  let h = null;
  let a = null;
  if (parsed) {
    h = cleanTeam(parsed.h);
    a = cleanTeam(parsed.a);
    if (norm(h) === norm(a)) return { skip: 'equipos iguales' };
    const nat = (x) => nationalSet.has(x.replace(/ (Sub-\d{2}|\(F\))$/, ''));
    if (source.strictTeams && !(nat(h) && nat(a))) h = a = null;
  }
  if (h && a && nationalSet.has(h) && nationalSet.has(a)) {
    // selecciones: la categoría sale del título ("U-17", "Sub-21", "Women's")
    const cm = title.match(/(?:\bsub|\bu)[- ]?(\d{2})\b/i);
    const suf = cm ? ` Sub-${cm[1]}` : /femenin|women|wwc|mujeres/i.test(title) ? ' (F)' : '';
    h += suf;
    a += suf;
  }
  if (h && a) {
    // Debe parecer un resumen: palabra clave o resultado/jornada en el título
    if (!HIGHLIGHT_WORD.test(title) && !parsed.sc && !MATCHDAY.test(title)) return { skip: 'no es resumen' };
    return { video: { ...base, h, a, sc: parsed.sc } };
  }
  // Sin equipos reconocibles: sólo en canales que lo permiten y si el título dice que es un resumen
  if (source.allowUnparsed && /resumen|highlights?|r[ée]sum[ée]/i.test(title)) {
    return { video: { ...base, h: null, a: null, sc: null } };
  }
  return { skip: 'sin partido' };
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
    const desc = block.match(/<media:description>([^<]*)</)?.[1] || '';
    if (id && title && published) out.push({ id, title, published, desc: decode(desc) });
  }
  return out;
}

async function fetchApi(channelId, pages = PAGES) {
  const playlistId = 'UU' + channelId.slice(2); // lista de "subidas" del canal
  const out = [];
  let pageToken = '';
  for (let p = 0; p < pages; p++) {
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
      out.push({ id: sn.resourceId.videoId, title: sn.title, published: sn.publishedAt, desc: sn.description || '' });
    }
    pageToken = json.nextPageToken || '';
    if (!pageToken) break;
  }
  return out;
}

// ───────────────────────── proceso principal ─────────────────────────

const config = JSON.parse(await readFile(join(ROOT, 'channels.json'), 'utf8'));
COMPS = config.competitions;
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
    items = API_KEY ? await fetchApi(source.channelId, source.pages && BACKFILL ? Math.min(PAGES, source.pages) : PAGES) : await fetchRss(source.channelId);
  } catch (e) {
    failures++;
    console.error(`✗ ${source.label}: ${e.message}`);
    continue;
  }
  let ok = 0;
  const dropped = {};
  for (const it of items) {
    const r = parseTitle(it.title, source, it.published, it.desc);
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

// ── Duplicados: el mismo partido en varios canales (p. ej. LaLiga y DAZN) → se muestra uno ──
const prio = new Map(config.sources.map((s, i) => [s.label, i]));
const groups = new Map();
for (const v of videos) {
  delete v.x;
  if (!v.h || !v.a) continue;
  const key = [v.c, v.s, v.h, v.a, v.sc ? v.sc.join('-') : v.md ?? ''].join('|');
  (groups.get(key) || groups.set(key, []).get(key)).push(v);
}
for (const g of groups.values()) {
  if (g.length < 2) continue;
  g.sort((p, q) => (!!p.b - !!q.b) || ((p.e === 0) - (q.e === 0)) || ((prio.get(p.ch) ?? 99) - (prio.get(q.ch) ?? 99)));
  for (const v of g.slice(1)) v.x = 1;
}
await writeFile(
  dataPath,
  JSON.stringify({ updated: new Date().toISOString(), videos }),
);
await writeFile(join(ROOT, 'competitions.json'), JSON.stringify(config.competitions));
console.log(`Total: ${videos.length} resúmenes (${added} nuevos), ${videos.filter((v) => v.b).length} bloqueados, ${videos.filter((v) => v.x).length} duplicados ocultos en ${COUNTRY}.`);
if (failures === config.sources.length) process.exit(1);
