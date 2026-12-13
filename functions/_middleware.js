// functions/_middleware.js — /api/* 假活兜底（2026-12-13 全量检查修复）
// 问题：不存在的 /api/* 路径、或已知接口用错方法（如 GET 打 POST-only 的
// /api/setup、/api/health），在 Pages 文件路由下会落到 SPA 单页回退，
// 回 200 + 首页 HTML——只看状态码的探活/导入会被骗，拿到 HTML 当 JSON
// 解析也必失败。修法：/api/* 的响应若是 HTML（说明没进任何真接口、是
// 单页回退的壳），一律改回真 404 JSON。真接口的 JSON/图片/流响应原样放行。
export async function onRequest(context) {
  const res = await context.next();
  const url = new URL(context.request.url);
  if (url.pathname.startsWith('/api/')) {
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('text/html')) {
      return new Response(JSON.stringify({ error: 'not_found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    }
  }
  return res;
}
