#!/usr/bin/env node
// link-check.mjs — 每周自动测活（GitHub Actions 定时跑，见 .github/workflows/link-check.yml）
// 拉公开端 /api/config 的链接逐条探活：404/410 记「疑似失效」，其余异常
// 记「无法判定」（与后台一键测活同口径，无法判定≠死了）。结果写 markdown
// 到 stdout 并在有疑似失效时以退出码 2 结束，工作流据此开 issue 留痕。
// 只测公开链接：私密分类/链接不下发到公开端，Actions 也拿不到——私密部分
// 仍靠后台一键测活（登录后全量）。绝不自动删链接：删收藏是站长的事，
// 自动化只负责发现+留痕。
//
// SPA 假 404（v2.2.1，issue #6 实测）：有些单页应用站服务端配置有误，
// 客户端路由（如 /cfip）返回 HTTP 404 却带完整应用外壳，浏览器照常
// 渲染、功能正常。只看状态码会误报失效。故 404/410 时读正文（上限
// 256KB）：若是完整 SPA 外壳（应用挂载点+外链脚本+正常标题、正文无
// 错误页字样），降为「无法判定」并注明，不开失效 issue；真错误页
// （标题/正文写明 404/页面不存在，或无外壳特征）仍记疑似失效。
// 同一判定在 functions/api/probe.js 有一份副本（后台一键测活同口径），
// 改这里必须同步改那边，tests/link-check.test.mjs 双边覆盖。
import { pathToFileURL } from 'node:url';

export function isSpaShell404(status, contentType, text) {
  if (status !== 404 && status !== 410) return false;
  if (!/text\/html/i.test(contentType || '')) return false;
  if (!text || text.length < 1024) return false;
  // 应用挂载点（Vue/React/Next/Nuxt 常见）+ 外链脚本 = 完整应用外壳
  if (!/id=["'](app|root|__next|__nuxt)["']/.test(text)) return false;
  if (!/<script[^>]+src=["'][^"']+["']/i.test(text)) return false;
  const title = (text.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1] || '';
  if (!title.trim()) return false;
  if (/404|410|not\s*found|页面不存在|找不到|已删除|gone/i.test(title)) return false;
  // 去掉脚本/样式后看可见正文：真错误页会把错误写在正文里；
  // SPA 外壳可见正文通常为空（内容靠 JS 渲染）。脚本里的 chunk 名
  // 含 404 之类字样不算数，所以必须先剥脚本再查。
  const visible = text
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  if (/404|410|not\s*found|页面不存在|找不到页面|页面已删除|page\s+gone/i.test(visible)) return false;
  return true;
}

async function readCapped(res, maxBytes = 256 * 1024) {
  if (!res.body || typeof res.body.getReader !== 'function') return '';
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) { try { await reader.cancel(); } catch { /* 忽略 */ } break; }
      chunks.push(value);
    }
  } catch { /* 读一半断了就用已读到的 */ }
  const buf = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
  return new TextDecoder('utf-8', { fatal: false }).decode(buf);
}

async function main() {
  const base = (process.env.NAV_SITE_URL || '').replace(/\/+$/, '');
  if (!base) { console.log('未配置仓库 Secret NAV_SITE_URL，跳过自动测活。'); process.exit(0); }

  const cfgRes = await fetch(base + '/api/config', { headers: { 'user-agent': 'ym-nav-link-check/1.0' } });
  if (!cfgRes.ok) { console.error(`拉取公开配置失败 HTTP ${cfgRes.status}`); process.exit(1); }
  const { config } = await cfgRes.json();
  const links = (config.sections || []).flatMap((s) => (s.links || []).map((l) => ({ sec: s.title, ...l })));
  console.log(`公开链接共 ${links.length} 条，开始测活…`);

  const dead = [], unknown = [];
  let alive = 0, idx = 0;
  async function probe(l) {
    let u;
    try { u = new URL(l.url); } catch { unknown.push({ ...l, why: '网址格式不对' }); return; }
    // 跳过内网/本机地址：Actions 不该去探这类目标
    if (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(u.hostname) || u.hostname.endsWith('.local')) {
      unknown.push({ ...l, why: '内网/本机地址，未测' }); return;
    }
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 10000);
      let r, shell404 = false;
      try {
        r = await fetch(l.url, { method: 'GET', redirect: 'follow', signal: ctl.signal, headers: { 'user-agent': 'ym-nav-link-check/1.0 (+link check)' } });
        if (r.status === 404 || r.status === 410) {
          const text = await readCapped(r);
          shell404 = isSpaShell404(r.status, r.headers.get('content-type'), text);
        } else {
          try { if (r.body) await r.body.cancel(); } catch { /* 忽略 */ }
        }
      } finally { clearTimeout(timer); }
      if (shell404) unknown.push({ ...l, why: `HTTP ${r.status} 但返回完整单页应用外壳，疑似对方站服务端误报状态码，浏览器可正常打开` });
      else if (r.status === 404 || r.status === 410) dead.push({ ...l, why: `HTTP ${r.status}` });
      else if (r.status >= 500) unknown.push({ ...l, why: `HTTP ${r.status}` });
      else alive++;
    } catch (e) {
      unknown.push({ ...l, why: e && e.name === 'AbortError' ? '超时 10s' : '连不上' });
    }
  }
  await Promise.all(Array.from({ length: 10 }, async () => {
    while (idx < links.length) await probe(links[idx++]);
  }));

  console.log(`\n测活完成：正常 ${alive} · 疑似失效 ${dead.length} · 无法判定 ${unknown.length}（共 ${links.length}）`);
  if (dead.length) {
    console.log('\n## 疑似失效（明确 404/410，建议站长确认后删除或换址）\n');
    for (const l of dead) console.log(`- [${l.sec}] ${l.name} — ${l.url}（${l.why}）`);
  }
  if (unknown.length) {
    console.log(`\n## 无法判定（${unknown.length} 条，不等于死了，仅供参考）\n`);
    for (const l of unknown.slice(0, 30)) console.log(`- [${l.sec}] ${l.name} — ${l.url}（${l.why}）`);
    if (unknown.length > 30) console.log(`- …其余 ${unknown.length - 30} 条略`);
  }
  process.exit(dead.length ? 2 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
