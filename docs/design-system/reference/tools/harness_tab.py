# The Harness tab of a project (?view=harness): the repository as a tree, the root and each workspace package,
# each with its applied harnesses, their state and their actions. docs/plans/harnesses.md section 10.3.
from harness_common import *
from common import desktop, mobile, tabbar, pcrumb, ico

TABS = [('overview', 'Resumen', 'DesktopProyecto.html', ''), ('board', 'Tablero', 'DesktopTablero.html', '<span class="count">8</span>'),
        ('team', 'Equipo', 'DesktopEquipo.html', '<span class="count">4</span>'), ('docs', 'Documentos', 'DesktopDocumentos.html', '<span class="count">11</span>'),
        ('memory', 'Memoria', 'DesktopMemoria.html', ''), ('resources', 'Recursos', 'DesktopRecursos.html', '<span class="count">6</span>'),
        ('layers', 'Arneses', 'DesktopHarness.html', '<span class="count-pill" style="background: var(--idle-soft); color: var(--idle)" title="1 actualización disponible" aria-label="1 actualización disponible">1</span>'),
        ('branch', 'Worktrees', '#', '<span class="count">3</span>'), ('settings', 'Ajustes', 'DesktopProyectoAjustes.html', '')]


def tabs(active='Arneses'):
  out = []
  for icon, name, href, extra in TABS:
    on = name == active
    out.append(f'<a href="{href}" role="tab" aria-selected="{"true" if on else "false"}" class="tab{" on" if on else ""}">{ico(icon)}{name}{extra}</a>')
  return f'<nav class="tabs proj-tabs" role="tablist" aria-label="Secciones del proyecto">{"".join(out)}</nav>'


HEAD = '''<div class="proj-head">
<span class="proj monogram" style="--hue: 150">TI</span>
<span class="col grow" style="gap: 4px"><span class="row" style="gap: 10px"><h1 class="t-h1">tienda</h1><span class="wi-key boxed">TND</span><span class="badge">Software profesional</span></span><span class="t-num t-xs fg-3"><span class="mono">~/Proyectos/tienda</span> · monorepo pnpm · 4 paquetes · 62 chats</span></span>
</div>'''

OK = f'<span class="badge b-ok">{ico("check", "ico ico-sm")}Al día</span>'
UPD = f'<span class="badge b-idle">{ico("up", "ico ico-sm")}1.5.0 disponible</span>'
DRIFT = f'<span class="badge b-warn">{ico("warn", "ico ico-sm")}Cambios locales</span>'


def menu(name, extra=''):
  return f'''<span class="h-menu-wrap"><button type="button" class="btn btn-ghost btn-icon btn-sm" data-menu aria-label="Más acciones de {name}">{ico('more')}</button>
<div class="menu" role="menu">{extra}<button type="button" class="menu-item" role="menuitem">{ico('gauge')}Medir si ayuda</button><a href="DesktopHarnessDetail.html" class="menu-item" role="menuitem">{ico('layers')}Ver en la biblioteca</a><button type="button" class="menu-item" role="menuitem">{ico('file')}Ver sus archivos</button><div class="divider" style="margin: 4px 0"></div><button type="button" class="menu-item danger" role="menuitem">{ico('trash')}Quitar de este paquete…</button></div></span>'''


def app(name, ver, badge, meta, acts, detail='', sel=False, det_open=False):
  d = ''
  if detail:
    d = f'<div class="h-detail"{"" if det_open else " hidden"}>{detail}</div>'
  tog = f' data-detail' if detail else ''
  return f'''<div class="h-app{" sel" if sel else ""}"{tog}>
<span class="link-ico" aria-hidden="true">{ico('layers')}</span>
<span class="h-app-main"><span class="h-app-line"><span class="name">{name}</span><span class="h-ver">{ver}</span>{badge}</span><span class="h-app-meta">{meta}</span></span>
<span class="h-acts">{acts}</span>
</div>{d}'''


def target(path, pkg, stack, kids, summary='', open_=True, root=False, apply_label='Aplicar aquí'):
  icon = 'git' if root else 'package'
  pk = f'<span class="mono h-tmeta">{pkg}</span>' if pkg else ''
  return f'''<div class="h-node{" open" if open_ else ""}">
<div class="h-target" data-twist>
<button type="button" class="h-twist" aria-expanded="{"true" if open_ else "false"}" aria-label="Desplegar {path}">{ico('right')}</button>
<span class="h-tname">{ico(icon, 'ico ico-sm')}<span class="path-main">{path}</span>{pk}<span class="h-tmeta">{stack}</span><span class="h-sum">{summary}</span></span>
<span class="h-acts"><a href="DesktopHarnesses.html" class="btn btn-ghost btn-sm">{ico('plus', 'ico ico-sm')}{apply_label}</a></span>
</div>
<div class="h-kids">
{kids}
</div>
</div>'''


WEB_DETAIL = f'''<span class="row" style="gap: 8px; flex-wrap: wrap"><span class="t-label">1.4.0 → 1.5.0</span><span class="fg-3">publicada el 9 dic · ofrecida desde el 16 dic, tras la espera de 7 días</span></span>
<span>Añade un hook que no deja terminar un turno con <span class="mono">tsc</span> en rojo, un job de e2e en CI y <span class="mono">@playwright/test</span>. Sube <span class="mono">@biomejs/biome</span> a 2.3.8.</span>
<span class="row" style="gap: 6px; color: var(--fg-3)">{ico('bolt', 'ico ico-sm')}Trae 6 cosas que se ejecutan: las aceptas una a una en la revisión.</span>'''

API_DETAIL = f'''<span class="row" style="gap: 8px; flex-wrap: wrap"><span class="mono" style="color: var(--fg)">apps/api/biome.json</span>{mode('extends')}<span class="fg-3">editado fuera del arnés: +3 −1 líneas, hace 4 días</span></span>
<span>Tu cambio se queda. La próxima actualización lo fusiona con el del arnés; si chocan, te pregunta antes de escribir nada.</span>
<span class="row" style="gap: 8px"><a href="DesktopHarnessReview.html" class="btn btn-sm">{ico('code', 'ico ico-sm')}Ver la diferencia</a><button type="button" class="btn btn-ghost btn-sm">Volver al del arnés…</button></span>'''


def tree():
  root_apps = app('monorepo-pnpm', '1.2.0', OK, '<span>pública · revisado</span><span>aplicado el 28 nov</span><span>12 archivos</span>', menu('monorepo-pnpm'))
  web = target('apps/web', '@tienda/web', 'TanStack Start',
               app('tanstack-start', '1.4.0', UPD, '<span>pública · revisado</span><span>aplicado el 2 nov</span><span>14 archivos</span>',
                   f'<a href="DesktopHarnessReview.html" class="btn btn-sm">{ico("up", "ico ico-sm")}Revisar actualización</a>{menu("tanstack-start")}',
                   WEB_DETAIL, sel=True, det_open=True))
  api = target('apps/api', '@tienda/api', 'NestJS',
               app('nestjs', '2.1.0', DRIFT, '<span>pública · revisado</span><span>aplicado el 2 nov</span><span>1 de 11 archivos editado</span>',
                   f'<button type="button" class="btn btn-sm" data-show-detail>{ico("code", "ico ico-sm")}Ver cambios</button>{menu("nestjs")}',
                   API_DETAIL, det_open=False))
  ui = target('packages/ui', '@tienda/ui', 'React + Vite',
              app('react-vite', '1.3.0', OK, '<span>pública · revisado</span><span>aplicado el 2 nov</span><span>9 archivos</span>', menu('react-vite')),
              summary=f'<span class="mono" style="color: var(--fg-2)">react-vite</span><span class="h-ver">1.3.0</span><span class="badge b-ok">{ico("check", "ico ico-sm")}Al día</span>',
              open_=False)
  shared = target('packages/shared', '@tienda/shared', 'TypeScript',
                  f'''<div class="h-rec"><span class="link-ico" aria-hidden="true">{ico('sparkle')}</span>
<span class="h-app-main"><span class="h-app-line"><span class="h-empty-line">Sin arnés.</span><span class="fg-2 t-sm">Encaja</span><span class="name">typescript-lib</span><span class="h-ver">1.1.0</span></span><span class="h-app-meta"><span>porque tiene <span class="mono">tsconfig.json</span> y <span class="mono">exports</span> sin framework</span><span>pública · revisado</span></span></span>
<span class="h-acts"><a href="DesktopHarnessDetail.html" class="btn btn-ghost btn-sm">Ver</a><a href="DesktopHarnessReview.html" class="btn btn-sm">{ico('plus', 'ico ico-sm')}Aplicar</a></span></div>''')
  return target('tienda', '', 'raíz del repositorio · <span class="mono">pnpm-workspace.yaml</span>',
                root_apps + '\n' + web + api + ui + shared, root=True, apply_label='Aplicar en la raíz')


ASIDE = f'''<aside class="h-aside" aria-label="Del repositorio">
<section><span class="t-label">Checks que configuran</span>
<span class="t-xs fg-3" style="line-height: 1.5">Los arneses dejan estos comandos. Claudio puede usarlos para verificar el trabajo de los agentes.</span>
<span class="item"><span class="mono">pnpm lint</span><span class="grow"></span><span class="fg-3">monorepo-pnpm</span></span>
<span class="item"><span class="mono">pnpm typecheck</span><span class="grow"></span><span class="fg-3">monorepo-pnpm</span></span>
<span class="item"><span class="mono">pnpm test</span><span class="grow"></span><span class="fg-3">3 arneses</span></span>
<button type="button" class="btn btn-sm" style="align-self: flex-start; margin-top: 4px">Usar para verificar</button>
</section>
<section><span class="t-label">Bibliotecas</span>
<span class="item">{ico('globe', 'ico ico-sm')}<span class="mono ellipsis">yeyo11/harnessed-library</span><span class="grow"></span><span class="fg-3">pública</span></span>
<span class="item">{ico('lock', 'ico ico-sm')}<span class="mono ellipsis">acme/harnesses</span><span class="grow"></span><span class="fg-3">privada</span></span>
<span class="t-xs fg-3">Leídas hace 3 h. Una versión nueva se ofrece 7 días después de publicarse.</span>
</section>
<section><span class="t-label">Registro</span>
<span class="item"><span class="mono">harnessed.lock.json</span></span>
<span class="t-xs fg-3" style="line-height: 1.5">4 aplicaciones, cada una fijada a un commit de su biblioteca. Lo escribe cada rama de arnés; no lo edites a mano.</span>
</section>
</aside>'''

TAB_JS = r'''
document.addEventListener('click', function (e) {
  if (e.target.closest('.h-acts, .menu')) {
    var sd = e.target.closest('[data-show-detail]');
    if (sd) { var d = sd.closest('.h-app').nextElementSibling; if (d && d.classList.contains('h-detail')) d.hidden = !d.hidden; }
    return;
  }
  var t = e.target.closest('[data-twist]');
  if (t) { var n = t.parentElement; n.classList.toggle('open'); t.querySelector('.h-twist').setAttribute('aria-expanded', n.classList.contains('open')); return; }
  var a = e.target.closest('.h-app[data-detail]');
  if (a) {
    document.querySelectorAll('.h-app.sel').forEach(function (x) { x.classList.remove('sel'); });
    a.classList.add('sel');
    var d = a.nextElementSibling; if (d && d.classList.contains('h-detail')) d.hidden = !d.hidden;
  }
});
'''


def desktop_page():
  main = f'''<main class="page" style="gap: 18px">
{HEAD}
{tabs()}
<div class="row" style="gap: 10px">
<span class="t-sm fg-2 grow">4 arneses en 5 destinos · <span class="c-idle" style="color: var(--idle)">1 actualización disponible</span> · <span class="c-warn">1 con cambios locales</span></span>
<a href="DesktopHarnesses.html" class="btn">{ico('layers')}Explorar la biblioteca</a>
</div>
<div style="flex: 1 1 auto; display: grid; grid-template-columns: minmax(0, 1fr) 264px; gap: 32px; align-items: start; min-height: 0">
<section class="card" aria-label="Repositorio" style="max-height: 100%; display: flex; flex-direction: column; overflow: hidden">
<div class="card-head"><h2 class="t-h2 grow">Repositorio</h2><span class="t-num t-xs fg-3">la raíz y cada paquete de <span class="mono">pnpm-workspace.yaml</span></span></div>
<div class="h-tree" style="overflow-y: auto; min-height: 0; scrollbar-gutter: stable">
{tree()}
</div>
</section>
{ASIDE}
</div>
</main>'''
  crumb = pcrumb('tienda', ('Arneses', '#')).replace('href="#" class="fg-2">tienda', 'href="#" class="fg-2">tienda')
  html = desktop('Arneses', 'projects', crumb, main, project='tienda')
  return finish('DesktopHarness.html', html, TAB_JS)


def mobile_page():
  def row(name, ver, badge, line, href='#', open_detail=''):
    return f'''<a href="{href}" class="cell stacked" style="padding: 12px 14px; gap: 6px; color: inherit">
<span class="row" style="gap: 8px; flex-wrap: wrap"><span class="mono" style="font-size: var(--fs-body)">{name}</span><span class="h-ver">{ver}</span>{badge}</span>
<span class="t-xs fg-3">{line}</span>{open_detail}</a>'''
  def group(path, pkg, stack, body, icon='package'):
    return f'''<div class="col" style="gap: 6px">
<div class="row" style="gap: 8px; padding: 0 4px; flex-wrap: wrap">{ico(icon, 'ico ico-sm fg-3')}<span class="mono" style="font-size: var(--fs-body)">{path}</span><span class="t-xs fg-3">{pkg}{stack}</span></div>
<div class="card" style="overflow: hidden">{body}</div></div>'''
  web_body = row('tanstack-start', '1.4.0', UPD, 'pública · revisado · aplicado el 2 nov') + \
    f'''<div style="padding: 0 14px 14px; display: flex; flex-direction: column; gap: 10px"><span class="t-sm fg-2" style="line-height: 1.5">Añade un hook que no deja terminar un turno con <span class="mono">tsc</span> en rojo, un job de e2e en CI y <span class="mono">@playwright/test</span>.</span><a href="MobileHarnessReview.html" class="btn btn-lg" style="width: 100%">{ico('up')}Revisar actualización</a></div>'''
  api_body = row('nestjs', '2.1.0', DRIFT, 'pública · revisado · 1 de 11 archivos editado') + \
    f'''<div style="padding: 0 14px 14px; display: flex; flex-direction: column; gap: 8px"><span class="row t-sm" style="gap: 8px; flex-wrap: wrap"><span class="mono">biome.json</span>{mode('extends')}<span class="fg-3">+3 −1, hace 4 días</span></span><span class="t-sm fg-2" style="line-height: 1.5">Tu cambio se queda. La próxima actualización lo fusiona; si chocan, te pregunta.</span></div>'''
  inner = f'''<header class="row" style="flex-shrink: 0; padding: 8px 4px; gap: 4px; min-height: 60px">
<a href="MobileProyecto.html" class="btn btn-ghost btn-icon btn-lg" aria-label="Volver">{ico('left')}</a>
<span class="col grow" style="gap: 1px; min-width: 0; padding-left: 2px"><h1 class="t-h1">Arneses</h1><span class="t-num t-xs fg-3 ellipsis">tienda · 4 arneses · <span style="color: var(--idle)">1 actualización</span></span></span>
<a href="MobileHarnesses.html" class="btn btn-ghost btn-icon btn-lg" aria-label="Aplicar un arnés">{ico('plus')}</a>
</header>
<div class="m-body" style="gap: 16px; overflow-y: auto">
{group('tienda', '', 'raíz', row('monorepo-pnpm', '1.2.0', OK, 'pública · revisado · aplicado el 28 nov'), icon='git')}
{group('apps/web', '', 'TanStack Start', web_body)}
{group('apps/api', '', 'NestJS', api_body)}
{group('packages/ui', '', 'React + Vite', row('react-vite', '1.3.0', OK, 'pública · revisado'))}
{group('packages/shared', '', 'TypeScript', f'<a href="MobileHarnessDetail.html" class="cell stacked" style="padding: 12px 14px; gap: 4px; color: inherit"><span class="t-sm fg-3">Sin arnés. Encaja <span class="mono" style="color: var(--fg)">typescript-lib</span> 1.1.0</span><span class="t-xs fg-3">porque tiene <span class="mono">tsconfig.json</span> y <span class="mono">exports</span> sin framework</span></a>')}
</div>
{tabbar('more')}'''
  html = mobile('Arneses', inner)
  return finish('MobileHarness.html', html, '', phone=True)


if __name__ == '__main__':
  import sys
  outs = sys.argv[1:]
  write('DesktopHarness.html', desktop_page(), outs)
  write('MobileHarness.html', mobile_page(), outs)
