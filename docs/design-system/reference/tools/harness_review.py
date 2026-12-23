# The apply / update review (docs/plans/harnesses.md sections 6.3 and 10.3): three steps like a pull request.
# 1 Qué cambia: the plan as a diff per file, drawn as DiffView draws it (Reading by default), with each file's
#   ownership mode. 2 Qué se ejecuta y qué toca: every executable or sensitive item with its own switch, nothing
#   preselected, no "accept all". 3 Rama y confirmar: branch, commit message, and the one primary action.
import json
from harness_common import *
from common import desktop, mobile, pcrumb, ico

# path, mode, status letter, +, −, executable?, note
FILES = [
  ('AGENTS.md', 'section', 'M', 3, 1, False, 'Bloque <span class="mono">public/tanstack-start#instructions</span>. El resto del archivo es tuyo y no se lee.'),
  ('.github/workflows/web.yml', 'owned', 'M', 9, 0, True, 'Flujo de CI: corre en cada push y pull request.'),
  ('apps/web/.claude/settings.json', 'keys', 'M', 5, 1, True, 'Solo la clave <span class="mono">/hooks/Stop</span>. Tus permisos no se tocan.'),
  ('apps/web/.claude/hooks/typecheck.sh', 'owned', 'A', 7, 0, True, 'Script del hook: se ejecuta al final de cada turno de Claude Code.'),
  ('apps/web/package.json', 'keys', 'M', 3, 2, True, 'Claves <span class="mono">/scripts/test:e2e</span> y <span class="mono">/devDependencies</span>.'),
  ('apps/web/.harnessed/tanstack-start/biome.json', 'extends', 'M', 2, 1, False, 'La base del arnés. Tu <span class="mono">apps/web/biome.json</span> la extiende y no se toca.'),
  ('apps/web/e2e/smoke.spec.ts', 'seed', 'A', 6, 0, False, 'Se escribe porque no existe. Desde ahí es tuyo: las actualizaciones no lo tocan.'),
]

# Rows: [kind, number, code, old-code-or-removed-count, changed-phrase]. kind: ctx, add, mod, fold, seam
DIFFS = {
 'AGENTS.md': [
  ['ctx', 38, '## Web (apps/web)'],
  ['ctx', 39, ''],
  ['ctx', 40, '<!-- harnessed:begin public/tanstack-start#instructions -->'],
  ['ctx', 41, '- Routes live in `src/routes/`; the file name is the URL. Never edit `routeTree.gen.ts`.'],
  ['mod', 42, '- Server functions go in `src/server/` and validate their input with `zod`.', '- Server functions go in `src/server/`.', ' and validate their input with `zod`'],
  ['add', 43, '- Before you stop, `pnpm --filter @tienda/web typecheck` must pass: a hook checks it.'],
  ['add', 44, '- End-to-end tests live in `e2e/` and run with `pnpm --filter @tienda/web test:e2e`.'],
  ['ctx', 45, '<!-- harnessed:end public/tanstack-start#instructions -->'],
  ['ctx', 46, ''],
  ['ctx', 47, '## API (apps/api)'],
 ],
 '.github/workflows/web.yml': [
  ['ctx', 1, 'name: web'],
  ['ctx', 2, 'on: [push, pull_request]'],
  ['ctx', 3, 'permissions:'],
  ['ctx', 4, '  contents: read'],
  ['fold', 14, 'jobs.check'],
  ['ctx', 19, '      - run: pnpm --filter @tienda/web test'],
  ['add', 20, ''],
  ['add', 21, '  e2e:'],
  ['add', 22, '    runs-on: ubuntu-24.04'],
  ['add', 23, '    steps:'],
  ['add', 24, '      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2'],
  ['add', 25, '      - uses: pnpm/action-setup@a7487c7e89a18df4991f7f222e4898a00d66ddda # v4.1.0'],
  ['add', 26, '      - run: pnpm install --frozen-lockfile'],
  ['add', 27, '      - run: pnpm --filter @tienda/web exec playwright install --with-deps chromium'],
  ['add', 28, '      - run: pnpm --filter @tienda/web test:e2e'],
 ],
 'apps/web/.claude/settings.json': [
  ['ctx', 1, '{'],
  ['ctx', 2, '  "permissions": {'],
  ['ctx', 3, '    "deny": ["Read(./.env)", "Read(./.env.*)"]'],
  ['mod', 4, '  },', '  }', ','],
  ['add', 5, '  "hooks": {'],
  ['add', 6, '    "Stop": [{ "hooks": [{ "type": "command", "command": ".claude/hooks/typecheck.sh" }] }]'],
  ['add', 7, '  }'],
  ['ctx', 8, '}'],
 ],
 'apps/web/.claude/hooks/typecheck.sh': [
  ['add', 1, '#!/usr/bin/env bash'],
  ['add', 2, '# Blocks the end of a turn while the web app does not type-check.'],
  ['add', 3, 'set -euo pipefail'],
  ['add', 4, 'if ! out=$(pnpm --filter @tienda/web exec tsc --noEmit 2>&1); then'],
  ['add', 5, '  echo "$out" | tail -n 20 >&2'],
  ['add', 6, '  exit 2'],
  ['add', 7, 'fi'],
 ],
 'apps/web/package.json': [
  ['ctx', 5, '  "scripts": {'],
  ['ctx', 6, '    "dev": "vite dev",'],
  ['ctx', 7, '    "typecheck": "tsc --noEmit",'],
  ['mod', 8, '    "test": "vitest run",', '    "test": "vitest run"', ','],
  ['add', 9, '    "test:e2e": "playwright test"'],
  ['ctx', 10, '  },'],
  ['ctx', 11, '  "devDependencies": {'],
  ['mod', 12, '    "@biomejs/biome": "2.3.8",', '    "@biomejs/biome": "2.3.4",', '2.3.8'],
  ['add', 13, '    "@playwright/test": "1.49.1",'],
  ['ctx', 14, '    "typescript": "5.9.3",'],
  ['ctx', 15, '    "vitest": "3.2.1"'],
 ],
 'apps/web/.harnessed/tanstack-start/biome.json': [
  ['ctx', 1, '{'],
  ['mod', 2, '  "$schema": "https://biomejs.dev/schemas/2.3.8/schema.json",', '  "$schema": "https://biomejs.dev/schemas/2.3.4/schema.json",', '2.3.8'],
  ['ctx', 3, '  "linter": {'],
  ['ctx', 4, '    "rules": {'],
  ['add', 5, '      "nursery": { "noFloatingPromises": "error" },'],
  ['ctx', 6, '      "correctness": { "noUnusedImports": "error" }'],
  ['ctx', 7, '    }'],
  ['ctx', 8, '  }'],
  ['ctx', 9, '}'],
 ],
 'apps/web/e2e/smoke.spec.ts': [
  ['add', 1, "import { expect, test } from '@playwright/test';"],
  ['add', 2, ''],
  ['add', 3, "test('home renders', async ({ page }) => {"],
  ['add', 4, "  await page.goto('/');"],
  ['add', 5, "  await expect(page.getByRole('main')).toBeVisible();"],
  ['add', 6, '});'],
 ],
}

# The executable and sensitive items, grouped by where they act (permissions.json, section 6.1)
ITEMS = [
 ('En tu máquina y en los chats', [
  dict(id='hook-stop', icon='bolt', kind='Hook de Claude Code', tag='Nuevo', title='Comprobar tipos antes de terminar cada turno',
       what='Al final de cada turno de Claude Code en <span class="mono">apps/web</span> ejecuta <span class="mono">tsc</span>; si falla, el turno no termina y el agente ve los errores. También en los chats y orquestaciones de Claudio, que no piden confianza a la carpeta.',
       cmd='.claude/hooks/typecheck.sh  →  pnpm --filter @tienda/web exec tsc --noEmit',
       why='Block the end of a turn while tsc fails.', facts=['evento <span class="mono">Stop</span>', 'sin red', 'sha256 <span class="mono">3f9a0c…c21e</span>'],
       no='Si no lo aceptas, no se escribe ni el hook ni su script.', yes='Se escriben el hook y su script.'),
  dict(id='postapply-format', icon='term', kind='Script al aplicar', tag='Nuevo', title='Formatear la app con Biome al crear la rama',
       what='Se ejecuta una vez, ahora, en un worktree temporal, sin credenciales y con un límite de 60 s. Su salida aparece aquí antes de que confirmes.',
       cmd='pnpm --filter @tienda/web exec biome format --write .',
       why='Keep the rendered files in the project\'s format.', facts=['una vez', 'sin red', 'sha256 <span class="mono">a41d77…09b3</span>'],
       no='Si no lo aceptas, los archivos quedan como los escribe el arnés.', yes='Se ejecuta una vez al crear la rama.'),
 ]),
 ('En CI', [
  dict(id='ci-web', icon='ci', kind='Flujo de CI', tag='Cambia', title='Añadir un job de e2e a web.yml',
       what='Un job nuevo en <span class="mono">.github/workflows/web.yml</span> que instala Chromium y ejecuta los tests de Playwright en cada push y pull request.',
       cmd='permissions: contents: read\nsecrets: ninguno\nuses: actions/checkout@11bd719… · pnpm/action-setup@a7487c7…',
       why='Run the end-to-end smoke test on every change.', facts=['acciones fijadas por SHA', 'descarga Chromium en CI', 'sha256 <span class="mono">c0e8f2…71aa</span>'],
       no='Si no lo aceptas, web.yml se queda como está.', yes='web.yml gana el job e2e.'),
 ]),
 ('Dependencias y scripts de package.json', [
  dict(id='dep-playwright', icon='package', kind='Dependencia', tag='Nueva', title='Añadir @playwright/test 1.49.1',
       what='Dependencia de desarrollo de <span class="mono">@tienda/web</span>. El lockfile se actualiza sin ejecutar código de las dependencias.',
       cmd='pnpm install --lockfile-only',
       why='Needed by the e2e job and test:e2e.', facts=['red: <span class="mono">registry.npmjs.org</span>', 'versión exacta'],
       no='Si no la aceptas, tampoco se escribe test:e2e ni el job de CI la podrá usar.', yes='Se añade a devDependencies.'),
  dict(id='dep-biome', icon='package', kind='Dependencia', tag='Cambia', title='Subir @biomejs/biome de 2.3.4 a 2.3.8',
       what='Versión de parche. La base de Biome del arnés ya apunta al esquema 2.3.8.',
       cmd='pnpm install --lockfile-only',
       why='Biome 2.3.8 fixes noFloatingPromises false positives.', facts=['red: <span class="mono">registry.npmjs.org</span>', 'versión exacta'],
       no='Si no la aceptas, sigues en 2.3.4.', yes='Se sube a 2.3.8.'),
  dict(id='script-e2e', icon='term', kind='Script de package.json', tag='Nuevo', title='Añadir el script test:e2e',
       what='Lo que ejecutan tú, CI y los agentes para lanzar los tests de extremo a extremo.',
       cmd='"test:e2e": "playwright test"',
       why='One command for the e2e tests.', facts=['necesita <span class="mono">@playwright/test</span>', 'sha256 <span class="mono">5be310…d4c8</span>'],
       no='Si no lo aceptas, no se añade el script.', yes='Se añade a scripts.'),
 ]),
]


def file_map():
  rows = []
  last_dir = None
  for i, (path, m, st, a, d, x, _) in enumerate(FILES):
    dir_, _, name = path.rpartition('/')
    dir_ = dir_ or '(raíz)'
    if dir_ != last_dir:
      rows.append(f'<div class="fdir">{ico("folder", "ico ico-sm")}{dir_}</div>')
      last_dir = dir_
    xm = f'<svg class="ico xmark" viewBox="0 0 24 24" role="img" aria-label="Se ejecuta"><title>Se ejecuta: lo aceptas en el paso 2</title><path d="{P["bolt"]}"></path></svg>' if x else ''
    sc = 'st-a' if st == 'A' else 'st-m'
    cnt = f'<span class="cnt"><span class="a">{"+" + str(a) if a else ""}</span> <span class="d">{"−" + str(d) if d else ""}</span></span>'
    rows.append(f'<a href="#" class="frow{" sel" if i == 0 else ""}" data-file="{i}" title="{path}"><span class="st {sc}">{st}</span><span class="row" style="gap: 6px; min-width: 0"><span class="fname">{name}</span>{xm}</span><span class="row" style="gap: 6px">{mode(m)}{cnt}</span></a>')
  return '\n'.join(rows)


def items_html(mobile=False):
  out = []
  for g, items in ITEMS:
    rows = []
    for it in items:
      facts = ''.join(f'<span>{f}</span>' for f in it['facts'])
      side = f'''<div class="x-side"><button type="button" class="x-accept" role="switch" aria-checked="false" aria-label="Aceptar: {it['title']}"><span class="st"><span class="n">Sin aceptar</span><span class="y">Aceptado</span></span><span class="switch"></span></button>
<span class="x-cons"><span class="n">{it['no']}</span><span class="y">{it['yes']}</span></span></div>'''
      rows.append(f'''<div class="x-item" data-item="{it['id']}">
<span class="x-ico">{ico(it['icon'])}</span>
<div class="x-main">
<span class="x-title">{it['title']}<span class="badge">{it['kind']}</span><span class="badge">{it['tag']}</span></span>
<p class="x-what">{it['what']}</p>
<div class="x-cmd">{it['cmd']}</div>
<p class="x-why"><span class="who">Por qué, según el arnés:</span> {it['why']}</p>
<span class="x-facts">{facts}</span>
</div>
{side}
</div>''')
    out.append(f'<div class="x-group"><div class="x-group-head"><span class="t-label">{g}</span><span class="count">{len(items)}</span></div>{"".join(rows)}</div>')
  return '\n'.join(out)


REVIEW_JS = r'''
var FILES = __FILES__, DIFFS = __DIFFS__;
function esc(s) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
// Muted syntax, as DiffView draws it: strings, numbers, comments, a few keywords. Never green, red or cyan.
var LANG = 'ts';
function hl(s) {
  if (LANG === 'md') { return esc(s).replace(/(&lt;!--.*--&gt;)/, '<span class="sx-com">$1</span>').replace(/(`[^`]*`)/g, '<span class="sx-str">$1</span>').replace(/^(#+ .*)$/, '<span class="sx-kw">$1</span>'); }
  var out = '', re = /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`)|(#[^!].*$|\/\/.*$|<!--.*-->)|\b(import|from|const|await|async|export|if|then|fi|set|echo|exit|uses|run|steps|name|on|permissions|runs-on)\b|\b(\d+(?:\.\d+)*)\b/g, m, i = 0;
  while ((m = re.exec(s))) {
    if (m[3] && LANG !== 'ts' && LANG !== 'sh' && !(LANG === 'yml' && /^(uses|run|steps|name|on|permissions|runs-on)$/.test(m[3]))) continue;
    if (m[2] && LANG === 'json') continue;
    out += esc(s.slice(i, m.index));
    var c = m[1] ? 'sx-str' : m[2] ? 'sx-com' : m[3] ? 'sx-kw' : 'sx-num';
    out += '<span class="' + c + '">' + esc(m[0]) + '</span>';
    i = m.index + m[0].length;
  }
  return out + esc(s.slice(i));
}
function phrase(code, wd) {
  var k = code.lastIndexOf(wd);
  if (!wd || k < 0) return hl(code);
  return hl(code.slice(0, k)) + '<span class="wd">' + hl(wd) + '</span>' + hl(code.slice(k + wd.length));
}
var mode = 'read';
function row(cls, n, html, extra) { return '<div class="dv-row ' + cls + '"><span class="dv-num">' + n + '</span><span class="dv-rail"></span><span class="dv-code">' + (html || ' ') + '</span>' + (extra || '') + '</div>'; }
function urow(cls, o, n, sign, html) { return '<div class="dv-row ' + cls + '"><span class="dv-num">' + o + '</span><span class="dv-num">' + n + '</span><span class="dv-rail"></span><span class="dv-sign">' + sign + '</span><span class="dv-code">' + (html || ' ') + '</span></div>'; }
function render(i) {
  var f = FILES[i], rows = DIFFS[f[0]], h = '';
  LANG = f[0].split('.').pop();
  rows.forEach(function (r, j) {
    var k = r[0];
    if (k === 'fold') { h += '<div class="dv-fold"><svg class="ico ico-sm" viewBox="0 0 24 24"><path d="m7 15 5 5 5-5M7 9l5-5 5 5"></path></svg><span>' + r[1] + ' líneas sin cambios</span><span class="fold-where">· en <span class="where">' + r[2] + '</span></span><button type="button" class="btn btn-ghost">Mostrar</button></div>'; return; }
    if (mode === 'uni') {
      if (k === 'ctx') h += urow('ctx', r[1], r[1], '', hl(r[2]));
      else if (k === 'add') h += urow('add', '', r[1], '+', hl(r[2]));
      else { h += urow('del', r[1], '', '−', phrase(r[3], '')); h += urow('add', '', r[1], '+', phrase(r[2], r[4])); }
      return;
    }
    if (k === 'mod') {
      h += row('mod', r[1], phrase(r[2], r[4]), '<button type="button" class="dv-ghost" data-open="' + j + '" aria-label="Mostrar lo quitado">−1</button>');
      h += '<div class="dv-row del" data-removed="' + j + '" hidden><span class="dv-num"></span><span class="dv-rail"></span><span class="dv-code">' + hl(r[3]) + '</span></div>';
    } else h += row(k, r[1], hl(r[2]));
  });
  var dv = document.getElementById('dv');
  dv.className = 'dv ' + (mode === 'uni' ? 'dv-uni' : 'dv-read');
  dv.innerHTML = h;
  document.getElementById('dv-path').innerHTML = (function (p) { var s = p.lastIndexOf('/'); return '<span class="dir">' + p.slice(0, s + 1) + '</span><span class="name">' + p.slice(s + 1) + '</span>'; })(f[0]);
  document.getElementById('dv-mode').innerHTML = f[7];
  document.getElementById('dv-cnt').innerHTML = '<span class="a">' + (f[3] ? '+' + f[3] : '') + '</span> <span class="d">' + (f[4] ? '−' + f[4] : '') + '</span>';
  document.getElementById('dv-note').innerHTML = f[6];
  document.getElementById('dv-x').hidden = !f[5];
  document.querySelectorAll('.frow').forEach(function (r) { r.classList.toggle('sel', +r.dataset.file === i); });
  cur = i;
}
var cur = 0;
document.addEventListener('click', function (e) {
  var fr = e.target.closest('.frow'); if (fr) { e.preventDefault(); render(+fr.dataset.file); return; }
  var g = e.target.closest('.dv-ghost'); if (g) { var d = document.querySelector('[data-removed="' + g.dataset.open + '"]'); d.hidden = !d.hidden; g.classList.toggle('open', !d.hidden); g.parentElement.parentElement.insertBefore(d, g.parentElement); return; }
  var md = e.target.closest('[data-dvmode]'); if (md) { mode = md.dataset.dvmode; document.querySelectorAll('[data-dvmode]').forEach(function (b) { b.classList.toggle('on', b === md); b.setAttribute('aria-checked', b === md); }); render(cur); return; }
  var st = e.target.closest('[data-step]'); if (st) { go(+st.dataset.step); return; }
  var x = e.target.closest('.x-accept'); if (x) { var it = x.closest('.x-item'); it.classList.toggle('on'); x.querySelector('.switch').classList.toggle('on'); x.setAttribute('aria-checked', it.classList.contains('on')); tally(); return; }
  if (e.target.closest('[data-next]')) { go(Math.min(3, stepNow + 1)); return; }
  if (e.target.closest('[data-prev]')) { go(Math.max(1, stepNow - 1)); return; }
  if (e.target.closest('#create-branch')) { document.getElementById('confirm').hidden = true; document.getElementById('created').hidden = false; }
});
function tally() {
  var all = document.querySelectorAll('.x-item').length, on = document.querySelectorAll('.x-item.on').length;
  document.querySelectorAll('[data-tally]').forEach(function (t) { t.textContent = on + ' de ' + all; });
  var left = [].slice.call(document.querySelectorAll('.x-item:not(.on) .x-title')).map(function (t) { return t.firstChild.textContent; });
  var l = document.getElementById('left-out');
  if (l) l.innerHTML = left.length ? left.map(function (t) { return '<li>' + t + '</li>'; }).join('') : '<li>Nada: aceptaste todo, uno a uno.</li>';
  var n = document.getElementById('left-n'); if (n) n.textContent = left.length;
}
function go(n) {
  document.querySelectorAll('[data-step]').forEach(function (s) { var k = +s.dataset.step; s.classList.toggle('on', k === n); s.classList.toggle('done', k < n); s.setAttribute('aria-current', k === n ? 'step' : 'false'); });
  document.querySelectorAll('[data-pane]').forEach(function (p) { p.hidden = +p.dataset.pane !== n; });
  document.querySelectorAll('[data-only]').forEach(function (p) { p.hidden = (+p.dataset.only === 3) !== (n === 3); });
  stepNow = n;
}
var stepNow = 1;
var start = +(new URLSearchParams(location.search).get('step') || 1);
if (document.getElementById('dv')) render(0);
tally(); go(start);
'''


def js():
  files = [list(f) + [mode(f[1])] for f in FILES]
  return REVIEW_JS.replace('__FILES__', json.dumps(files, ensure_ascii=False)).replace('__DIFFS__', json.dumps(DIFFS, ensure_ascii=False))


N_ITEMS = sum(len(i) for _, i in ITEMS)

STEPS = f'''<div class="h-steps" role="list" aria-label="Pasos de la revisión">
<button type="button" class="h-step on" data-step="1" role="listitem"><span class="lbl"><span class="n">1</span>Qué cambia<span class="sub">7 archivos</span></span></button>
<button type="button" class="h-step" data-step="2" role="listitem"><span class="lbl"><span class="n">2</span>Qué se ejecuta y qué toca<span class="sub">aceptados <span data-tally>0 de {N_ITEMS}</span></span></span></button>
<button type="button" class="h-step" data-step="3" role="listitem"><span class="lbl"><span class="n">3</span>Rama y confirmar</span></button>
</div>'''


def header():
  return f'''<header class="col" style="flex-shrink: 0; gap: 14px; padding: 14px 32px 16px 20px; border-bottom: 1px solid var(--line)">
<div class="row" style="gap: 12px; align-items: flex-start">
<a href="DesktopHarness.html" class="btn btn-ghost btn-icon btn-sm" aria-label="Volver a Arneses" style="margin-top: 2px">{ico('left')}</a>
<div class="col grow" style="gap: 4px">
<div class="row" style="gap: 10px; flex-wrap: wrap"><h1 class="t-h1">Actualizar <span class="mono">tanstack-start</span></h1><span class="h-ver" style="font-size: var(--fs-section)">1.4.0 <span class="h-arrow">→</span> 1.5.0</span><span class="trust rev">{ico('shieldok')}Revisado</span></div>
<span class="t-num t-xs fg-3">en <span class="mono">apps/web</span> de tienda · desde <span class="mono">yeyo11/harnessed-library@9c1e4b7</span> · 7 archivos <span class="cnt"><span class="a">+35</span> <span class="d">−5</span></span> · nada se escribe en tu copia de trabajo: todo va a una rama nueva</span>
</div>
</div>
<div style="padding-left: 42px">{STEPS}</div>
</header>'''


def pane1():
  return f'''<div class="h-pane row" data-pane="1" style="flex: 1 1 auto; min-height: 0; align-items: stretch; gap: 0">
<aside class="col" style="width: 340px; flex-shrink: 0; gap: 0; border-right: 1px solid var(--line); background: var(--bg-1)" aria-label="Archivos del plan">
<div class="row" style="height: 46px; padding: 0 12px 0 18px; gap: 8px; border-bottom: 1px solid var(--line)"><span class="t-label">Archivos</span><span class="count">7</span><span class="grow"></span><span class="row t-xs fg-3" style="gap: 5px">{ico('bolt', 'ico ico-sm')}4 se ejecutan</span></div>
<nav class="fmap grow" style="padding: 6px 0; overflow: hidden">
{file_map()}
</nav>
<div class="col" style="gap: 6px; padding: 12px 18px 14px; border-top: 1px solid var(--line)">
<span class="t-xs fg-3" style="line-height: 1.5"><span class="mono">AGENTS.md</span> pasa de 142 a 144 líneas; el límite recomendado son 200.</span>
<span class="t-xs fg-3">También se actualiza <span class="mono">harnessed.lock.json</span>.</span>
</div>
</aside>
<section class="col grow" style="gap: 0; min-width: 0" aria-label="Diferencia del archivo">
<div class="dv-head">
<span class="path" id="dv-path"></span><span id="dv-mode"></span><span class="grow"></span>
<span class="cnt" id="dv-cnt"></span>
<span style="width: 1px; height: 20px; background: var(--line-2); margin: 0 4px"></span>
<div class="seg" role="radiogroup" aria-label="Cómo comparar" style="padding: 2px"><button type="button" role="radio" aria-checked="true" class="on" data-dvmode="read" style="height: 26px">Lectura</button><button type="button" role="radio" aria-checked="false" data-dvmode="uni" style="height: 26px">Unificado</button></div>
</div>
<div class="row" style="gap: 10px; padding: 10px 18px; border-bottom: 1px solid var(--line); background: var(--bg-1)"><span class="t-xs fg-2 grow" id="dv-note"></span><span class="row t-xs fg-2" id="dv-x" style="gap: 6px; white-space: nowrap">{ico('bolt', 'ico ico-sm')}Se ejecuta: lo aceptas en el paso 2</span></div>
<div style="flex: 1 1 auto; min-height: 0; overflow: auto; padding: 10px 0 24px; background: var(--bg)"><div id="dv" class="dv dv-read"></div></div>
<div class="row" style="gap: 10px; padding: 12px 18px; border-top: 1px solid var(--line); background: var(--bg-1)"><span class="t-xs fg-3 grow">Lo quitado se pliega en la píldora del raíl: púlsala para verlo.</span><button type="button" class="btn" data-step="2">Siguiente: qué se ejecuta{ico('right', 'ico ico-sm')}</button></div>
</section>
</div>'''


def pane2():
  return f'''<div class="h-pane" data-pane="2" style="flex: 1 1 auto; min-height: 0; overflow-y: auto; scrollbar-gutter: stable" hidden>
<div class="col" style="gap: 22px; padding: 22px 32px 28px; max-width: 980px">
<div class="row" style="gap: 14px; align-items: flex-start">
<div class="col grow" style="gap: 4px"><h2 class="t-h2">Cada cosa que se ejecuta, por separado</h2><span class="t-sm fg-2" style="line-height: 1.5">Nada viene aceptado. Lo que no aceptes no se escribe; el resto de la actualización sigue adelante.</span></div>
<span class="x-tally">Aceptados <b data-tally style="font-weight: var(--fw-strong); color: var(--fg)">0 de {N_ITEMS}</b></span>
</div>
{items_html()}
<div class="row" style="gap: 10px; justify-content: flex-end"><button type="button" class="btn btn-ghost" data-step="1">{ico('left', 'ico ico-sm')}Qué cambia</button><button type="button" class="btn" data-step="3">Siguiente: rama y confirmar{ico('right', 'ico ico-sm')}</button></div>
</div>
</div>'''


def pane3():
  return f'''<div class="h-pane" data-pane="3" style="flex: 1 1 auto; min-height: 0; overflow-y: auto" hidden>
<div style="display: grid; grid-template-columns: minmax(0, 1fr) 360px; gap: 40px; padding: 24px 32px 28px; max-width: 1080px" id="confirm">
<div class="col" style="gap: 20px">
<div class="form-row"><span class="t-label">Rama</span><label class="field mono"><span class="fg-3">{ico('branch')}</span><input value="harness/tanstack-start-1.5.0" aria-label="Rama"></label><span class="form-hint">Sale de <span class="mono">main</span> (<span class="mono">e41b2a0</span>) en un worktree temporal.</span></div>
<div class="form-row"><span class="t-label">Mensaje del commit</span><label class="field field-area mono" style="min-height: 92px"><textarea rows="3" aria-label="Mensaje del commit" style="font-family: var(--mono)">chore(harness): update tanstack-start to 1.5.0 in apps/web

Pinned to yeyo11/harnessed-library@9c1e4b7.</textarea></label></div>
<div class="row" style="gap: 12px; padding-top: 4px"><button type="button" id="create-branch" class="btn btn-primary btn-lg">{ico('branch')}Crear rama</button><button type="button" class="btn btn-ghost btn-lg" data-step="2">Volver</button></div>
<span class="t-xs fg-3" style="line-height: 1.5">Si el plan cambia antes de crear la rama (otra versión, un archivo tocado), Claudio lo recalcula y vuelves a revisarlo. Plan <span class="mono">4c7d19…e01f</span>.</span>
</div>
<aside class="col" style="gap: 16px">
<span class="t-label">Lo que entra en la rama</span>
<div class="col" style="gap: 8px; font-size: var(--fs-small); color: var(--fg-2)">
<span class="row" style="gap: 8px">{ico('file', 'ico ico-sm fg-3')}7 archivos del plan, menos los de lo que no aceptes</span>
<span class="row" style="gap: 8px">{ico('bolt', 'ico ico-sm fg-3')}<span>Aceptados <span data-tally>0 de {N_ITEMS}</span></span></span>
<span class="row" style="gap: 8px">{ico('lock', 'ico ico-sm fg-3')}<span class="mono">harnessed.lock.json</span> fijado a <span class="mono">9c1e4b7</span></span>
</div>
<span class="t-label" style="margin-top: 6px">Se queda fuera (<span id="left-n">{N_ITEMS}</span>)</span>
<ul id="left-out" style="margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 4px; font-size: var(--fs-small); color: var(--fg-2); line-height: 1.45"></ul>
</aside>
</div>
<div id="created" hidden style="padding: 28px 32px; max-width: 760px">
<div class="col" style="gap: 14px">
<div class="row" style="gap: 10px"><span class="badge b-ok">{ico('check', 'ico ico-sm')}Rama creada</span><span class="mono t-sm">harness/tanstack-start-1.5.0</span><span class="t-xs fg-3">1 commit · <span class="mono">b82f0d3</span></span></div>
<span class="t-sm fg-2" style="line-height: 1.5">Tu copia de trabajo sigue en <span class="mono">main</span> sin cambios. El formateo corrió en 4 s y no tocó nada más.</span>
<div class="row" style="gap: 10px"><button type="button" class="btn">{ico('git')}Abrir pull request</button><button type="button" class="btn btn-ghost">Fusionar en main…</button><a href="DesktopHarness.html" class="btn btn-ghost">Volver a Arneses</a></div>
</div>
</div>
</div>'''


def desktop_page():
  main = f'''<main style="flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column">
{header()}
{pane1()}
{pane2()}
{pane3()}
</main>'''
  crumb = pcrumb('tienda', ('Arneses', 'DesktopHarness.html'), ('Actualizar', '#'))
  html = desktop('Revisar arnés', 'projects', crumb, main, project='tienda')
  return finish('DesktopHarnessReview.html', html, js())


def mobile_page():
  inner = f'''<header class="row" style="flex-shrink: 0; padding: 8px 4px; gap: 4px; min-height: 60px">
<a href="MobileHarness.html" class="btn btn-ghost btn-icon btn-lg" aria-label="Volver">{ico('left')}</a>
<span class="col grow" style="gap: 1px; min-width: 0; padding-left: 2px"><h1 class="t-h1">Actualizar arnés</h1><span class="t-num t-xs fg-3 ellipsis"><span class="mono">tanstack-start</span> 1.4.0 → 1.5.0 · <span class="mono">apps/web</span></span></span>
</header>
<div style="padding: 0 16px 10px">{STEPS.replace('<span class="sub">7 archivos</span>', '').replace('Qué se ejecuta y qué toca', 'Qué se ejecuta').replace('Rama y confirmar', 'Confirmar')}</div>
<div class="m-body" style="gap: 12px; overflow-y: auto">
<div class="h-pane col" data-pane="1" style="gap: 10px">
<div class="card" style="overflow: hidden">{''.join(f'<a href="#" class="cell stacked" style="padding: 10px 14px; gap: 4px; color: inherit"><span class="row" style="gap: 8px; min-width: 0"><span class="mono ellipsis grow" style="font-size: var(--fs-small)">{p}</span><span class="cnt"><span class="a">{"+" + str(a) if a else ""}</span> <span class="d">{"−" + str(d) if d else ""}</span></span></span><span class="row" style="gap: 6px">{mode(m)}{"<span class=t-xs style=color:var(--fg-3)>se ejecuta</span>" if x else ""}</span></a>' for p, m, st, a, d, x, _ in FILES)}</div>
</div>
<div class="h-pane col" data-pane="2" style="gap: 14px" hidden>
<span class="t-sm fg-2" style="line-height: 1.5">Nada viene aceptado. Lo que no aceptes no se escribe. Aceptados <b data-tally style="font-weight: var(--fw-strong); color: var(--fg)">0 de {N_ITEMS}</b>.</span>
{items_html(True)}
</div>
<div class="h-pane col" data-pane="3" style="gap: 14px" hidden>
<div id="confirm" class="col" style="gap: 14px">
<div class="form-row"><span class="t-label">Rama</span><label class="field mono"><input value="harness/tanstack-start-1.5.0" aria-label="Rama"></label></div>
<div class="form-row"><span class="t-label">Mensaje del commit</span><label class="field field-area mono"><textarea rows="2" aria-label="Mensaje del commit" style="font-family: var(--mono)">chore(harness): update tanstack-start to 1.5.0 in apps/web</textarea></label></div>
<span class="t-label">Se queda fuera (<span id="left-n">{N_ITEMS}</span>)</span>
<ul id="left-out" style="margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 4px; font-size: var(--fs-small); color: var(--fg-2)"></ul>
</div>
<div id="created" hidden class="col" style="gap: 10px"><span class="badge b-ok" style="align-self: flex-start">{ico('check', 'ico ico-sm')}Rama creada</span><span class="mono t-sm">harness/tanstack-start-1.5.0</span></div>
</div>
</div>
<div class="m-foot"><button type="button" class="btn btn-ghost btn-lg" data-prev style="flex: 0 0 auto">Atrás</button><button type="button" class="btn btn-lg" data-next data-only="1">Siguiente{ico('right', 'ico ico-sm')}</button><button type="button" id="create-branch" class="btn btn-primary btn-lg" data-only="3" hidden>{ico('branch')}Crear rama</button></div>'''
  html = mobile('Revisar arnés', inner)
  extra = MOBILE_CSS_JS
  return finish('MobileHarnessReview.html', html, js() + extra, phone=True)


MOBILE_CSS_JS = r'''
(function () {
  var s = document.createElement('style');
  s.textContent = '.m-screen .x-item { grid-template-columns: minmax(0, 1fr); gap: 10px; padding: 14px; } .m-screen .x-ico { display: none; } .m-screen .x-side { flex-direction: row-reverse; align-items: center; justify-content: space-between; min-width: 0; min-height: 44px; } .m-screen .x-cons { text-align: left; } .m-screen .x-accept { min-height: 44px; } .m-screen .h-step .lbl { font-size: var(--fs-small); } .m-screen .h-step .sub, .m-screen .h-step .n { display: none; } .m-screen .x-accept { white-space: nowrap; }';
  document.head.appendChild(s);
})();
'''


if __name__ == '__main__':
  import sys
  outs = sys.argv[1:]
  write('DesktopHarnessReview.html', desktop_page(), outs)
  write('MobileHarnessReview.html', mobile_page(), outs)
