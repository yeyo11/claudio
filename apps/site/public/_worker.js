// Byte ranges for the recordings. Cloudflare Pages answers a `Range` request with the whole file and
// 200, and Safari will not play a video from a server that does (docs/site.md, "Deployment"). This
// worker runs only for the paths _routes.json names, cuts the range out of the file Pages holds and
// answers 206. Every clip is under 2 MB, so reading one whole to cut it costs nothing worth saving.
const RANGE = /^bytes=(\d*)-(\d*)$/;

export default {
  async fetch(request, env) {
    const range = request.headers.get('Range');
    const headers = new Headers(request.headers);
    headers.delete('Range');
    const asset = await env.ASSETS.fetch(new Request(request.url, { method: request.method, headers }));
    if (asset.status !== 200) return asset;

    const out = new Headers(asset.headers);
    out.set('Accept-Ranges', 'bytes');
    const match = range ? RANGE.exec(range.trim()) : null;
    // No range, a HEAD, or a form this worker does not cut (several ranges): the whole file
    if (!match || request.method !== 'GET' || (match[1] === '' && match[2] === '')) {
      return new Response(request.method === 'HEAD' ? null : asset.body, { status: 200, headers: out });
    }

    const bytes = await asset.arrayBuffer();
    const size = bytes.byteLength;
    // `bytes=-N` is the last N bytes; `bytes=A-` runs to the end
    let start = match[1] === '' ? Math.max(0, size - Number(match[2])) : Number(match[1]);
    let end = match[1] === '' || match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
    if (start >= size || start > end) {
      out.set('Content-Range', `bytes */${size}`);
      out.delete('Content-Length');
      return new Response(null, { status: 416, headers: out });
    }
    out.set('Content-Range', `bytes ${start}-${end}/${size}`);
    out.set('Content-Length', String(end - start + 1));
    return new Response(bytes.slice(start, end + 1), { status: 206, headers: out });
  },
};
