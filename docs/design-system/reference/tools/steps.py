# The chat with the agent's work as steps on a timeline (plans/chat-3d-steps.md, design system "Steps on a
# timeline"): DesktopChatPasos (a live turn), DesktopChatPasosAbierto (an opened step, a failed check, a
# permission wait), DesktopChatPasosHecho (folded turns and the Activity tab's commands), MobileChatPasos and
# MobileChatPasosBarra. Run after live.py; it imports it.
#
# The pieces are the baked images in assets/pieces/, drawn by a port of the prototype's engine to three's
# WebGLRenderer on a hardware GPU, never by the prototype page: its WebGPU build lit some pieces with another
# piece's light (reports/chat-steps-s0.md §2.3). Once the engine lands, scripts/render-pieces.mjs draws the app's
# own images; these stay as the reference's (previews/chat-steps/README.md says how they were made).
from live import *

# What each state draws. A kind has a picture for live and for done; a check has ok and bad as well.
ASSET = {'live': 'live', 'wait': 'live', 'ok': 'done', 'interrupted': 'done', 'bad': 'bad'}


def piece(kind, state='ok', cls=''):
  """The piece of a step: both themes' images, the stylesheet shows the one in force."""
  suffix = ASSET[state]
  if kind == 'test' and state == 'ok':
    suffix = 'ok'
  if state == 'bad' and kind != 'test':
    suffix = 'done'  # only a check has a red picture; any other failure says it in words
  files = {t: f'assets/pieces/{kind}-{suffix}-{t}.webp' for t in ('dark', 'light')}
  c = f' {cls}' if cls else ''
  return f'<span class="step-piece{c}" aria-hidden="true"><img class="piece-dark" src="{files["dark"]}" alt=""><img class="piece-light" src="{files["light"]}" alt=""></span>'


def step(kind, state, title, facts='', clock='', live='', open_=False, parts='', entering=False):
  """One step: the same article.msg-step, the same collapsible trigger and .step-parts as the classic list."""
  ent = ' is-entering' if entering else ''
  fx = f'<span class="step-facts">{facts}</span>' if facts else ''
  ck = f'<time class="step-clock">{clock}</time>' if clock else ''
  lv = f'<div class="step-live" aria-live="polite">{live}</div>' if live else ''
  body = f'<div class="step-parts">{parts}</div>' if open_ and parts else ''
  return f'''<article class="msg msg-step{ent}" data-step-kind="{kind}" data-step-state="{state}">
{piece(kind, state)}
<button type="button" class="collapsible-trigger" data-state="{'open' if open_ else 'closed'}" aria-expanded="{str(open_).lower()}">{title}{fx}{ck}</button>
{lv}{body}
</article>'''


def say(text):
  return f'<p class="step-say">{text}</p>'


def fold(kind, state, title, facts, open_=False):
  chev = ico('down', 'ico ico-sm', '' if open_ else 'transform: rotate(-90deg)')
  return f'<button type="button" class="turn-fold" aria-expanded="{str(open_).lower()}">{piece(kind, state)}<span class="turn-fold-title">{title}</span><span class="turn-fold-facts">· {facts}</span>{chev}</button>'


def bubble(text):
  return f'<div style="align-self: flex-end; max-width: 82%; background: var(--bg-3); border: 1px solid var(--line); border-radius: var(--r-xl) var(--r-xl) var(--r-xs) var(--r-xl); padding: 11px 15px">{text}</div>'


def answer(text):
  return f'<p style="margin: 0; max-width: 66ch">{text}</p>'


def bar_row(kind, state, name, desc, act, time, status='running'):
  word = {'running': '', 'completed': 'terminado'}[status]
  w = f'<span class="word">{word}</span>' if word else ''
  return f'<button type="button" class="chat-branch-row is-{status}" aria-label="Abrir {desc}">{piece(kind, state)}{w}<span class="badge chat-branch-kind">{name}</span><span class="chat-branch-desc">{desc}</span><span class="chat-branch-act">{act}</span><span class="chat-branch-time">{time}</span></button>'


BAR_ROWS = [
  bar_row('build', 'live', 'developer', 'Ver las imágenes en el chat', '<span class="verb">escribiendo</span> MediaViewer.tsx', '2:16'),
  bar_row('test', 'live', 'qa', 'Prueba de navegador', '<span class="verb">probando</span> 84 de 117', '2:14'),
  bar_row('help', 'live', 'bash', 'Canal en PC-Rati', '<span class="verb">trabajando</span> 3 de 4 tareas', '27:44'),
]


def bar(open_=False):
  chev = ico('down', 'ico ico-sm fg-3', '' if open_ else 'transform: rotate(180deg)')
  b = f'<button type="button" class="chat-branches-bar" aria-expanded="{str(open_).lower()}">{piece("build", "live")}<span class="chat-branches-count">2 agentes · 1 tarea en segundo plano</span><span class="chat-branches-now">developer · <span class="verb">escribiendo</span> MediaViewer.tsx · 2:16</span>{chev}</button>'
  lst = f'<div class="chat-branches-list" aria-label="En marcha">{"".join(BAR_ROWS)}</div>' if open_ else ''
  return f'<div class="chat-branches">{b}{lst}</div>'


ASK = 'Crea una página que explique cómo ha evolucionado Claudio'
SAY1 = 'Reúno el historial y la construyo. Mientras, dos agentes adelantan lo demás.'

# ---- the calls of an opened step: today's rows, unchanged ----
CHECK_BODY = (zone('Resultado', '<pre class="call-term">✓ 115 passed\n✗ 2 failed\n  overflow at 390 px: 214 px wide\n  overflow at 320 px: 284 px wide</pre>') + RAW)
FAIL_CALLS = call('Bash', 'pnpm test --filter @claudio/web', CHECK_BODY, outcome='error', open_=True)


def timeline_live():
  return f'''<div class="timeline">
{step('understand', 'ok', '<span class="step-title">Ha leído 9 archivos y 2 imágenes</span>', '1 min 40 s')}
{say(SAY1)}
{step('help', 'ok', '<span class="step-title">Ha pedido ayuda a <code>developer</code> y <code>qa</code></span>', '5 s')}
{step('build', 'live', '<span class="step-title">Escribiendo <code>t.html</code></span>', '', '4 min 10 s', '<span class="verb">añadiendo</span> <code>el buscador de planes</code>', entering=True)}
</div>'''


def head_t(title, running=True):
  return head(title, running)


def desktop_page(name, title, head_title, transcript, strip, energy, side, running=True, n=2):
  main = f'''<div class="row" style="flex: 1 1 auto; min-height: 0; align-items: stretch; gap: 0">
<div class="col grow" style="gap: 0; min-width: 0">
{head(head_title, running)}
<div style="flex: 1 1 auto; min-height: 0; overflow: hidden; display: flex; justify-content: center; padding: 20px 32px 0">
{transcript}
</div>
{f'<div style="display: flex; justify-content: center; padding: 8px 32px 0; flex-shrink: 0">{strip}</div>' if strip else ''}
<div style="display: flex; justify-content: center; padding: 10px 32px 18px; flex-shrink: 0">{composer(energy=energy)}</div>
</div>
{side}
</div>'''
  write(name, desktop(title, 'chats', '<a href="DesktopChats.html" class="fg-2">Chats</a><span class="fg-3">/</span><span class="mono" style="font-weight: var(--fw-regular)">42281d</span>', main, agents=n, running=n))


def col(inner):
  return f'<div class="col" style="width: 100%; max-width: 740px; gap: 16px; font-size: var(--fs-body); line-height: 1.65">{inner}</div>'


def desktop_live():
  t = col(f'''{fold('deliver', 'ok', 'Lo ha comprobado', '2 pasos, 12 s')}
{answer('Sí, se publicó a las 5:07.')}
{bubble(ASK)}
{timeline_live()}''')
  desktop_page('DesktopChatPasos.html', 'Chat con el trabajo en pasos', ASK, t, bar(False), True, aside(True), n=3)


def permission_prompt():
  return f'''<div class="card" style="padding: 12px 14px; display: flex; align-items: center; gap: 12px; max-width: 780px; width: 100%; border-color: color-mix(in srgb, var(--warn) 40%, transparent)">
<span class="col grow" style="gap: 2px; min-width: 0"><span style="font-weight: var(--fw-strong)">Claude Code pide permiso</span><span class="t-sm fg-2 ellipsis">Ejecutar <code class="mono">git push origin feat/pasos</code></span></span>
<button type="button" class="btn btn-sm">Denegar</button><button type="button" class="btn btn-primary btn-sm">Permitir</button>
</div>'''


def desktop_open():
  steps = f'''<div class="timeline">
{step('understand', 'ok', '<span class="step-title">Ha leído 4 archivos</span>', '12 s')}
{step('build', 'ok', '<span class="step-title">Ha escrito <code>build.py</code> y editado <code>t.html</code></span>', '4 min 10 s')}
{step('test', 'bad', '<span class="step-title">Ha fallado una comprobación</span>', '<span class="is-bad">2 de 5 fallan</span> · 20 s', open_=True, parts=say('En los dos más estrechos sobresale por la derecha.') + FAIL_CALLS)}
{step('fix', 'ok', '<span class="step-title">Ha corregido <code>t.html</code></span>', '2 líneas · 45 s')}
{step('test', 'ok', '<span class="step-title">Las comprobaciones pasan</span>', '2 ejecuciones · 15 s')}
{step('wait', 'wait', '<span class="step-title">Esperando tu permiso</span>', '<span class="is-warn">pide permiso</span>', '0:08', '<span class="verb">ejecutar</span> <code>git push origin feat/pasos</code>')}
</div>'''
  t = col(f'{bubble(ASK)}{steps}')
  desktop_page('DesktopChatPasosAbierto.html', 'Un paso abierto, una comprobación fallida y una espera', ASK, t, permission_prompt(), False, aside(True))


ACT = '''<section class="col" style="gap: 0">
<span class="t-label" style="padding-bottom: 6px">Comandos de este turno</span>
<div class="act-turn">
<div class="act-turn-step">Ha leído 9 archivos y 2 imágenes</div>
<div class="act-turn-call"><span>kb_search_documents · how Claudio evolved</span><time>0:04</time><span class="out">ha ido bien</span></div>
<div class="act-turn-call"><span>cat CHANGELOG.md</span><time>0:09</time><span class="out">ha ido bien</span></div>
<div class="act-turn-call"><span>git log --format=%cs | uniq -c</span><time>0:21</time><span class="out">ha ido bien</span></div>
<div class="act-turn-step">Ha escrito build.py y t.html</div>
<div class="act-turn-call"><span>Write build.py</span><time>1:02</time><span class="out">ha ido bien</span></div>
<div class="act-turn-call"><span>python3 build.py</span><time>1:30</time><span class="out is-bad">ha fallado · exit 1</span></div>
<div class="act-turn-call"><span>python3 build.py</span><time>2:11</time><span class="out">ha ido bien</span></div>
</div>
</section>'''


def aside_activity():
  return f'''<aside aria-label="Detalles del chat" class="col" style="width: 344px; flex-shrink: 0; border-left: 1px solid var(--line); background: var(--bg-1); gap: 0">
<div class="tabs" role="tablist" style="padding: 8px 16px 0; height: 56px; align-items: flex-end"><button type="button" role="tab" aria-selected="false" class="tab">Resumen</button><button type="button" role="tab" aria-selected="true" class="tab on">Actividad</button><button type="button" role="tab" aria-selected="false" class="tab">Cambios</button><button type="button" role="tab" aria-selected="false" class="tab">Entorno</button></div>
<div class="col" style="padding: 18px; gap: 22px">{ACT}</div>
</aside>'''


def desktop_done():
  turn_b = f'''{fold('deliver', 'ok', 'Cambiados 3 archivos', '7 pasos, 7 min', open_=True)}
<div class="timeline" style="margin-top: -6px">
{step('understand', 'ok', '<span class="step-title">Ha leído 9 archivos y 2 imágenes</span>', '1 min 40 s')}
{step('build', 'ok', '<span class="step-title">Ha escrito <code>build.py</code> y <code>t.html</code></span>', '4 min 10 s')}
{step('deliver', 'ok', '<span class="step-title">La ha dejado en tu escritorio</span>', '3 s')}
</div>
{answer('La página ya está en tu escritorio, y va bien también en el móvil.')}'''
  t = col(f'''{fold('test', 'ok', 'Las comprobaciones pasan', '3 pasos, 52 s')}
{answer('Todo en verde: 117 pruebas.')}
{bubble(ASK)}
{turn_b}''')
  desktop_page('DesktopChatPasosHecho.html', 'Turnos terminados, plegados', ASK, t, None, False, aside_activity(), running=False, n=2)


# ---- phone ----

def m_head(title, running=True):
  state = '<span class="t-num row t-xs" style="gap: 6px"><span class="spin-braille"></span><span class="c-live">trabajando · 4:20</span></span>' if running else '<span class="t-num row t-xs fg-3" style="gap: 6px">inactivo · interactivo</span>'
  return f'''<header class="row" style="flex-shrink: 0; padding: 8px 4px; gap: 2px">
<a href="MobileChats.html" class="btn btn-ghost btn-icon btn-lg" aria-label="Volver">{ico('left', 'ico ico-lg', 'stroke-width: 2')}</a>
<span class="col grow" style="gap: 2px; min-width: 0"><span class="ellipsis" style="font-weight: var(--fw-strong); font-size: var(--fs-input); line-height: 1.3">{title}</span>{state}</span>
<button type="button" class="btn btn-ghost btn-icon btn-lg" aria-label="Detalles">{ico('info', 'ico ico-lg')}</button>
</header>'''


def m_transcript():
  return f'''<div class="col" style="flex: 1 1 auto; min-height: 0; overflow: hidden; padding: 16px 16px 0; gap: 14px; font-size: var(--fs-section); line-height: 1.6">
{fold('deliver', 'ok', 'Lo ha comprobado', '2 pasos')}
{answer('Sí, se publicó a las 5:07.')}
{bubble(ASK)}
<div class="timeline">
{step('understand', 'ok', '<span class="step-title">Ha leído 9 archivos y 2 imágenes</span>', '1 min 40 s')}
{say('Reúno el historial y la construyo.')}
{step('help', 'ok', '<span class="step-title">Ha pedido ayuda a 2 agentes</span>', '5 s')}
{step('build', 'live', '<span class="step-title">Escribiendo <code>t.html</code></span>', '', '4:10', '<span class="verb">añadiendo</span> <code>el buscador de planes</code>')}
</div>
</div>'''


def mobile_pages():
  write('MobileChatPasos.html', mobile('Chat con el trabajo en pasos', f'{m_head("Crea una página que explique")}\n{m_transcript()}\n{bar(False)}\n{composer(True)}'))
  sheet = f'''<div style="position: absolute; inset: 0; z-index: 10; background: color-mix(in srgb, var(--bg) 60%, transparent)"></div>
<div class="sheet" role="dialog" aria-label="En marcha" style="z-index: 11; padding-bottom: 34px">
<div class="grab"></div>
<div class="row" style="margin: 0 4px 10px"><span style="font-weight: var(--fw-strong); font-size: var(--fs-input)" class="grow">En marcha</span><span class="t-num t-xs fg-3">2 agentes · 1 tarea</span></div>
<div class="col" style="gap: 2px">{"".join(BAR_ROWS)}{bar_row('understand', 'ok', 'Explore', 'Leer el plan de chat-experience', '', '0:48', status='completed')}</div>
<button type="button" class="btn btn-ghost btn-lg" style="height: 52px; margin-top: 8px">Ocultar</button>
</div>'''
  write('MobileChatPasosBarra.html', mobile('La barra de lo que trabaja, abierta', f'{m_head("Crea una página que explique")}\n{m_transcript()}\n{bar(False)}\n{composer(True)}\n{sheet}', cls='m-sheet'))


if __name__ == '__main__':
  desktop_live(); desktop_open(); desktop_done(); mobile_pages()
