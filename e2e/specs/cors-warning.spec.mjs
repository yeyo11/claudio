// Settings → Access & safety: the warning about an ignored CORS wildcard opens and closes with the
// saved mode, and neither save moves what is under the card (invariant I4). The wrapper of the suite
// has no wildcard, so the page is handed the status as a wrapper with one would answer it. The suite
// shares one wrapper, so the mode and the token are put back whatever fails.
const TOKEN_KEY = 'claudio.token';

const WILDCARD = `(() => {
  const native = window.fetch;
  window.fetch = async (input, init) => {
    const res = await native(input, init);
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href);
    if (!res.ok || !url.pathname.endsWith('/api/security/auth')) return res;
    const body = await res.clone().json().catch(() => null);
    if (!body) return res;
    return new Response(JSON.stringify({ ...body, corsWildcardIgnored: body.mode === 'none' }), { status: res.status, statusText: res.statusText, headers: res.headers });
  };
})();`;

export default async ({ page, api, check }) => {
  const created = await api.post('/security/token', {});
  const token = created.body?.token;
  check(typeof token === 'string' && token.length > 0, `a token was generated (${created.status})`);
  const guarded = (method, path, body) =>
    fetch(`${api.baseUrl}/api${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  const removeScript = await page.onNewDocument(WILDCARD);
  // 'shown', 'held' (its room is kept, nothing of it shows) or 'closed'
  const warning = `(()=>{const a=[...document.querySelectorAll('[data-setting="access.mode"] .settings-reveal .alert-warn')].find((x)=>x.textContent.includes('Wildcard origin ignored'));if(!a)return 'closed';const r=a.closest('.settings-reveal');return r.classList.contains('is-open')?'shown':r.classList.contains('is-held')?'held':'closed'})()`;
  // How far the token card sits under the mode card: what a warning that folds would change
  const below = () => page.eval(`const top=(s)=>document.querySelector('[data-setting="'+s+'"]').getBoundingClientRect().top;return Math.round(top('access.token')-top('access.mode'))`);
  const save = async (mode, expected) => {
    await page.click('[data-setting="access.mode"] [role=radio]', mode);
    await page.click('[data-setting="access.mode"] button[type=submit]', undefined, 600);
    if (await page.eval(`return !!document.querySelector('[role=dialog],[role=alertdialog]')`)) await page.click('[role=dialog] button, [role=alertdialog] button', 'Turn it on', 600);
    await page.waitFor(`return ${warning}===${JSON.stringify(expected)}`, { label: `the warning ${expected} after saving ${mode}` });
    // Past the reveal's own transition, so a collapse would have happened
    await page.waitFor(`return document.getAnimations().every((a)=>a.playState!=='running'||a.effect?.getTiming().iterations===Infinity)`, { label: 'the page at rest' });
  };

  try {
    await page.goto('/settings', 300);
    await page.eval(`localStorage.setItem(${JSON.stringify(TOKEN_KEY)}, ${JSON.stringify(token)}); return true`);
    await page.goto('/settings/access', 0);
    await page.waitFor(`return ${warning}==='shown'`, { label: 'the wildcard warning', timeout: 60_000 });
    const start = await below();

    await save('Token', 'held');
    const afterToken = await below();
    check(afterToken === start, `saving a mode that ends the warning moves nothing under the card (${start} → ${afterToken})`);

    await save('None', 'shown');
    const afterNone = await below();
    check(afterNone === start, `saving back to None fills the room it kept (${start} → ${afterNone})`);
  } finally {
    await removeScript();
    await guarded('PUT', '/security/auth', { mode: 'none' });
    await guarded('DELETE', '/security/token');
    await page.eval(`localStorage.removeItem(${JSON.stringify(TOKEN_KEY)}); return true`).catch(() => {});
  }
  const restored = await api.get('/security/auth');
  check(restored.body.mode === 'none' && !restored.body.tokenSet, 'the wrapper is left open and without a token');
};
