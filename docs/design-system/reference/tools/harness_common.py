# Shared pieces of the harness screens (docs/plans/harnesses.md section 10.3): extra icons, the page CSS the
# new screens need on top of claudio-ds.css, the mockup's own controls (theme, phone width, screen links) and
# the writer. The mockup controls are not product UI: they sit outside the .app frame and hide under ?clean.
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common
from common import P, ico

P.update({
  'layers': 'M12 3 3 7.5l9 4.5 9-4.5zM3 12l9 4.5 9-4.5M3 16.5 12 21l9-4.5',
  'file': 'M6 3h8l4 4v14H6zM14 3v4h4',
  'globe': 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18',
  'term': 'M4 17l6-5-6-5M12 19h8',
  'bolt': 'M13 3 5 14h6l-1 7 8-11h-6z',
  'up': 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16V8M8.5 11.5 12 8l3.5 3.5',
  'shield': 'M12 3l8 3v6c0 4.5-3.4 8.2-8 9-4.6-.8-8-4.5-8-9V6z',
  'shieldok': 'M12 3l8 3v6c0 4.5-3.4 8.2-8 9-4.6-.8-8-4.5-8-9V6zM8.5 12l2.5 2.5 4.5-5',
  'users': 'M12.5 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14.5a6.5 6.5 0 0 1 3.5 5.5',
  'sun': 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  'moon': 'M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z',
  'phone': 'M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM11 18h2',
  'monitor': 'M3 5h18v11H3zM9 20h6M12 16v4',
  'gauge': 'M4 18a8 8 0 1 1 16 0M12 18l4-6',
  'rocket': 'M5 15c-1.5 1.5-2 4-2 6 2 0 4.5-.5 6-2M9 15l-3-3c1-4 4.5-8 12-9-1 7.5-5 11-9 12zM14.5 9.5h.01',
  'ci': 'M5 6h4v4H5zM15 14h4v4h-4zM9 8h4a2 2 0 0 1 2 2v4',
  'tpl': 'M4 4h16v6H4zM4 14h7v6H4zM15 14h5v6h-5z',
  'ext': 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
})

MODES = {  # ownership mode → Spanish word (docs/plans/harnesses.md section 1.2)
  'owned': 'entero', 'section': 'sección', 'extends': 'extiende', 'seed': 'solo la primera vez', 'keys': 'claves',
}
MODE_TIP = {
  'owned': 'El arnés es dueño del archivo entero',
  'section': 'Solo un bloque marcado dentro de tu archivo',
  'extends': 'Una base del arnés que tu archivo extiende; tu archivo no se toca',
  'seed': 'Se escribe si no existe y después es tuyo',
  'keys': 'Solo las claves que el arnés declara',
}


def mode(m):
  return f'<span class="h-mode" title="{MODE_TIP[m]}">{MODES[m]}</span>'


CSS = r'''
/* ---- New pieces of the harness screens. Tokens only; each is a candidate for claudio-ds.css. ---- */
.app [hidden] { display: none !important; }
.h-mode { display: inline-flex; align-items: center; height: 20px; padding: 0 7px; border-radius: var(--r-xs); border: 1px dashed var(--line-3); font-size: var(--fs-small); color: var(--fg-2); white-space: nowrap; }
.h-ver { font-size: var(--fs-small); color: var(--fg-2); font-variant-numeric: tabular-nums; white-space: nowrap; }
.h-arrow { color: var(--fg-3); }
/* The repository tree of the Harness tab: a target per workspace package, its applications under it */
.h-tree { display: flex; flex-direction: column; padding: 6px; }
.h-node { display: flex; flex-direction: column; }
.h-kids { display: flex; flex-direction: column; margin-left: 21px; padding-left: 12px; box-shadow: inset 1px 0 0 var(--line); }
.h-node:not(.open) > .h-kids { display: none; }
.h-target { display: grid; grid-template-columns: 22px minmax(0, 1fr) auto; align-items: center; gap: 8px; min-height: 48px; padding: 6px 10px 6px 6px; border-radius: var(--r); cursor: pointer; }
.h-target:hover { background: var(--bg-3); }
.h-twist { width: 22px; height: 22px; display: grid; place-items: center; border: 0; background: none; color: var(--fg-3); cursor: pointer; border-radius: var(--r-xs); padding: 0; }
.h-twist .ico { width: 14px; height: 14px; transition: transform var(--dur-fast) var(--ease-out); }
.h-node.open > .h-target .h-twist .ico { transform: rotate(90deg); }
.h-tname { display: flex; align-items: center; gap: 8px; min-width: 0; flex-wrap: wrap; row-gap: 2px; }
.h-tname .path-main { font-family: var(--mono); font-size: var(--fs-body); color: var(--fg); }
.h-tname .ico { color: var(--fg-3); }
.h-tmeta { font-size: var(--fs-small); color: var(--fg-3); }
.h-sum { display: none; align-items: center; gap: 6px; }
.h-node:not(.open) > .h-target .h-sum { display: inline-flex; }
.h-app { display: grid; grid-template-columns: 28px minmax(0, 1fr) auto; align-items: center; gap: 10px; min-height: 52px; padding: 8px 10px 8px 8px; border-radius: var(--r); }
.h-app + .h-app, .h-app + .h-detail + .h-app { margin-top: 1px; }
.h-app.sel { background: var(--sel-bg); box-shadow: var(--sel-mark); }
.h-app .name { font-family: var(--mono); font-size: var(--fs-small); color: var(--fg); }
.h-app-main { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.h-app-line { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; row-gap: 4px; min-width: 0; }
.h-app-meta { display: flex; align-items: center; flex-wrap: wrap; font-size: var(--fs-small); color: var(--fg-3); font-variant-numeric: tabular-nums; }
.h-app-meta > * + *::before { content: '·'; margin: 0 7px; color: var(--fg-3); }
.h-acts { display: flex; align-items: center; gap: 6px; }
.h-detail { margin: 0 0 6px 46px; padding: 2px 0 8px 14px; box-shadow: inset 2px 0 0 var(--line-2); display: flex; flex-direction: column; gap: 8px; font-size: var(--fs-small); color: var(--fg-2); line-height: 1.5; }
.h-detail[hidden] { display: none; }
.h-detail .t-label { color: var(--fg-2); }
.h-rec { display: grid; grid-template-columns: 28px minmax(0, 1fr) auto; align-items: center; gap: 10px; min-height: 52px; padding: 8px 10px 8px 8px; border-radius: var(--r); border: 1px dashed var(--line-2); margin: 2px 0 4px; }
.h-rec .name { font-family: var(--mono); font-size: var(--fs-small); color: var(--fg); }
.h-empty-line { font-size: var(--fs-small); color: var(--fg-3); }
/* The overflow menu of a row */
.h-menu-wrap { position: relative; }
.h-menu-wrap > .menu { position: absolute; right: 0; top: calc(100% + 4px); z-index: 10; min-width: 220px; display: none; }
.h-menu-wrap.open > .menu { display: flex; }
/* Aside of plain sections: hierarchy by space, no cards */
.h-aside { display: flex; flex-direction: column; gap: 22px; min-width: 0; }
.h-aside section { display: flex; flex-direction: column; gap: 8px; }
.h-aside .item { display: flex; align-items: center; gap: 8px; font-size: var(--fs-small); color: var(--fg-2); min-width: 0; }
.h-aside .item .mono { color: var(--fg); }
/* Review: three steps like a pull request */
.h-steps { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
.h-step { display: flex; flex-direction: column; gap: 8px; padding: 0; border: 0; background: none; text-align: left; cursor: pointer; color: var(--fg-3); font: inherit; }
.h-step::before { content: ''; height: 3px; border-radius: var(--r-full); background: var(--bg-4); }
.h-step.done::before { background: var(--fg-3); }
.h-step.on::before { background: var(--fg); }
.h-step .lbl { display: flex; align-items: center; gap: 8px; font-size: var(--fs-small); }
.h-step .n { display: inline-grid; place-items: center; min-width: 18px; height: 18px; padding: 0 5px; border-radius: var(--r-full); background: var(--bg-3); color: var(--fg-2); font-variant-numeric: tabular-nums; }
.h-step.on { color: var(--fg); }
.h-step.done { color: var(--fg-2); }
.h-step .sub { margin-left: 2px; color: var(--fg-3); font-variant-numeric: tabular-nums; }
.h-pane[hidden] { display: none !important; }
.frow .h-mode { height: 18px; padding: 0 5px; font-family: var(--sans); }
.frow { grid-template-columns: 16px minmax(0, 1fr) auto; }
.frow .xmark { color: var(--fg-3); width: 13px; height: 13px; }
/* An executable or sensitive item: what it does, its exact command, its own switch. Nothing preselected. */
.x-group { display: flex; flex-direction: column; gap: 8px; }
.x-group-head { display: flex; align-items: center; gap: 8px; padding: 0 4px; }
.x-item { display: grid; grid-template-columns: 32px minmax(0, 1fr) auto; gap: 14px; padding: 14px 16px; border-radius: var(--r-lg); border: 1px solid var(--line); background: var(--bg-2); }
.x-item.on { border-color: var(--line-3); }
.x-ico { width: 32px; height: 32px; display: grid; place-items: center; border-radius: var(--r); background: var(--bg-3); color: var(--fg-2); }
.x-main { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.x-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: var(--fs-body); font-weight: var(--fw-strong); color: var(--fg); }
.x-what { font-size: var(--fs-small); color: var(--fg-2); line-height: 1.5; margin: 0; }
.x-cmd { display: flex; align-items: flex-start; gap: 8px; padding: 8px 10px; border-radius: var(--r); background: var(--bg-1); border: 1px solid var(--line); font-family: var(--mono); font-size: var(--fs-small); color: var(--fg); white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.5; }
.x-cmd .p { color: var(--fg-3); user-select: none; }
.x-why { margin: 0; padding-left: 10px; box-shadow: inset 2px 0 0 var(--line-2); font-size: var(--fs-small); color: var(--fg-2); line-height: 1.5; }
.x-why .who { color: var(--fg-3); }
.x-facts { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 0; font-size: var(--fs-small); color: var(--fg-3); }
.x-facts > * + *::before { content: '·'; margin: 0 7px; color: var(--fg-3); }
.x-side { display: flex; flex-direction: column; align-items: flex-end; gap: 8px; min-width: 132px; }
.x-accept { display: inline-flex; align-items: center; gap: 10px; border: 0; background: none; padding: 0; cursor: pointer; font: inherit; font-size: var(--fs-small); color: var(--fg-2); }
.x-accept .st { display: inline-grid; text-align: right; }
.x-accept .st > span { grid-area: 1 / 1; }
.x-accept .st > .y { visibility: hidden; color: var(--fg); }
.x-item.on .x-accept .st > .y { visibility: visible; }
.x-item.on .x-accept .st > .n { visibility: hidden; }
.x-cons { font-size: var(--fs-small); color: var(--fg-3); text-align: right; max-width: 200px; line-height: 1.45; }
.x-cons .y { display: none; }
.x-item.on .x-cons .y { display: inline; }
.x-item.on .x-cons .n { display: none; }
.x-more[hidden] { display: none; }
.x-tally { display: flex; align-items: center; gap: 10px; font-size: var(--fs-small); color: var(--fg-2); font-variant-numeric: tabular-nums; }
/* Library cards: a large preview of the tree the harness adds, then the name and two lines */
.lib-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
.lib-card { display: flex; flex-direction: column; border-radius: var(--r-xl); border: 1px solid var(--line); background: var(--bg-2); overflow: hidden; cursor: pointer; transition: border-color var(--dur-fast), transform var(--dur) var(--ease-out); color: inherit; text-decoration: none; }
.lib-card:hover { border-color: var(--line-3); transform: translateY(-1px); }
.lib-card[hidden] { display: none; }
.lib-prev { position: relative; height: 168px; padding: 14px 16px; background: var(--bg-1); border-bottom: 1px solid var(--line); overflow: hidden; font-family: var(--mono); font-size: var(--fs-small); line-height: 22px; color: var(--fg-2); }
.lib-prev::after { content: ''; position: absolute; left: 0; right: 0; bottom: 0; height: 44px; background: linear-gradient(to bottom, transparent, var(--bg-1)); pointer-events: none; }
.lib-prev .ln { display: flex; align-items: center; gap: 7px; white-space: nowrap; padding-left: calc(var(--d, 0) * 16px); }
.lib-prev .ln .ico { width: 13px; height: 13px; color: var(--fg-3); }
.lib-prev .ln.dir { color: var(--fg); }
.lib-prev .ln .x { margin-left: 2px; color: var(--fg-3); width: 12px; height: 12px; }
.lib-body { display: flex; flex-direction: column; gap: 6px; padding: 14px 16px 16px; }
.lib-name { display: flex; align-items: center; gap: 8px; min-width: 0; }
.lib-name .mono { font-size: var(--fs-body); color: var(--fg); }
.lib-desc { margin: 0; font-size: var(--fs-small); line-height: 1.5; color: var(--fg-2); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: 39px; }
.lib-foot { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 4px; font-size: var(--fs-small); color: var(--fg-3); }
.trust { display: inline-flex; align-items: center; gap: 5px; font-size: var(--fs-small); color: var(--fg-2); white-space: nowrap; }
.trust .ico { width: 13px; height: 13px; }
.trust.rev .ico { color: var(--ok); }
.filter-wrap { position: relative; }
.filter-wrap > .menu { position: absolute; right: 0; top: calc(100% + 4px); z-index: 10; min-width: 200px; display: none; }
.filter-wrap.open > .menu { display: flex; }
.menu-item .chk { width: 14px; height: 14px; margin-left: auto; color: var(--fg-2); visibility: hidden; }
.menu-item.on .chk { visibility: visible; }
/* Harness detail: a wide main column and a narrow metadata column */
.hd-grid { display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: 40px; align-items: start; min-height: 0; }
.hd-meta { display: flex; flex-direction: column; gap: 0; }
.hd-meta .mrow { display: grid; grid-template-columns: 96px minmax(0, 1fr); gap: 10px; padding: 9px 0; border-bottom: 1px solid var(--line); font-size: var(--fs-small); }
.hd-meta .mrow > :first-child { color: var(--fg-3); }
.hd-meta .mrow > :last-child { color: var(--fg); min-width: 0; }
.cmd-box { display: inline-flex; align-items: center; gap: 4px; height: var(--control-h); padding: 0 4px 0 12px; border-radius: var(--r); border: 1px solid var(--line-2); background: var(--bg-1); font-family: var(--mono); font-size: var(--fs-small); color: var(--fg); white-space: nowrap; min-width: 0; }
.cmd-box .p { color: var(--fg-3); }
.cmd-box .txt { overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.copy-btn { font-family: var(--sans); }
.copy-btn .st { display: inline-grid; }
.copy-btn .st > span { grid-area: 1 / 1; }
.copy-btn .st > .y { visibility: hidden; }
.copy-btn.done .st > .y { visibility: visible; }
.copy-btn.done .st > .n { visibility: hidden; }
.risk { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 2px 24px; }
.risk-row { display: grid; grid-template-columns: 18px minmax(0, 1fr); gap: 10px; padding: 8px 0; font-size: var(--fs-small); color: var(--fg-2); line-height: 1.5; border-bottom: 1px solid var(--line); }
.risk-row .ico { width: 16px; height: 16px; margin-top: 1px; color: var(--fg-3); }
.risk-row b { font-weight: var(--fw-strong); color: var(--fg); }
.metric { display: grid; grid-template-columns: 150px minmax(0, 1fr) 210px; gap: 16px; align-items: center; padding: 10px 0; border-bottom: 1px solid var(--line); }
.metric:last-child { border-bottom: 0; }
.metric .lbl { display: flex; flex-direction: column; gap: 2px; font-size: var(--fs-small); color: var(--fg); }
.metric .lbl .hint { color: var(--fg-3); }
.mbars { display: flex; flex-direction: column; gap: 5px; }
.mbar { display: grid; grid-template-columns: 86px minmax(0, 1fr) 64px; gap: 10px; align-items: center; font-size: var(--fs-small); color: var(--fg-3); }
.mbar .v { text-align: right; color: var(--fg-2); font-variant-numeric: tabular-nums; }
.mbar.with .v { color: var(--fg); }
.mbar .bar { height: 8px; }
.mbar.with .bar > i { background: var(--accent); }
.mbar.without .bar > i { background: var(--fg-3); }
.metric .verdict { font-size: var(--fs-small); color: var(--fg-2); line-height: 1.45; }
.metric .verdict b { font-weight: var(--fw-strong); color: var(--fg); }
.brings { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 20px 28px; }
.bring { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.bring-head { display: flex; align-items: center; gap: 8px; }
.bring-head .ico { color: var(--fg-3); }
.bring .lit { display: flex; align-items: center; gap: 8px; font-size: var(--fs-small); color: var(--fg-2); min-width: 0; }
.bring .lit .mono { color: var(--fg); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.bring p { margin: 0; font-size: var(--fs-small); color: var(--fg-3); line-height: 1.45; }
.vers { display: flex; flex-direction: column; }
.ver { display: grid; grid-template-columns: 44px minmax(0, 1fr); gap: 10px; padding: 7px 0; font-size: var(--fs-small); color: var(--fg-2); }
.ver .v { color: var(--fg); font-variant-numeric: tabular-nums; }
.ver .wait { display: inline-flex; align-items: center; gap: 6px; color: var(--fg-2); }
.ver .wait .ico { width: 13px; height: 13px; color: var(--fg-3); }
/* The mockup's own controls: not product UI */
.mock-ctl { position: fixed; left: 50%; bottom: 12px; transform: translateX(-50%); z-index: 100; display: flex; align-items: center; gap: 6px; padding: 6px; border-radius: var(--r-full); background: var(--bg-2); border: 1px solid var(--line-3); box-shadow: var(--shadow-pop); font-family: var(--sans); font-size: var(--fs-small); color: var(--fg-2); }
.mock-ctl .lbl { padding: 0 8px 0 10px; color: var(--fg-3); }
.mock-ctl .btn { height: 30px; }
.mock-ctl .sep { width: 1px; height: 20px; background: var(--line-2); }
.mock-ctl select { appearance: none; height: 30px; padding: 0 10px; border-radius: var(--r-full); border: 1px solid var(--line-2); background: var(--bg-3); color: var(--fg); font: inherit; font-size: var(--fs-small); }
.clean .mock-ctl { display: none; }
'''

SCREENS = [
  ('DesktopHarness.html', 'MobileHarness.html', 'Pestaña Arneses'),
  ('DesktopHarnessReview.html', 'MobileHarnessReview.html', 'Revisar actualización'),
  ('DesktopHarnesses.html', 'MobileHarnesses.html', 'Biblioteca'),
  ('DesktopHarnessDetail.html', 'MobileHarnessDetail.html', 'Detalle de un arnés'),
  ('DesktopHarnessNewProject.html', None, 'Nuevo proyecto con arnés'),
]

JS = r'''
(function () {
  if (/[?&]clean/.test(location.search)) document.documentElement.classList.add('clean');
  var light = function () { return location.hash === '#light'; };
  function sync() {
    var b = document.getElementById('mock-theme');
    if (b) b.lastChild.textContent = light() ? 'Claro' : 'Oscuro';
    document.body.style.background = light() ? 'var(--bg)' : '';
  }
  addEventListener('hashchange', sync);
  addEventListener('DOMContentLoaded', sync);
  document.addEventListener('click', function (e) {
    var a = e.target.closest('a[href$=".html"]');
    if (a && location.hash) { e.preventDefault(); location.href = a.getAttribute('href') + location.hash + location.search; return; }
    if (e.target.closest('#mock-theme')) { location.hash = light() ? 'dark' : 'light'; }
    // any [data-menu] button opens the .menu beside it; a click elsewhere closes it
    var m = e.target.closest('[data-menu]');
    document.querySelectorAll('.h-menu-wrap.open, .filter-wrap.open').forEach(function (w) { if (!m || w !== m.parentElement) w.classList.remove('open'); });
    if (m) { m.parentElement.classList.toggle('open'); e.stopPropagation(); }
    var c = e.target.closest('.copy-btn');
    if (c) { c.classList.add('done'); setTimeout(function () { c.classList.remove('done'); }, 1600); }
  });
  window.mockGo = function (sel) { location.href = sel.value + location.hash + location.search; };
})();
'''


def controls(current, phone):
  opts = []
  for d, m, name in SCREENS:
    target = m if phone and m else d
    sel = ' selected' if current in (d, m) else ''
    opts.append(f'<option value="{target}"{sel}>{name}</option>')
  other = None
  for d, m, _ in SCREENS:
    if current == d: other = m
    if current == m: other = d
  dev = ''
  if other:
    dev = (f'<a class="btn btn-ghost btn-sm" href="{other}">{ico("monitor" if phone else "phone", "ico ico-sm")}'
           f'{"Escritorio" if phone else "Móvil"}</a>')
  else:
    dev = '<span class="lbl">sin versión móvil</span>'
  return (f'<div class="mock-ctl" data-theme="dark" role="toolbar" aria-label="Controles de la maqueta"><span class="lbl">Maqueta</span>'
          f'<select aria-label="Pantalla" onchange="mockGo(this)">{"".join(opts)}</select><span class="sep"></span>'
          f'<button type="button" id="mock-theme" class="btn btn-ghost btn-sm">{ico("moon", "ico ico-sm")}<span>Oscuro</span></button>'
          f'<span class="sep"></span>{dev}</div>')


def write(name, html, out_dirs):
  for d in out_dirs:
    with open(os.path.join(d, name), 'w') as f:
      f.write(html)
  print('wrote', name)


def finish(name, html, extra_js='', phone=False):
  """Adds the page CSS, the mockup controls and the scripts to a page built with common.page()."""
  html = html.replace('</style>', CSS + '</style>', 1)
  html = html.replace('<script>t()</script>', controls(name, phone) + '\n<script>t()</script>\n<script>' + JS + extra_js + '</script>')
  html = html.replace('.mock-ctl" data-theme="dark"', '.mock-ctl" data-theme="dark"')
  return html
