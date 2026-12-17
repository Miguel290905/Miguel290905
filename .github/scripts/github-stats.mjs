// Genera assets/github-stats.svg: una tarjeta con mis estadísticas de GitHub.
// Se ejecuta en GitHub Actions (ver .github/workflows/profile-3d.yml) con el token del propio
// workflow, así que los números se actualizan solos cada día.
//
// Uso:
//   GITHUB_TOKEN=... USERNAME=Miguel290905 node .github/scripts/github-stats.mjs
//   node .github/scripts/github-stats.mjs --datos datos.json   (prueba sin conexión)
//
// Qué cuenta cada bloque:
// - Contribuciones: las públicas del calendario de GitHub, desde que se creó la cuenta.
// - Rachas: días seguidos con al menos una contribución. Si hoy aún no hay ninguna,
//   la racha actual se cuenta hasta ayer (el día no ha terminado).
// - Commits por hora: mis commits en mis repositorios públicos (no forks), en hora de Madrid.
// - Lenguajes por repositorio: bytes de código de cada lenguaje sumando mis repositorios.
// - Lenguajes por commit: cada commit cuenta para el lenguaje principal de su repositorio.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TZ = 'Europe/Madrid';
const NAME = 'Miguel Ángel González Ortega';
const ROLE = 'Estudiante de DAM';
const OUT = 'assets/github-stats.svg';

/* ---------------- Datos ---------------- */

async function gql(query, variables) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { Authorization: `bearer ${process.env.GITHUB_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (!res.ok || json.errors) throw new Error(JSON.stringify(json.errors || json));
  return json.data;
}

async function fetchData(login) {
  const { user } = await gql(
    `query($login: String!) { user(login: $login) { id createdAt } }`,
    { login }
  );

  // El calendario solo se puede pedir de año en año.
  const days = [];
  const now = new Date();
  let from = new Date(user.createdAt);
  while (from < now) {
    const to = new Date(Math.min(now.getTime(), new Date(from).setUTCFullYear(from.getUTCFullYear() + 1) - 1000));
    const d = await gql(
      `query($login: String!, $from: DateTime!, $to: DateTime!) {
        user(login: $login) { contributionsCollection(from: $from, to: $to) {
          contributionCalendar { weeks { contributionDays { date contributionCount } } } } } }`,
      { login, from: from.toISOString(), to: to.toISOString() }
    );
    for (const w of d.user.contributionsCollection.contributionCalendar.weeks) days.push(...w.contributionDays);
    from = new Date(to.getTime() + 1000);
  }

  const repos = [];
  let cursor = null;
  do {
    const d = await gql(
      `query($login: String!, $cursor: String) { user(login: $login) {
        repositories(first: 50, after: $cursor, ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC) {
          pageInfo { hasNextPage endCursor }
          nodes { name primaryLanguage { name color }
            languages(first: 20, orderBy: { field: SIZE, direction: DESC }) { edges { size node { name color } } } } } } }`,
      { login, cursor }
    );
    const r = d.user.repositories;
    repos.push(...r.nodes);
    cursor = r.pageInfo.hasNextPage ? r.pageInfo.endCursor : null;
  } while (cursor);

  // Mis commits en cada repositorio (rama principal), hasta 1000 por repositorio.
  for (const repo of repos) {
    repo.commits = [];
    let after = null;
    for (let page = 0; page < 10; page++) {
      const d = await gql(
        `query($login: String!, $name: String!, $id: ID!, $after: String) {
          repository(owner: $login, name: $name) { defaultBranchRef { target { ... on Commit {
            history(first: 100, after: $after, author: { id: $id }) {
              pageInfo { hasNextPage endCursor } nodes { authoredDate } } } } } } }`,
        { login, name: repo.name, id: user.id, after }
      );
      const h = d.repository.defaultBranchRef?.target?.history;
      if (!h) break;
      repo.commits.push(...h.nodes.map((n) => n.authoredDate));
      if (!h.pageInfo.hasNextPage) break;
      after = h.pageInfo.endCursor;
    }
  }

  return { createdAt: user.createdAt, days, repos, today: now.toISOString() };
}

/* ---------------- Cálculos ---------------- */

const dayKey = (date) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(date); // AAAA-MM-DD
const fmtDay = (key) =>
  new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short', timeZone: 'UTC' })
    .format(new Date(key + 'T12:00:00Z')).replace('.', '');
const fmtFull = (key) =>
  new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(key + 'T12:00:00Z')).replace('.', '');
const range = (a, b) => (a === b ? fmtDay(a) : `${fmtDay(a)} – ${fmtDay(b)}`);

function streaks(days, todayKey) {
  const list = [...days].filter((d) => d.date <= todayKey).sort((a, b) => a.date.localeCompare(b.date));
  let longest = { len: 0, start: null, end: null };
  let run = { len: 0, start: null, end: null };
  let prev = null;
  for (const d of list) {
    const consecutive = prev && (Date.parse(d.date) - Date.parse(prev)) === 86400000;
    if (d.contributionCount > 0) {
      run = consecutive && run.len ? { len: run.len + 1, start: run.start, end: d.date } : { len: 1, start: d.date, end: d.date };
      if (run.len > longest.len) longest = { ...run };
    } else {
      run = { len: 0, start: null, end: null };
    }
    prev = d.date;
  }
  // Racha actual: la que llega a hoy, o a ayer si hoy aún no hay contribuciones.
  const last = list[list.length - 1];
  let current = { len: 0, start: null, end: null };
  if (last) {
    const yesterday = new Date(Date.parse(todayKey) - 86400000).toISOString().slice(0, 10);
    if (run.len && (run.end === todayKey || run.end === yesterday)) current = run;
    else if (last.date === todayKey && last.contributionCount === 0 && list.length > 1) {
      // hoy a cero: mirar la racha que acabó ayer
      let len = 0, i = list.length - 2, end = list[i].date;
      while (i >= 0 && list[i].contributionCount > 0) { len++; i--; }
      if (len) current = { len, start: list[i + 1].date, end };
    }
  }
  return { current, longest };
}

function hourOf(iso) {
  return +new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: TZ }).format(new Date(iso));
}

function topShares(map, n) {
  const entries = [...map.entries()].filter(([, v]) => v.value > 0).sort((a, b) => b[1].value - a[1].value);
  const total = entries.reduce((s, [, v]) => s + v.value, 0);
  if (!total) return [];
  const top = entries.slice(0, n).map(([name, v]) => ({ name, color: v.color || '#8b93b8', share: v.value / total }));
  // Redondeo que suma 100 (método del resto mayor), contando el resto como "Otros".
  const rest = entries.slice(n).reduce((s, [, v]) => s + v.value, 0) / total;
  const items = rest > 0 ? [...top, { name: 'Otros', color: '#6b7280', share: rest }] : top;
  const raw = items.map((i) => i.share * 100);
  const floor = raw.map(Math.floor);
  let left = 100 - floor.reduce((a, b) => a + b, 0);
  raw.map((r, i) => [r - floor[i], i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => { if (left > 0) { floor[i]++; left--; } });
  return items.map((it, i) => ({ ...it, pct: floor[i] }));
}

export function compute(data) {
  const todayKey = dayKey(new Date(data.today));
  // Los tramos anuales del calendario pueden solaparse en algún día: un valor por fecha.
  const byDate = new Map();
  for (const d of data.days) byDate.set(d.date, Math.max(byDate.get(d.date) || 0, d.contributionCount));
  data = { ...data, days: [...byDate].map(([date, contributionCount]) => ({ date, contributionCount })) };
  const total = data.days.filter((d) => d.date <= todayKey).reduce((s, d) => s + d.contributionCount, 0);
  const { current, longest } = streaks(data.days, todayKey);

  const hours = new Array(24).fill(0);
  const byRepoLang = new Map();
  const byCommitLang = new Map();
  for (const repo of data.repos) {
    for (const iso of repo.commits || []) hours[hourOf(iso)]++;
    for (const e of repo.languages?.edges || []) {
      const cur = byRepoLang.get(e.node.name) || { value: 0, color: e.node.color };
      cur.value += e.size;
      byRepoLang.set(e.node.name, cur);
    }
    const main = repo.primaryLanguage;
    if (main && repo.commits?.length) {
      const cur = byCommitLang.get(main.name) || { value: 0, color: main.color };
      cur.value += repo.commits.length;
      byCommitLang.set(main.name, cur);
    }
  }
  // Horas pico: las 3 horas seguidas con más commits.
  let peak = 0, peakSum = -1;
  for (let h = 0; h <= 21; h++) {
    const s = hours[h] + hours[h + 1] + hours[h + 2];
    // En caso de empate, la franja con más commits en su hora central.
    if (s > peakSum || (s === peakSum && hours[h + 1] > hours[peak + 1])) { peakSum = s; peak = h; }
  }
  return {
    since: fmtFull(dayKey(new Date(data.createdAt))),
    total, current, longest, hours, peak: peakSum > 0 ? peak : -1,
    commits: hours.reduce((a, b) => a + b, 0),
    langRepo: topShares(byRepoLang, 4),
    langCommit: topShares(byCommitLang, 4),
  };
}

/* ---------------- Dibujo ---------------- */

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const num = (n) => new Intl.NumberFormat('es-ES').format(n);

function niceMax(v) {
  if (v <= 4) return 4;
  const step = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 4, 5, 10]) if (m * step >= v) return m * step;
  return 10 * step;
}

function donut(cx, cy, items, delayBase) {
  const r = 62, sw = 30, C = 2 * Math.PI * r;
  if (!items.length) {
    return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#2a3150" stroke-width="${sw}"/>
      <text x="${cx}" y="${cy + 5}" class="muted" font-size="14" text-anchor="middle">Sin datos</text>`;
  }
  let acc = 0;
  const gap = items.length > 1 ? 3 : 0;
  const segs = items.map((it, i) => {
    const len = (it.pct / 100) * C;
    const seg = `<circle class="seg" style="animation-delay:${(delayBase + i * 0.12).toFixed(2)}s" cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${esc(it.color)}" stroke-width="${sw}"
      stroke-dasharray="${Math.max(0, len - gap).toFixed(2)} ${(C - Math.max(0, len - gap)).toFixed(2)}" stroke-dashoffset="${(-acc).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})"/>`;
    acc += len;
    return seg;
  }).join('\n');
  const top = items[0];
  return `${segs}
    <text x="${cx}" y="${cy + 4}" class="big" font-size="28" text-anchor="middle">${top.pct}%</text>
    <text x="${cx}" y="${cy + 26}" class="muted" font-size="13" text-anchor="middle">${esc(top.name)}</text>`;
}

function legend(x, y, items) {
  if (!items.length) return `<text x="${x}" y="${y + 6}" class="muted" font-size="14">Todavía no hay datos.</text>`;
  return items.map((it, i) => `
    <circle cx="${x + 5}" cy="${y + i * 31}" r="5" fill="${esc(it.color)}"/>
    <text x="${x + 24}" y="${y + i * 31 + 5}" class="txt" font-size="14">${esc(it.name)}</text>
    <text x="${x + 233}" y="${y + i * 31 + 5}" class="muted num" font-size="14" text-anchor="end">${it.pct}%</text>`).join('');
}

export function render(s) {
  const W = 1200, H = 800;
  // Anillo de la racha actual: lleno si iguala a la más larga.
  const ringR = 58, ringC = 2 * Math.PI * ringR;
  const ringFrac = s.longest.len ? Math.min(1, s.current.len / s.longest.len) : 0;
  const ringAng = -Math.PI / 2 + ringFrac * 2 * Math.PI;
  const dotX = 472 + ringR * Math.cos(ringAng), dotY = 191 + ringR * Math.sin(ringAng);
  const currentNote = !s.current.len
    ? 'Hoy es buen día para empezar otra'
    : s.current.len >= s.longest.len ? 'Igual a mi racha más larga' : `Mi récord: ${s.longest.len} días`;

  // Barras por hora
  const max = niceMax(Math.max(1, ...s.hours));
  const x0 = 100, x1 = 1130, base = 472, hMax = 92;
  const slot = (x1 - x0) / 24, bw = 25;
  const bars = s.hours.map((v, h) => {
    const bh = v ? Math.max(3, (v / max) * hMax) : 0;
    const x = x0 + h * slot + (slot - bw) / 2;
    const hot = s.peak >= 0 && h >= s.peak && h < s.peak + 3;
    return bh ? `<rect class="bar" style="animation-delay:${(0.3 + h * 0.03).toFixed(2)}s" x="${x.toFixed(1)}" y="${(base - bh).toFixed(1)}" width="${bw}" height="${bh.toFixed(1)}" rx="4" fill="url(#${hot ? 'barHot' : 'bar'})"/>` : '';
  }).join('\n');
  const grid = [0, max / 2, max].map((v) => {
    const y = base - (v / max) * hMax;
    return `<line x1="${x0}" x2="${x1}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="#ffffff" stroke-opacity="0.06"/>
      <text x="${x0 - 12}" y="${(y + 4).toFixed(1)}" class="axis" text-anchor="end">${num(v)}</text>`;
  }).join('');
  const hourLabels = [0, 3, 6, 9, 12, 15, 18, 21, 23].map((h) =>
    `<text x="${(x0 + h * slot + slot / 2).toFixed(1)}" y="${base + 22}" class="axis" text-anchor="middle">${String(h).padStart(2, '0')}</text>`).join('');
  const peakBox = s.peak >= 0
    ? `<rect x="${(x0 + s.peak * slot + 2).toFixed(1)}" y="${base - hMax - 34}" width="${(slot * 3 - 4).toFixed(1)}" height="${hMax + 34}" rx="8" fill="#5eead4" fill-opacity="0.07"/>
       <text x="${(x0 + s.peak * slot + slot * 1.5).toFixed(1)}" y="${base - hMax - 15}" class="accent" font-size="12" text-anchor="middle" font-weight="600">Horas pico</text>`
    : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="t d">
<title id="t">Estadísticas de GitHub de ${esc(NAME)}</title>
<desc id="d">${num(s.total)} contribuciones desde ${esc(s.since)}. Racha actual: ${s.current.len} días. Racha más larga: ${s.longest.len} días. ${num(s.commits)} commits en repositorios públicos.</desc>
<defs>
  <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#1b1640"/><stop offset="0.45" stop-color="#0f1426"/><stop offset="1" stop-color="#0d2236"/>
  </linearGradient>
  <radialGradient id="glow" cx="0.15" cy="0" r="0.6"><stop offset="0" stop-color="#7c5cff" stop-opacity="0.25"/><stop offset="1" stop-color="#7c5cff" stop-opacity="0"/></radialGradient>
  <pattern id="dots" width="22" height="22" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" fill="#ffffff" fill-opacity="0.035"/></pattern>
  <linearGradient id="ring" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#a78bfa"/><stop offset="1" stop-color="#5eead4"/></linearGradient>
  <linearGradient id="bar" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8b8cf8"/><stop offset="1" stop-color="#4f46e5"/></linearGradient>
  <linearGradient id="barHot" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5eead4"/><stop offset="1" stop-color="#6366f1"/></linearGradient>
  <linearGradient id="hl" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7c5cff" stop-opacity="0.18"/><stop offset="1" stop-color="#5eead4" stop-opacity="0.08"/></linearGradient>
</defs>
<style>
  text { font-family: 'Segoe UI Variable Display', 'Segoe UI', 'SF Pro Display', Inter, system-ui, -apple-system, Roboto, 'Helvetica Neue', Arial, sans-serif; }
  .title { fill: #eef0ff; font-weight: 700; }
  .big { fill: #eef0ff; font-weight: 800; letter-spacing: -1px; }
  .txt { fill: #d6dbf5; }
  .h { fill: #e6e9fb; font-weight: 600; }
  .muted { fill: #8f97b8; }
  .accent { fill: #5eead4; }
  .axis { fill: #7d86a8; font-size: 12px; }
  .num { font-variant-numeric: tabular-nums; }
  .card { fill: #ffffff; fill-opacity: 0.035; stroke: #ffffff; stroke-opacity: 0.08; }
  .in { animation: in .7s cubic-bezier(.2,.7,.2,1) both; }
  .bar { transform-box: fill-box; transform-origin: bottom; animation: grow .8s cubic-bezier(.2,.7,.2,1) both; }
  .seg { animation: fade .6s ease-out both; }
  .ring { animation: draw 1.4s cubic-bezier(.3,.7,.2,1) .3s both; }
  @keyframes in { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
  @keyframes grow { from { transform: scaleY(0); } to { transform: scaleY(1); } }
  @keyframes fade { from { opacity: 0; } to { opacity: 1; } }
  @keyframes draw { from { stroke-dashoffset: ${ringC.toFixed(2)}; } }
  @media (prefers-reduced-motion: reduce) { .in, .bar, .seg, .ring { animation: none; } }
</style>

<rect width="${W}" height="${H}" rx="28" fill="url(#bg)"/>
<rect width="${W}" height="${H}" rx="28" fill="url(#glow)"/>
<rect width="${W}" height="${H}" rx="28" fill="url(#dots)"/>

<text x="40" y="54" class="title" font-size="26">Estadísticas de GitHub</text>
<text x="40" y="80" class="muted" font-size="14">${esc(NAME)} · ${esc(ROLE)}</text>

<g class="in" style="animation-delay:.05s">
  <rect class="card" x="40" y="96" width="300" height="190" rx="18"/>
  <text x="68" y="138" class="muted" font-size="15">Contribuciones totales</text>
  <text x="68" y="220" class="big num" font-size="72">${num(s.total)}</text>
  <text x="68" y="260" class="accent" font-size="13" font-weight="600">Desde el ${esc(s.since)}</text>
</g>

<g class="in" style="animation-delay:.15s">
  <rect x="360" y="96" width="480" height="190" rx="18" fill="url(#hl)" stroke="#a78bfa" stroke-opacity="0.35"/>
  <circle cx="472" cy="191" r="${ringR}" fill="none" stroke="#ffffff" stroke-opacity="0.08" stroke-width="12"/>
  ${ringFrac > 0 ? `<circle class="ring" cx="472" cy="191" r="${ringR}" fill="none" stroke="url(#ring)" stroke-width="12" stroke-linecap="round"
    stroke-dasharray="${(ringFrac * ringC).toFixed(2)} ${ringC.toFixed(2)}" transform="rotate(-90 472 191)"/>` : ''}
  ${ringFrac > 0 ? `<circle cx="${dotX.toFixed(1)}" cy="${dotY.toFixed(1)}" r="4" fill="#ffffff"/>` : ''}
  <text x="472" y="203" class="big num" font-size="40" text-anchor="middle">${s.current.len}</text>
  <text x="472" y="226" class="muted" font-size="12" text-anchor="middle">${s.current.len === 1 ? 'día' : 'días'}</text>
  <text x="574" y="174" class="h" font-size="20">Racha actual</text>
  <text x="574" y="200" class="accent" font-size="13" font-weight="600">${s.current.len ? esc(range(s.current.start, s.current.end)) : 'Sin racha ahora mismo'}</text>
  <text x="574" y="228" class="muted" font-size="13">${esc(currentNote)}</text>
</g>

<g class="in" style="animation-delay:.25s">
  <rect class="card" x="860" y="96" width="300" height="190" rx="18"/>
  <text x="888" y="138" class="muted" font-size="15">Racha más larga</text>
  <text x="888" y="220" class="big num" font-size="72">${s.longest.len}<tspan class="muted" font-size="22" font-weight="500" letter-spacing="0" dx="12">${s.longest.len === 1 ? 'día' : 'días'}</tspan></text>
  <text x="888" y="260" class="accent" font-size="13" font-weight="600">${s.longest.len ? esc(range(s.longest.start, s.longest.end)) : 'Todavía ninguna'}</text>
</g>

<g class="in" style="animation-delay:.3s">
  <rect class="card" x="40" y="306" width="1120" height="200" rx="18"/>
  <text x="68" y="345" class="h" font-size="18">Commits por hora</text>
  <text x="1132" y="345" class="muted" font-size="13" text-anchor="end">${num(s.commits)} commits · hora de Madrid</text>
  ${peakBox}
  ${grid}
  ${bars}
  ${hourLabels}
</g>

<g class="in" style="animation-delay:.4s">
  <rect class="card" x="40" y="526" width="550" height="250" rx="18"/>
  <text x="68" y="567" class="h" font-size="18">Lenguajes por repositorio</text>
  ${legend(68, 610, s.langRepo)}
  ${donut(450, 668, s.langRepo, 0.6)}
</g>

<g class="in" style="animation-delay:.5s">
  <rect class="card" x="610" y="526" width="550" height="250" rx="18"/>
  <text x="638" y="567" class="h" font-size="18">Lenguajes por commit</text>
  ${legend(638, 610, s.langCommit)}
  ${donut(1020, 668, s.langCommit, 0.7)}
</g>
</svg>
`;
}

/* ---------------- Programa ---------------- */

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const i = process.argv.indexOf('--datos');
  const out = process.argv.includes('--salida') ? process.argv[process.argv.indexOf('--salida') + 1] : OUT;
  const data = i > 0
    ? JSON.parse(fs.readFileSync(process.argv[i + 1], 'utf8'))
    : await fetchData(process.env.USERNAME || 'Miguel290905');
  const stats = compute(data);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, render(stats));
  console.log(`${out}: ${stats.total} contribuciones, racha ${stats.current.len}/${stats.longest.len}, ${stats.commits} commits`);
}
