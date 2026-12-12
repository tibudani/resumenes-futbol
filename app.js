// Resúmenes de fútbol — frontend estático. Lee videos.json y competitions.json.
(() => {
  'use strict';

  const PAGE = 24;
  const $ = (id) => document.getElementById(id);
  const els = {
    q: $('q'), comp: $('comp'), season: $('season'), team: $('team'), md: $('md'),
    order: $('order'), nospoil: $('nospoil'), reset: $('reset'), grid: $('grid'), count: $('count'),
    more: $('more'), empty: $('empty'), updated: $('updated'),
    modal: $('modal'), player: $('player'), close: $('close'),
    mTitle: $('m-title'), mMeta: $('m-meta'), mYt: $('m-yt'),
  };

  let videos = [];
  let comps = {};
  let shown = PAGE;
  let filtered = [];
  let lastFocus = null;

  const strip = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const fmtDate = (iso) =>
    new Date(iso).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ───── estado en la URL (se puede compartir una búsqueda) ─────
  function readHash() {
    const p = new URLSearchParams(location.hash.slice(1));
    els.q.value = p.get('q') || '';
    els.order.value = p.get('o') || 'new';
    if (p.has('n')) els.nospoil.checked = p.get('n') === '1';
    return { comp: p.get('c') || '', season: p.get('s') || '', team: p.get('t') || '', md: p.get('j') || '' };
  }
  function writeHash() {
    const p = new URLSearchParams();
    if (els.q.value) p.set('q', els.q.value);
    if (els.comp.value) p.set('c', els.comp.value);
    if (els.season.value) p.set('s', els.season.value);
    if (els.team.value) p.set('t', els.team.value);
    if (els.md.value) p.set('j', els.md.value);
    if (els.order.value !== 'new') p.set('o', els.order.value);
    if (els.nospoil.checked) p.set('n', '1');
    const h = p.toString();
    history.replaceState(null, '', h ? '#' + h : location.pathname + location.search);
  }

  // ───── desplegables en cascada ─────
  function fill(select, items, allLabel, current) {
    const opts = [`<option value="">${esc(allLabel)}</option>`].concat(
      items.map(([v, label]) => `<option value="${esc(v)}">${esc(label)}</option>`),
    );
    select.innerHTML = opts.join('');
    select.value = items.some(([v]) => v === current) ? current : '';
  }

  function buildSelects(keep) {
    // Competiciones presentes en los datos
    const compIds = [...new Set(videos.map((v) => v.c))].sort((a, b) => (comps[a]?.order ?? 99) - (comps[b]?.order ?? 99));
    fill(els.comp, compIds.map((id) => [id, `${comps[id]?.flag || ''} ${comps[id]?.name || id}`.trim()]), 'Todas', keep.comp);

    const byComp = videos.filter((v) => !els.comp.value || v.c === els.comp.value);
    const seasons = [...new Set(byComp.map((v) => v.s))].sort().reverse();
    fill(els.season, seasons.map((s) => [s, s]), 'Todas', keep.season);

    const bySeason = byComp.filter((v) => !els.season.value || v.s === els.season.value);
    const teamNames = [...new Set(bySeason.flatMap((v) => [v.h, v.a]).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
    fill(els.team, teamNames.map((t) => [t, t]), 'Todos', keep.team);

    const byTeam = bySeason.filter((v) => !els.team.value || v.h === els.team.value || v.a === els.team.value);
    const mds = [...new Set(byTeam.map((v) => v.md).filter((m) => m != null))].sort((a, b) => a - b);
    fill(els.md, mds.map((m) => [String(m), `Jornada ${m}`]), 'Todas', keep.md);
  }

  // ───── filtrado y pintado ─────
  function apply(resetPage = true) {
    const terms = strip(els.q.value).split(/\s+/).filter(Boolean);
    const comp = els.comp.value, season = els.season.value, team = els.team.value, md = els.md.value;
    filtered = videos.filter((v) => {
      if (comp && v.c !== comp) return false;
      if (season && v.s !== season) return false;
      if (team && v.h !== team && v.a !== team) return false;
      if (md && String(v.md) !== md) return false;
      if (terms.length) {
        const hay = strip(`${v.h} ${v.a} ${v.t} ${comps[v.c]?.name || ''} ${v.s} ${v.md ? 'jornada ' + v.md : ''} ${v.ch}`);
        if (!terms.every((t) => hay.includes(t))) return false;
      }
      return true;
    });
    if (els.order.value === 'old') filtered = filtered.slice().reverse();
    if (resetPage) shown = PAGE;
    render();
    writeHash();
  }

  function card(v) {
    const c = comps[v.c];
    const hide = els.nospoil.checked;
    const sc = hide ? null : v.sc;
    const score = sc ? `${sc[0]} – ${sc[1]}` : 'vs';
    return `<button class="card" type="button" data-id="${v.id}" aria-label="Ver resumen: ${esc(v.h && v.a ? v.h + ' contra ' + v.a : v.t)}">
      <div class="thumb${hide ? ' hidden' : ''}">
        ${hide ? '<span aria-hidden="true">⚽</span>' : `<img loading="lazy" decoding="async" alt="" src="https://i.ytimg.com/vi/${v.id}/mqdefault.jpg">`}
        <div class="play"><i aria-hidden="true">▶</i></div>
      </div>
      <div class="body">
        ${v.h && v.a ? `<div class="match"><span class="h">${esc(v.h)}</span><span class="score${sc ? '' : ' none'}">${score}</span><span class="a">${esc(v.a)}</span></div>` : `<div class="match"><span class="h">${esc(hide ? 'Resumen del partido' : v.t)}</span></div>`}
        <div class="meta">
          <span class="chip comp">${esc(c ? c.flag + ' ' + c.name : v.c)}</span>
          <span class="chip">${esc(v.s)}</span>
          ${v.md ? `<span class="chip">J${v.md}</span>` : ''}
          <span class="chip">${fmtDate(v.d)}</span>
          ${v.e === 0 ? '<span class="chip">YouTube ↗</span>' : ''}
        </div>
      </div>
    </button>`;
  }

  function render() {
    const n = filtered.length;
    els.count.textContent = n ? `${n.toLocaleString('es-ES')} ${n === 1 ? 'resumen' : 'resúmenes'}` : '';
    els.grid.innerHTML = filtered.slice(0, shown).map(card).join('');
    els.more.hidden = n <= shown;
    els.empty.hidden = n > 0;
    if (!n) els.empty.textContent = videos.length ? 'No hay resúmenes con esos filtros.' : 'Todavía no hay datos. Ejecuta el actualizador (node scripts/update.mjs).';
  }

  // ───── reproductor ─────
  function openVideo(id) {
    const v = videos.find((x) => x.id === id);
    if (!v) return;
    if (v.e === 0) { window.open(`https://www.youtube.com/watch?v=${id}`, '_blank', 'noopener'); return; }
    lastFocus = document.activeElement;
    els.player.innerHTML = `<iframe src="https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0" title="${esc(v.t)}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
    els.mTitle.textContent = v.h && v.a ? `${v.h}${v.sc && !els.nospoil.checked ? ` ${v.sc[0]}–${v.sc[1]} ` : ' vs '}${v.a}` : els.nospoil.checked ? 'Resumen del partido' : v.t;
    els.mMeta.textContent = `${comps[v.c]?.name || v.c} · ${v.s}${v.md ? ' · Jornada ' + v.md : ''} · ${fmtDate(v.d)} · ${v.ch}`;
    els.mYt.href = `https://www.youtube.com/watch?v=${id}`;
    els.modal.hidden = false;
    document.body.style.overflow = 'hidden';
    els.close.focus();
  }
  function closeVideo() {
    els.modal.hidden = true;
    els.player.innerHTML = '';
    document.body.style.overflow = '';
    if (lastFocus) lastFocus.focus();
  }

  // ───── eventos ─────
  let t;
  els.q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => apply(), 150); });
  els.order.addEventListener('change', () => apply());
  els.nospoil.addEventListener('change', () => {
    try { localStorage.setItem('nospoil', els.nospoil.checked ? '1' : '0'); } catch {}
    apply(false);
  });
  for (const sel of ['comp', 'season', 'team', 'md']) {
    els[sel].addEventListener('change', () => {
      // al cambiar un filtro se reajustan los de debajo, conservando lo que siga siendo válido
      buildSelects({ comp: els.comp.value, season: els.season.value, team: els.team.value, md: els.md.value });
      apply();
    });
  }
  els.reset.addEventListener('click', () => {
    els.q.value = ''; els.order.value = 'new';
    buildSelects({ comp: '', season: '', team: '', md: '' });
    apply();
  });
  els.more.addEventListener('click', () => { shown += PAGE; render(); });
  els.grid.addEventListener('click', (e) => {
    const c = e.target.closest('.card');
    if (c) openVideo(c.dataset.id);
  });
  els.close.addEventListener('click', closeVideo);
  els.modal.addEventListener('click', (e) => { if (e.target === els.modal) closeVideo(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !els.modal.hidden) closeVideo(); });

  // ───── arranque ─────
  async function init() {
    try {
      const [v, c] = await Promise.all([
        fetch('videos.json', { cache: 'no-cache' }).then((r) => r.json()),
        fetch('competitions.json', { cache: 'no-cache' }).then((r) => r.json()),
      ]);
      videos = (v.videos || []).filter((x) => !x.b && !x.x); // oculta bloqueados en tu país y duplicados
      comps = c || {};
      els.updated.textContent = v.updated
        ? `${videos.length.toLocaleString('es-ES')} resúmenes · actualizado el ${new Date(v.updated).toLocaleString('es-ES', { dateStyle: 'long', timeStyle: 'short' })}`
        : '';
    } catch (e) {
      els.updated.textContent = 'No se han podido cargar los datos.';
    }
    try { els.nospoil.checked = localStorage.getItem('nospoil') === '1'; } catch {}
    const keep = readHash();
    buildSelects(keep);
    // si el hash traía valores en cascada, restablécelos tras construir cada nivel
    els.team.value = keep.team && [...els.team.options].some((o) => o.value === keep.team) ? keep.team : '';
    apply();
  }
  init();
})();
