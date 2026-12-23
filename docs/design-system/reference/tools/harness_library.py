# The harness library (/harnesses) and a harness's detail page (docs/plans/harnesses.md sections 8 and 10.3).
# Library: search and filters at the top right, a grid of cards with the tree the harness adds as the preview.
# Detail: a wide main column (title, one line, Apply and Create project, a "Qué trae / Archivos" switch with the
# command beside it) and a narrow metadata column; quality, what it brings, permissions and trust up front.
from harness_common import *
from common import desktop, mobile, tabbar, ico

# name, version, library, trust, measured, stacks, description, tree [(depth, name, is_dir, executable)]
H = [
 ('tanstack-start', '1.5.0', 'pública', 'rev', True, ['TanStack Start', 'React', 'TypeScript'],
  'App web con rutas por archivo, funciones de servidor, Vitest y Playwright, y un hook que no deja cerrar un turno con tsc en rojo.',
  [(0, 'AGENTS.md', 0, 0), (0, 'CLAUDE.md', 0, 0), (0, '.claude/', 1, 0), (1, 'settings.json', 0, 1), (1, 'hooks/typecheck.sh', 0, 1), (1, 'skills/tanstack-router/', 1, 0), (0, 'biome.json', 0, 0), (0, '.github/workflows/web.yml', 0, 1), (0, 'e2e/smoke.spec.ts', 0, 0)]),
 ('nestjs', '2.1.0', 'pública', 'rev', True, ['NestJS', 'TypeScript'],
  'API con módulos, DTO validados, Jest y migraciones revisadas por un agente antes de cada commit.',
  [(0, 'AGENTS.md', 0, 0), (0, 'CLAUDE.md', 0, 0), (0, '.claude/', 1, 0), (1, 'agents/migration-reviewer.md', 0, 0), (1, 'settings.json', 0, 1), (0, 'biome.json', 0, 0), (0, 'jest.config.ts', 0, 0), (0, '.github/workflows/api.yml', 0, 1)]),
 ('monorepo-pnpm', '1.2.0', 'pública', 'rev', True, ['pnpm', 'TypeScript'],
  'La raíz de un monorepo pnpm: checks comunes, CI por paquete afectado y release-please con un changelog por paquete.',
  [(0, 'AGENTS.md', 0, 0), (0, 'CLAUDE.md', 0, 0), (0, 'biome.json', 0, 0), (0, 'release-please-config.json', 0, 0), (0, '.release-please-manifest.json', 0, 0), (0, '.github/workflows/', 1, 0), (1, 'ci.yml', 0, 1), (1, 'release.yml', 0, 1)]),
 ('react-vite', '1.3.0', 'pública', 'rev', False, ['React', 'Vite', 'TypeScript'],
  'Librería de componentes con Vite, Vitest y Testing Library; una skill para escribir historias accesibles.',
  [(0, 'AGENTS.md', 0, 0), (0, '.claude/', 1, 0), (1, 'skills/a11y-stories/', 1, 0), (0, 'biome.json', 0, 0), (0, 'vitest.config.ts', 0, 0), (0, '.github/workflows/ui.yml', 0, 1)]),
 ('typescript-lib', '1.1.0', 'pública', 'rev', False, ['TypeScript'],
  'Paquete TypeScript sin framework: exports dobles, tsc estricto y un check de la API pública antes de publicar.',
  [(0, 'AGENTS.md', 0, 0), (0, 'tsconfig.json', 0, 0), (0, 'biome.json', 0, 0), (0, 'api-extractor.json', 0, 0), (0, '.github/workflows/lib.yml', 0, 1)]),
 ('nextjs-app', '2.0.0', 'pública', 'rev', True, ['Next.js', 'React', 'TypeScript'],
  'App Router con Server Actions, Playwright y reglas para no mezclar código de cliente y de servidor.',
  [(0, 'AGENTS.md', 0, 0), (0, 'CLAUDE.md', 0, 0), (0, '.claude/', 1, 0), (1, 'rules/server-client.md', 0, 0), (1, 'settings.json', 0, 1), (0, 'biome.json', 0, 0), (0, '.github/workflows/web.yml', 0, 1)]),
 ('rust-cli', '0.9.0', 'pública', 'com', False, ['Rust'],
  'CLI en Rust con clippy pedante, cargo-nextest y cargo-release; un hook que corre cargo check al terminar.',
  [(0, 'AGENTS.md', 0, 0), (0, 'Cargo.toml', 0, 0), (0, 'clippy.toml', 0, 0), (0, '.claude/', 1, 0), (1, 'hooks/cargo-check.sh', 0, 1), (0, '.github/workflows/rust.yml', 0, 1)]),
 ('go-service', '1.0.2', 'pública', 'com', False, ['Go'],
  'Servicio HTTP en Go con golangci-lint, tests con -race y goreleaser para publicar imágenes.',
  [(0, 'AGENTS.md', 0, 0), (0, '.golangci.yml', 0, 0), (0, '.goreleaser.yml', 0, 0), (0, '.github/workflows/go.yml', 0, 1)]),
 ('acme-nestjs', '3.2.0', 'acme', 'rev', False, ['NestJS', 'TypeScript'],
  'El estándar de acme para APIs: el de la biblioteca pública más el registro interno y su auditoría.',
  [(0, 'AGENTS.md', 0, 0), (0, '.npmrc', 0, 0), (0, '.claude/', 1, 0), (1, 'settings.json', 0, 1), (0, '.github/workflows/api.yml', 0, 1)]),
]


def prev(tree):
  out = []
  for d, name, is_dir, x in tree:
    icon = 'folder' if is_dir else 'file'
    xm = f'<svg class="ico x" viewBox="0 0 24 24" role="img" aria-label="Se ejecuta"><path d="{P["bolt"]}"></path></svg>' if x else ''
    out.append(f'<span class="ln{" dir" if is_dir else ""}" style="--d: {d}">{ico(icon)}{name}{xm}</span>')
  return ''.join(out)


def trust(t):
  if t == 'rev':
    return f'<span class="trust rev">{ico("shieldok")}Revisado</span>'
  return f'<span class="trust">{ico("users")}Comunidad</span>'


def card(h, href='DesktopHarnessDetail.html'):
  name, ver, lib, t, measured, stacks, desc, tree = h
  m = '<span>· medido</span>' if measured else ''
  return f'''<a href="{href}" class="lib-card" data-name="{name}" data-lib="{lib}" data-trust="{t}" data-stacks="{'|'.join(stacks)}" data-desc="{desc}">
<div class="lib-prev" aria-label="Archivos que añade">{prev(tree)}</div>
<div class="lib-body">
<span class="lib-name"><span class="mono">{name}</span><span class="h-ver">{ver}</span></span>
<p class="lib-desc">{desc}</p>
<span class="lib-foot">{trust(t)}{m}<span>· {lib}</span><span class="grow"></span><span>{stacks[0]}</span></span>
</div>
</a>'''


def filt(key, label, opts):
  items = ''.join(f'<button type="button" class="menu-item{" on" if i == 0 else ""}" role="menuitemradio" data-f="{key}" data-v="{v}">{t}{ico("check", "ico chk")}</button>' for i, (v, t) in enumerate(opts))
  return f'''<span class="filter-wrap"><button type="button" class="chip" data-menu data-chip="{key}" style="height: var(--control-h)">{label}<span class="n" data-chip-v>Todos</span>{ico('down', 'ico ico-sm')}</button>
<div class="menu" role="menu">{items}</div></span>'''


STACKS = [('', 'Todos'), ('TanStack Start', 'TanStack Start'), ('Next.js', 'Next.js'), ('React', 'React'), ('NestJS', 'NestJS'), ('TypeScript', 'TypeScript'), ('Rust', 'Rust'), ('Go', 'Go')]
LIBS = [('', 'Todas'), ('pública', 'Pública'), ('acme', 'acme (privada)')]
TRUST = [('', 'Todos'), ('rev', 'Revisados'), ('com', 'Comunidad')]

LIB_JS = r'''
var F = { stack: '', lib: '', trust: '' }, Q = '';
function apply() {
  var n = 0;
  document.querySelectorAll('.lib-card').forEach(function (c) {
    var ok = (!F.stack || c.dataset.stacks.split('|').indexOf(F.stack) >= 0) && (!F.lib || c.dataset.lib === F.lib) && (!F.trust || c.dataset.trust === F.trust)
      && (!Q || (c.dataset.name + ' ' + c.dataset.desc + ' ' + c.dataset.stacks).toLowerCase().indexOf(Q) >= 0);
    c.hidden = !ok; if (ok) n++;
  });
  document.getElementById('lib-n').textContent = n === 1 ? '1 arnés' : n + ' arneses';
  document.getElementById('lib-none').hidden = n > 0;
}
document.addEventListener('click', function (e) {
  var it = e.target.closest('[data-f]'); if (!it) return;
  F[it.dataset.f] = it.dataset.v;
  it.parentElement.querySelectorAll('.menu-item').forEach(function (x) { x.classList.toggle('on', x === it); });
  var chip = document.querySelector('[data-chip="' + it.dataset.f + '"]');
  chip.querySelector('[data-chip-v]').textContent = it.textContent;
  chip.classList.toggle('on', !!it.dataset.v);
  it.closest('.filter-wrap').classList.remove('open');
  apply();
});
var q = document.getElementById('lib-q'); if (q) q.addEventListener('input', function () { Q = q.value.trim().toLowerCase(); apply(); });
'''


def library_desktop():
  main = f'''<main class="page" style="gap: 20px; overflow-y: auto; scrollbar-gutter: stable">
<div class="page-head" style="align-items: center">
<div class="col" style="gap: 3px"><h1 class="t-h1">Arneses</h1><p class="fg-2 t-sm" style="margin: 0">Instrucciones, agentes, checks y CI para cada stack.</p></div>
<div class="row" style="gap: 8px">
<label class="field" style="width: 220px">{ico('search')}<input id="lib-q" placeholder="Buscar arneses" aria-label="Buscar arneses"><span class="kbd">/</span></label>
{filt('stack', 'Stack', STACKS)}
{filt('lib', 'Biblioteca', LIBS)}
{filt('trust', 'Revisión', TRUST)}
</div>
</div>
<div class="row" style="gap: 8px"><span class="t-sm fg-2" id="lib-n">9 arneses</span><span class="t-xs fg-3">· de <span class="mono">yeyo11/harnessed-library</span> y <span class="mono">acme/harnesses</span></span><span class="grow"></span><a href="#" class="t-xs fg-2 row" style="gap: 6px">{ico('settings', 'ico ico-sm')}Bibliotecas en Ajustes</a></div>
<div class="lib-grid">
{''.join(card(h) for h in H)}
</div>
<div id="lib-none" hidden class="col" style="align-items: center; gap: 6px; padding: 40px 0"><span class="t-h2">Ningún arnés con esos filtros</span><span class="t-sm fg-3">Quita un filtro o busca por otro stack.</span></div>
</main>'''
  html = desktop('Arneses', '', '<span style="font-weight: var(--fw-regular)">Arneses</span>', main, project='Todos los proyectos')
  return finish('DesktopHarnesses.html', html, LIB_JS)


def library_mobile():
  cards = ''.join(card(h, 'MobileHarnessDetail.html') for h in H[:5])
  inner = f'''<header class="row" style="flex-shrink: 0; padding: 8px 4px; gap: 4px; min-height: 60px">
<a href="MobileMas.html" class="btn btn-ghost btn-icon btn-lg" aria-label="Volver">{ico('left')}</a>
<span class="col grow" style="gap: 1px; min-width: 0; padding-left: 2px"><h1 class="t-h1">Arneses</h1><span class="t-num t-xs fg-3" id="lib-n">9 arneses</span></span>
</header>
<div class="m-body" style="gap: 12px; overflow-y: auto">
<label class="field">{ico('search')}<input id="lib-q" placeholder="Buscar arneses" aria-label="Buscar arneses"></label>
<div class="row" style="gap: 8px; overflow-x: auto; flex-shrink: 0; scrollbar-width: none">{filt('stack', 'Stack', STACKS).replace('right: 0', 'left: 0')}{filt('lib', 'Biblioteca', LIBS)}{filt('trust', 'Revisión', TRUST)}</div>
<div class="col" style="gap: 12px">{cards}</div>
<div id="lib-none" hidden class="t-sm fg-3">Ningún arnés con esos filtros.</div>
</div>
{tabbar('more')}'''
  css = '<style>.m-screen .lib-prev { height: 132px; } .m-screen .filter-wrap > .menu { position: fixed; left: 16px; right: 16px; top: auto; bottom: 100px; } .m-screen .lib-card { flex-shrink: 0; }</style>'
  html = mobile('Arneses', inner).replace('</head>', css + '</head>')
  return finish('MobileHarnesses.html', html, LIB_JS, phone=True)


# ---------- Detail ----------

METRICS = [
  ('Tareas resueltas', 'de 24, más es mejor', (18, 24, '18 de 24'), (13, 24, '13 de 24'), '<b>Resuelve 5 más.</b> La diferencia supera el ruido de 5 muestras.'),
  ('Checks que pasan', 'tras el cambio del agente', (92, 100, '92 %'), (71, 100, '71 %'), '<b>21 puntos más</b> en verde. Es la señal principal: los checks son deterministas.'),
  ('Coste por tarea', 'menos es mejor', (41, 50, '0,41 US$'), (36, 50, '0,36 US$'), '<b>Cuesta 0,05 US$ más</b> por tarea: el hook hace que el agente corrija antes de parar.'),
  ('Pasos por tarea', 'llamadas a herramientas', (31, 40, '31'), (33, 40, '33'), '<b>Sin diferencia medible.</b> 31 frente a 33 está dentro del ruido.'),
]


def metric(lbl, hint, w, wo, verdict):
  return f'''<div class="metric"><span class="lbl">{lbl}<span class="hint">{hint}</span></span>
<div class="mbars"><span class="mbar with"><span>Con el arnés</span><span class="bar"><i style="width: {w[0] / w[1] * 100:.0f}%"></i></span><span class="v">{w[2]}</span></span>
<span class="mbar without"><span>Sin arnés</span><span class="bar"><i style="width: {wo[0] / wo[1] * 100:.0f}%"></i></span><span class="v">{wo[2]}</span></span></div>
<span class="verdict">{verdict}</span></div>'''


BRINGS = [
  ('md', 'Instrucciones', [('AGENTS.md', 'sección · 38 líneas'), ('CLAUDE.md', 'sección · importa AGENTS.md')], 'Hechos que el modelo no puede adivinar: dónde viven las rutas, qué archivo no tocar.'),
  ('users', 'Agentes y skills', [('route-reviewer', 'agente'), ('tanstack-router', 'skill')], 'Un revisor de rutas y la skill de TanStack Router, en el formato abierto de Agent Skills.'),
  ('check', 'Checks', [('pnpm lint', 'Biome'), ('pnpm typecheck', 'tsc'), ('pnpm test', 'Vitest'), ('pnpm test:e2e', 'Playwright')], 'Claudio te ofrece usarlos para verificar el trabajo de los agentes.'),
  ('ci', 'CI', [('.github/workflows/web.yml', 'entero')], 'Lint, tipos, tests y e2e en cada push y pull request.'),
  ('rocket', 'Release', [('release-please-config.json', 'claves · packages/apps/web')], 'Un changelog y una versión para la app, junto a los de la raíz.'),
  ('tpl', 'Plantilla', [('src/routes/__root.tsx', 'solo la primera vez'), ('e2e/smoke.spec.ts', 'solo la primera vez')], 'Se escriben si no existen; después son tuyos.'),
]


def brings():
  out = []
  for icon, title, lits, p in BRINGS:
    l = ''.join(f'<span class="lit"><span class="mono">{a}</span><span class="fg-3">{b}</span></span>' for a, b in lits)
    out.append(f'<div class="bring"><span class="bring-head">{ico(icon, "ico ico-sm")}<span class="t-label" style="color: var(--fg)">{title}</span></span>{l}<p>{p}</p></div>')
  return f'<div class="brings">{"".join(out)}</div>'


RISK = [
  ('bolt', '<b>1 hook de Claude Code</b> · <span class="mono">Stop</span> → <span class="mono">.claude/hooks/typecheck.sh</span>. Corre en cada chat del paquete, también los de Claudio.'),
  ('ci', '<b>1 flujo de CI</b> · <span class="mono">web.yml</span>, permisos <span class="mono">contents: read</span>, sin secretos, acciones fijadas por SHA.'),
  ('package', '<b>3 dependencias</b> · <span class="mono">@biomejs/biome@2.3.8</span>, <span class="mono">vitest@3.2.1</span>, <span class="mono">@playwright/test@1.49.1</span>.'),
  ('term', '<b>1 script al aplicar</b> · <span class="mono">biome format --write .</span>, en un worktree temporal y sin credenciales.'),
  ('globe', '<b>Red</b> · solo <span class="mono">registry.npmjs.org</span>; CI descarga Chromium.'),
  ('shield', '<b>Nada se acepta por defecto.</b> Al aplicarlo, cada uno lleva su interruptor y su contenido exacto.'),
]

FILES_TREE = [
  (0, '(raíz del paquete)', 1, None), (1, 'AGENTS.md', 0, 'section'), (1, 'CLAUDE.md', 0, 'section'), (1, 'biome.json', 0, 'extends'),
  (1, '.claude/', 1, None), (2, 'settings.json', 0, 'keys'), (2, 'hooks/typecheck.sh', 0, 'owned'), (2, 'agents/route-reviewer.md', 0, 'owned'), (2, 'skills/tanstack-router/SKILL.md', 0, 'owned'),
  (1, 'e2e/smoke.spec.ts', 0, 'seed'), (1, 'src/routes/__root.tsx', 0, 'seed'), (1, 'package.json', 0, 'keys'),
  (0, '(raíz del repositorio)', 1, None), (1, '.github/workflows/web.yml', 0, 'owned'), (1, 'release-please-config.json', 0, 'keys'),
]

FILE_BODIES = {
  'AGENTS.md': ['<!-- harnessed:begin public/tanstack-start#instructions -->', '- Routes live in `src/routes/`; the file name is the URL. Never edit `routeTree.gen.ts`.', '- Server functions go in `src/server/` and validate their input with `zod`.', '- Before you stop, `{{h:pm.run}} typecheck` must pass: a hook checks it.', '- End-to-end tests live in `e2e/` and run with `{{h:pm.run}} test:e2e`.', '<!-- harnessed:end public/tanstack-start#instructions -->'],
  'hooks/typecheck.sh': ['#!/usr/bin/env bash', '# Blocks the end of a turn while the web app does not type-check.', 'set -euo pipefail', 'if ! out=$({{h:pm.exec}} tsc --noEmit 2>&1); then', '  echo "$out" | tail -n 20 >&2', '  exit 2', 'fi'],
}


def files_view():
  rows = []
  for i, (d, name, is_dir, m) in enumerate(FILES_TREE):
    icon = 'folder' if is_dir else 'file'
    right = mode(m) if m else ''
    on = ' on' if name == 'AGENTS.md' else ''
    rows.append(f'<div class="tree-row{on}" style="--depth: {d}" data-file="{name}">{ico(icon)}<span class="name{" dir" if is_dir else ""}{"" if is_dir and name.startswith("(") else " mono"}">{name}</span>{right}</div>')
  body = FILE_BODIES['AGENTS.md']
  code = ''.join(f'<span class="ln">{n + 1}</span><span class="tx">{l.replace("<", "&lt;")}</span>' for n, l in enumerate(body))
  return f'''<div style="display: grid; grid-template-columns: 300px minmax(0, 1fr); gap: 16px; align-items: start">
<div class="tree" style="padding: 0">{"".join(rows)}</div>
<div class="code-edit"><div class="code-bar"><span class="grow" id="fv-path">AGENTS.md</span><span id="fv-mode">{mode('section')}</span></div><div class="code-ed" id="fv-code" style="font-family: var(--mono); font-size: var(--fs-small); line-height: 22px">{code}</div></div>
</div>'''


DETAIL_JS = r'''
var BODIES = __BODIES__;
document.addEventListener('click', function (e) {
  var s = e.target.closest('[data-view]');
  if (s) { document.querySelectorAll('[data-view]').forEach(function (b) { b.classList.toggle('on', b === s); b.setAttribute('aria-selected', b === s); });
    document.querySelectorAll('[data-viewpane]').forEach(function (p) { p.hidden = p.dataset.viewpane !== s.dataset.view; }); return; }
  var r = e.target.closest('.tree-row[data-file]');
  if (r && r.querySelector('.h-mode')) {
    document.querySelectorAll('.tree-row.on').forEach(function (x) { x.classList.remove('on'); }); r.classList.add('on');
    var name = r.dataset.file, body = BODIES[name] || ['// ' + name + ': contenido tal como lo escribe el arnés'];
    document.getElementById('fv-path').textContent = name;
    document.getElementById('fv-mode').innerHTML = r.querySelector('.h-mode').outerHTML;
    document.getElementById('fv-code').innerHTML = body.map(function (l, i) { return '<span class="ln">' + (i + 1) + '</span><span class="tx">' + l.replace(/</g, '&lt;') + '</span>'; }).join('');
  }
});
'''


def meta_col():
  return f'''<aside class="col" style="gap: 22px">
<div class="hd-meta">
<div class="mrow"><span>Autor</span><span class="row" style="gap: 6px"><span class="proj monogram" style="--hue: 262; width: 20px; height: 20px; font-size: var(--fs-small)">Y</span><span class="mono">yeyo11</span></span></div>
<div class="mrow"><span>Repositorio</span><a href="#" class="row" style="gap: 6px; color: var(--fg); min-width: 0"><span class="mono ellipsis">yeyo11/harnessed-library</span>{ico('ext', 'ico ico-sm fg-3')}</a></div>
<div class="mrow"><span>Stack</span><span>TanStack Start · React · TypeScript</span></div>
<div class="mrow"><span>Licencia</span><span>Apache-2.0</span></div>
<div class="mrow"><span>Versión</span><span class="t-num">1.5.0 · commit <span class="mono">9c1e4b7</span></span></div>
<div class="mrow"><span>Destino</span><span>un paquete y la raíz</span></div>
<div class="mrow"><span>Escribe para</span><span><span class="mono">AGENTS.md</span> y Claude Code</span></div>
</div>
<section class="col" style="gap: 10px">
<span class="t-label">Confianza</span>
<span class="row t-sm" style="gap: 8px; color: var(--fg)">{ico('shieldok', 'ico ico-sm c-ok')}Revisado por <span class="mono">yeyo11</span> el 9 dic</span>
<span class="t-xs fg-3" style="line-height: 1.5">Entró por pull request en la biblioteca pública; su CI validó los permisos, buscó texto oculto y midió la calidad.</span>
</section>
<section class="col" style="gap: 6px">
<span class="t-label">Versiones</span>
<div class="vers">
<div class="ver"><span class="v">1.5.1</span><span class="wait">{ico('wait')}hace 2 días; se ofrece en 5</span></div>
<div class="ver"><span class="v">1.5.0</span><span>9 dic 2026 · ofrecida desde el 16 dic</span></div>
<div class="ver"><span class="v">1.4.0</span><span>26 oct 2026</span></div>
<div class="ver"><span class="v">1.3.0</span><span>21 sept 2026</span></div>
</div>
<span class="t-xs fg-3" style="line-height: 1.5">Una versión nueva espera 7 días antes de ofrecerse: los ataques a paquetes conocidos se descubrieron en horas.</span>
</section>
</aside>'''


def detail_desktop():
  main = f'''<main class="page" style="gap: 18px; overflow-y: auto; scrollbar-gutter: stable">
<div class="hd-grid">
<div class="col" style="gap: 24px; min-width: 0">
<div class="row" style="gap: 12px; align-items: flex-start">
<a href="DesktopHarnesses.html" class="btn btn-icon" aria-label="Volver a Arneses">{ico('left')}</a>
<div class="col grow" style="gap: 6px">
<div class="row" style="gap: 10px"><h1 class="t-h1 mono" style="font-weight: var(--fw-regular)">tanstack-start</h1><span class="trust rev">{ico('shieldok')}Revisado</span><span class="badge">medido</span></div>
<p class="t-body fg-2" style="margin: 0">App web con rutas por archivo, funciones de servidor, Vitest y Playwright, y un hook que no deja cerrar un turno con tsc en rojo.</p>
<div class="row" style="gap: 10px; margin-top: 8px"><a href="DesktopHarnessReview.html" class="btn btn-primary">{ico('layers')}Aplicar a un proyecto</a><a href="DesktopHarnessNewProject.html" class="btn">{ico('plus')}Crear proyecto</a></div>
</div>
</div>
<section class="col" style="gap: 8px">
<div class="row" style="gap: 8px"><h2 class="t-h2 grow">Qué ejecuta y qué toca</h2><span class="t-xs fg-3">de <span class="mono">permissions.json</span>, comprobado por la CI de la biblioteca</span></div>
<div class="risk">{''.join(f'<div class="risk-row">{ico(i)}<span>{t}</span></div>' for i, t in RISK)}</div>
</section>
<div class="row" style="gap: 12px; flex-wrap: wrap">
<div class="seg" role="tablist" aria-label="Qué ver"><button type="button" role="tab" aria-selected="true" class="on" data-view="brings">Qué trae</button><button type="button" role="tab" aria-selected="false" data-view="files">Archivos <span class="count">14</span></button></div>
<span class="grow"></span>
<span class="cmd-box"><span class="txt"><span class="p">$ </span>npx @yeyo11/harnessed apply tanstack-start</span><button type="button" class="btn btn-ghost btn-sm copy-btn" aria-label="Copiar el comando"><span class="st"><span class="n row" style="gap: 6px">{ico('copy', 'ico ico-sm')}Copiar</span><span class="y row" style="gap: 6px">{ico('check', 'ico ico-sm')}Copiado</span></span></button></span>
</div>
<div class="col" data-viewpane="brings" style="gap: 28px">
<section class="col" style="gap: 6px">
<div class="row" style="gap: 8px"><h2 class="t-h2 grow">Calidad medida</h2><span class="t-xs fg-3">24 tareas de la fixture · 5 muestras por tarea y brazo · Sonnet 5 · 14 dic, versión 1.5.0</span></div>
<div class="col" style="gap: 0">{''.join(metric(*m) for m in METRICS)}</div>
</section>
<section class="col" style="gap: 14px">
<h2 class="t-h2">Qué trae</h2>
{brings()}
</section>
</div>
<div data-viewpane="files" hidden>{files_view()}</div>
</div>
{meta_col()}
</div>
</main>'''
  html = desktop('tanstack-start', '', '<a href="DesktopHarnesses.html" class="fg-2">Arneses</a><span class="fg-3">/</span><span style="font-weight: var(--fw-regular)" class="mono">tanstack-start</span>', main, project='Todos los proyectos')
  import json
  return finish('DesktopHarnessDetail.html', html, DETAIL_JS.replace('__BODIES__', json.dumps(FILE_BODIES)))


def detail_mobile():
  metrics = ''.join(f'''<div class="col" style="gap: 6px; padding: 12px 0; border-bottom: 1px solid var(--line)"><span class="row t-sm" style="gap: 8px"><span class="grow">{lbl}</span><span class="t-xs fg-3">{hint}</span></span>
<span class="mbar with" style="grid-template-columns: 70px minmax(0, 1fr) 64px"><span>Con</span><span class="bar"><i style="width: {w[0] / w[1] * 100:.0f}%"></i></span><span class="v">{w[2]}</span></span>
<span class="mbar without" style="grid-template-columns: 70px minmax(0, 1fr) 64px"><span>Sin</span><span class="bar"><i style="width: {wo[0] / wo[1] * 100:.0f}%"></i></span><span class="v">{wo[2]}</span></span>
<span class="t-xs fg-2" style="line-height: 1.45">{v}</span></div>''' for lbl, hint, w, wo, v in METRICS)
  inner = f'''<header class="row" style="flex-shrink: 0; padding: 8px 4px; gap: 4px; min-height: 60px">
<a href="MobileHarnesses.html" class="btn btn-ghost btn-icon btn-lg" aria-label="Volver">{ico('left')}</a>
<span class="col grow" style="gap: 1px; min-width: 0; padding-left: 2px"><h1 class="t-h1 mono" style="font-weight: var(--fw-regular)">tanstack-start</h1><span class="t-num t-xs fg-3">1.5.0 · pública · <span style="color: var(--fg-2)">revisado</span> · medido</span></span>
</header>
<div class="m-body" style="gap: 18px; overflow-y: auto">
<p class="t-body fg-2" style="margin: 0; line-height: 1.5">App web con rutas por archivo, funciones de servidor, Vitest y Playwright, y un hook que no deja cerrar un turno con tsc en rojo.</p>
<section class="col" style="gap: 4px"><h2 class="t-h2">Qué ejecuta y qué toca</h2>{''.join(f'<div class="risk-row">{ico(i)}<span>{t}</span></div>' for i, t in RISK[:5])}</section>
<div class="seg" role="tablist" aria-label="Qué ver" style="display: flex"><button type="button" role="tab" aria-selected="true" class="on" data-view="brings" style="flex: 1 1 0">Qué trae</button><button type="button" role="tab" aria-selected="false" data-view="files" style="flex: 1 1 0">Archivos <span class="count">14</span></button></div>
<div class="col" data-viewpane="brings" style="gap: 18px">
<section class="col" style="gap: 0"><h2 class="t-h2">Calidad medida</h2><span class="t-xs fg-3" style="margin-top: 2px">24 tareas · 5 muestras por brazo · Sonnet 5 · 14 dic</span>{metrics}</section>
<section class="col" style="gap: 14px"><h2 class="t-h2">Qué trae</h2>{brings().replace('class="brings"', 'class="brings" style="grid-template-columns: minmax(0, 1fr)"')}</section>
<section class="col" style="gap: 6px"><h2 class="t-h2">Versiones</h2><div class="vers"><div class="ver"><span class="v">1.5.1</span><span class="wait">{ico('wait')}se ofrece en 5 días</span></div><div class="ver"><span class="v">1.5.0</span><span>9 dic 2026</span></div><div class="ver"><span class="v">1.4.0</span><span>26 oct 2026</span></div></div></section>
</div>
<div class="col" data-viewpane="files" hidden style="gap: 0"><div class="tree" style="padding: 0">{''.join(f'<div class="tree-row" style="--depth: {d}; height: 44px">{ico("folder" if isd else "file")}<span class="name{"" if isd else " mono"}">{n}</span>{mode(m) if m else ""}</div>' for d, n, isd, m in FILES_TREE)}</div></div>
</div>
<div class="m-foot"><a href="MobileHarnessReview.html" class="btn btn-primary btn-lg">{ico('layers')}Aplicar a un proyecto</a></div>'''
  html = mobile('tanstack-start', inner)
  import json
  return finish('MobileHarnessDetail.html', html, DETAIL_JS.replace('__BODIES__', json.dumps(FILE_BODIES)), phone=True)


if __name__ == '__main__':
  import sys
  outs = sys.argv[1:]
  write('DesktopHarnesses.html', library_desktop(), outs)
  write('MobileHarnesses.html', library_mobile(), outs)
  write('DesktopHarnessDetail.html', detail_desktop(), outs)
  write('MobileHarnessDetail.html', detail_mobile(), outs)
