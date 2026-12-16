// Settings → Access & safety: while the server reports an ignored CORS wildcard, a warn line sits
// under the authentication-mode selector. The wrapper of the suite has no wildcard, so the page is
// handed the status as a wrapper with one would answer it.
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

export default async ({ page, check }) => {
  const removeScript = await page.onNewDocument(WILDCARD);
  try {
    await page.goto('/settings/access', 0);
    await page.waitFor(
      `return [...document.querySelectorAll('[data-setting="access.mode"] [data-note="cors-wildcard"]')].some((x)=>x.textContent.includes('Wildcard origin ignored'))`,
      { label: 'the wildcard note', timeout: 60_000 },
    );
    const icon = await page.eval(`return !!document.querySelector('[data-setting="access.mode"] [data-note="cors-wildcard"] .text-warn svg')`);
    check(icon, 'the note carries the warn icon beside its word');
  } finally {
    await removeScript();
  }
};
