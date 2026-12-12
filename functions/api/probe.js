// POST /api/probe — liveness check for bookmark URLs (admin only).
// Body: { items: [{ id, url }] } (max 25 per call, client batches).
// Returns { results: [{ id, status, code }] } with status:
//   alive   — reachable (2xx/3xx, or 401/403 = site is up, just restricted)
//   dead    — 404 / 410 (very likely gone), EXCEPT SPA-shell false 404s:
//             some single-page-app servers answer client routes with
//             HTTP 404 plus the full app shell (browser renders fine).
//             Those downgrade to 'unknown' — see isSpaShell404 below,
//             kept in sync with scripts/link-check.mjs (issue #6).
//   unknown — timeout, network error, 5xx, blocked host (NOT proof of death)
//
// SSRF hardening: probing goes through safeFetch() (functions/_ssrf.js)
// — redirects are followed manually, at most 5 hops, and every hop
// target is re-validated; a hop into loopback / private / reserved
// space aborts the probe and reports 'unknown' (never 'dead': a
// blocked hop says nothing about whether the site itself is gone).
// Rate limiting: this endpoint previously had no KV limiter (only the
// login requirement and the 25-item batch cap), so the same isomorphic
// gate as login/icon is applied per IP: "rl:probe:<ip>", 15-min
// window, 15-min lock, 30 calls per window (30 x 25 = 750 URLs — far
// above any hand-run liveness sweep, far below an abuse loop).
import { json, isAuthed, sameOriginOk } from '../_auth.js';
import { assertSafeUrl, safeFetch, rateLimited, readBodyLimited } from '../_ssrf.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

// SPA-shell false-404 detector — copy of scripts/link-check.mjs
// isSpaShell404; change both together (tests/link-check.test.mjs
// covers both). True only for a full app shell: mount point +
// external script + sane title + no error wording in visible text.
export function isSpaShell404(status, contentType, text) {
  if (status !== 404 && status !== 410) return false;
  if (!/text\/html/i.test(contentType || '')) return false;
  if (!text || text.length < 1024) return false;
  if (!/id=["'](app|root|__next|__nuxt)["']/.test(text)) return false;
  if (!/<script[^>]+src=["'][^"']+["']/i.test(text)) return false;
  const title = (text.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1] || '';
  if (!title.trim()) return false;
  if (/404|410|not\s*found|页面不存在|找不到|已删除|gone/i.test(title)) return false;
  const visible = text
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  if (/404|410|not\s*found|页面不存在|找不到页面|页面已删除|page\s+gone/i.test(visible)) return false;
  return true;
}

async function probeOne(item) {
  let u;
  try { u = assertSafeUrl(item.url); } catch {
    // Original mapping preserved: unparseable -> 'dead', parseable
    // but unsafe (protocol / blocked host) -> 'unknown'.
    let parseable = true;
    try { new URL(item.url); } catch { parseable = false; }
    return { id: item.id, status: parseable ? 'unknown' : 'dead', code: 0 };
  }
  try {
    const r = await safeFetch(u.toString(), {
      method: 'GET',
      headers: { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml,*/*' },
    }, { timeoutMs: 6000 });
    const s = r.status;
    if (s === 404 || s === 410) {
      // Read the body (capped) to tell a real error page from an
      // SPA shell served with a bogus 404 status (issue #6).
      let text = '';
      try {
        const buf = await readBodyLimited(r, { maxBytes: 256 * 1024, timeoutMs: 6000 });
        text = new TextDecoder('utf-8', { fatal: false }).decode(buf);
      } catch { /* unreadable/oversized body: keep the dead verdict */ }
      if (isSpaShell404(s, r.headers.get('content-type'), text)) {
        return { id: item.id, status: 'unknown', code: s };
      }
      return { id: item.id, status: 'dead', code: s };
    }
    try { if (r.body) await r.body.cancel(); } catch { /* ignore */ }
    if (s >= 200 && s < 400) return { id: item.id, status: 'alive', code: s };
    if (s === 401 || s === 403) return { id: item.id, status: 'alive', code: s };
    return { id: item.id, status: 'unknown', code: s };
  } catch (e) {
    // SsrfError (a redirect hop was blocked / too many redirects) and
    // network/timeout errors alike: 'unknown', never 'dead'. For an
    // over-redirect chain keep the last redirect status as the code.
    const code = e && e.name === 'SsrfError' && e.status ? e.status : 0;
    return { id: item.id, status: 'unknown', code };
  }
}

export async function onRequestPost({ request, env }) {
  if (!env.NAV_KV) return json({ error: 'KV binding NAV_KV missing' }, 500);
  if (!sameOriginOk(request)) return json({ error: 'cross-origin request rejected' }, 403);
  if (!(await isAuthed(request, env))) return json({ error: 'unauthorized' }, 401);
  if (await rateLimited(env, request, { scope: 'probe', limit: 30 })) {
    return json({ error: 'too many attempts, try again in 15 minutes' }, 429);
  }
  let body;
  try { body = await request.json(); } catch { return json({ error: 'bad json' }, 400); }
  if (!body || typeof body !== 'object') return json({ error: 'bad json' }, 400);
  // 畸形条目（null / 数字 / 字符串）先滤掉：probeOne 会读 item.id /
  // item.url，一条 null 就能让整批请求抛 TypeError 直接 500（站长在
  // 后台点「链接测活」时整批无结果）。只留普通对象条目再切片。
  const items = Array.isArray(body.items)
    ? body.items.filter((it) => it && typeof it === 'object' && !Array.isArray(it)).slice(0, 25)
    : [];
  const queue = [...items];
  const results = [];
  const workers = Array.from({ length: 6 }, async () => {
    while (queue.length) {
      const it = queue.shift();
      results.push(await probeOne(it));
    }
  });
  await Promise.all(workers);
  return json({ results });
}
