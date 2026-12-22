# "Crear proyecto con un arnés" in the New project wizard: one small optional step between Origen and
# Plantilla (docs/plans/harnesses.md section 4.5 and 10.3). Built from DesktopNuevoProyecto.html, which stays as
# it is: the starter's create command is an executable item with its own switch, and Crear proyecto waits for it.
import os, re
from harness_common import *
from common import ico

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

STEP = f'''<section class="col" style="gap: 12px">
<div class="row" style="gap: 10px"><span class="count-pill" style="background: var(--bg-3); color: var(--fg-2)">2</span><h2 class="t-h2">Arnés</h2><span class="t-sm fg-3 grow">Opcional. Crea el proyecto desde el arnés de un stack.</span><div class="seg" role="radiogroup" aria-label="Arnés" style="padding: 2px"><button type="button" role="radio" aria-checked="false" data-h="off" style="height: 24px; font-size: var(--fs-small)">Sin arnés</button><button type="button" role="radio" aria-checked="true" class="on" data-h="on" style="height: 24px; font-size: var(--fs-small)">Con arnés</button></div></div>
<div class="col" data-hbody style="gap: 12px">
<div class="row" style="gap: 12px; padding: 0 4px"><span class="link-ico" aria-hidden="true">{ico('layers')}</span><span class="col grow" style="gap: 2px; min-width: 0"><span class="row" style="gap: 8px"><span class="mono">tanstack-start</span><span class="h-ver">1.5.0</span><span class="trust rev">{ico('shieldok')}Revisado</span></span><span class="t-xs fg-3">App web con rutas por archivo, Vitest, Playwright y CI. Gestor de paquetes: pnpm.</span></span><a href="DesktopHarnesses.html" class="btn btn-sm">Cambiar</a></div>
<div class="x-item" data-item="create">
<span class="x-ico">{ico('term')}</span>
<div class="x-main"><span class="x-title">Ejecutar el creador de TanStack Start<span class="badge">Creador</span></span>
<p class="x-what">Crea el código inicial en un directorio temporal, sin credenciales, con un límite de 3 min. Después se aplica el arnés y verás el diff antes del primer commit.</p>
<div class="x-cmd">pnpm create @tanstack/start@1.120.3 tienda --package-manager pnpm</div>
<span class="x-facts"><span>red: <span class="mono">registry.npmjs.org</span></span><span>versión fijada</span><span>sha256 <span class="mono">e7b2c0…4f19</span></span></span></div>
<div class="x-side"><button type="button" class="x-accept" role="switch" aria-checked="false" aria-label="Aceptar el creador"><span class="st"><span class="n">Sin aceptar</span><span class="y">Aceptado</span></span><span class="switch"></span></button><span class="x-cons"><span class="n">Sin él no se puede crear desde el arnés.</span><span class="y">Se ejecuta al pulsar Crear proyecto.</span></span></div>
</div>
</div>
</section>
'''

JS_W = r'''
document.addEventListener('click', function (e) {
  var x = e.target.closest('.x-accept');
  if (x) { var it = x.closest('.x-item'); it.classList.toggle('on'); x.querySelector('.switch').classList.toggle('on'); x.setAttribute('aria-checked', it.classList.contains('on')); }
  var h = e.target.closest('[data-h]');
  if (h) { document.querySelectorAll('[data-h]').forEach(function (b) { b.classList.toggle('on', b === h); b.setAttribute('aria-checked', b === h); });
    document.querySelector('[data-hbody]').hidden = h.dataset.h === 'off'; document.getElementById('sum-h').hidden = h.dataset.h === 'off'; }
  var on = document.querySelector('[data-h="off"]').classList.contains('on') || document.querySelector('[data-item="create"]').classList.contains('on');
  var b = document.getElementById('create-proj'); b.disabled = !on; document.getElementById('create-why').hidden = on;
});
'''


def build():
  s = open(os.path.join(HERE, 'DesktopNuevoProyecto.html')).read()
  s = s.replace('pagos-api', 'tienda').replace('>PA<', '>TI<').replace('value="PAG"', 'value="TND"').replace('PAG-1', 'TND-1').replace('PAG-2', 'TND-2')
  s = s.replace('El directorio ya tiene <span class="t-num">23</span> chats de Claude Code: quedan agrupados en el proyecto. Las tareas',
                'El directorio no existe: se crea. Las tareas')
  s = re.sub(r'(<section class="col" style="gap: 12px">\n<div class="row" style="gap: 10px"><span class="count-pill" style="background: var\(--bg-3\); color: var\(--fg-2\)">)2(</span><h2 class="t-h2">Plantilla)', r'\g<1>3\2', s)
  s = re.sub(r'(<span class="count-pill" style="background: var\(--bg-3\); color: var\(--fg-2\)">)3(</span><h2 class="t-h2">Módulos)', r'\g<1>4\2', s)
  s = re.sub(r'(<span class="count-pill" style="background: var\(--bg-3\); color: var\(--fg-2\)">)4(</span><h2 class="t-h2 grow">Resumen)', r'\g<1>5\2', s)
  i = s.find('<section class="col" style="gap: 12px">\n<div class="row" style="gap: 10px"><span class="count-pill" style="background: var(--bg-3); color: var(--fg-2)">3</span><h2 class="t-h2">Plantilla')
  s = s[:i] + STEP + s[i:]
  # Modules collapse to their summary line: the extra step must not push the page past the frame
  i = s.find('<div style="display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px"><label class="module-card on">')
  j = s.find('</section>', i)
  s = s[:i] + '<span class="t-sm fg-2">Tablero, Equipo, Documentos y Memoria compartida, los cuatro de la plantilla. <a href="DesktopNuevoProyecto.html" class="c-accent">Cambiar</a></span>\n' + s[j:]
  s = s.replace('<div class="prop-row"><span class="k">Plantilla</span>', f'<div class="prop-row" id="sum-h"><span class="k">Arnés</span><span class="v row" style="gap: 6px"><span class="mono">tanstack-start</span><span class="h-ver">1.5.0</span></span></div>\n<div class="prop-row"><span class="k">Plantilla</span>')
  s = re.sub(r'<button type="button" class="btn btn-primary btn-lg" style="width: 100%">(<svg.*?</svg>)Crear proyecto</button>',
             r'<button type="button" id="create-proj" class="btn btn-primary btn-lg" style="width: 100%" disabled>\1Crear proyecto</button><span id="create-why" class="t-xs fg-3" style="text-align: center">Acepta el creador del arnés, o elige Sin arnés.</span>', s, flags=re.S)
  s = s.replace('<main class="page" style="gap: 20px">', '<main class="page" style="gap: 20px; overflow-y: auto; scrollbar-gutter: stable">')
  s = s.replace('Claudio · Nuevo proyecto', 'Claudio · Nuevo proyecto con arnés')
  return finish('DesktopHarnessNewProject.html', s, JS_W)


if __name__ == '__main__':
  import sys
  write('DesktopHarnessNewProject.html', build(), sys.argv[1:])
