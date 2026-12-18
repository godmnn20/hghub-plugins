// HGhub plugin: 黄果短剧 AI 站 (huangguoai.com)
// 解析官网 HTML：栏目列表 / 搜索 / 详情选集。作品 ID 为数字，
// 选集 URL 为 /video/<id>/<集号>/。播放先尝试从集页提取直链
// （m3u8/mp4），提取不到则 external 打开官网集页播放，不伪造地址。
// 注意：首页卡片链接是 /drama/<标题>/ 且实测 404，故首页分区改从
// 列表页（/latest/、/ranks/hot/、/original/）取卡片（/video/<id>/）。

export const meta = {
  id: 'com.huangguoai',
  name: '黄果短剧（AI站）',
  version: '1.0.1',
  protocol: 1,
  description: '黄果短剧 AI 站（huangguoai.com）点播源',
  homepage: 'https://huangguoai.com/',
  updateUrl: 'https://raw.githubusercontent.com/godmnn20/hghub-plugins/main/manifest.json',
  mature: true,
  linkDomains: ['huangguoai.com', 'www.huangguoai.com'],
  defaultHeaders: { Referer: 'https://huangguoai.com/' },
  requires: [{ type: 'api', name: 'html.parse' }],
};

const BASE = 'https://huangguoai.com';
const UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

// 实测栏目路径
const CATEGORIES = [
  { id: 'latest', label: '最近上新', path: '/latest/' },
  { id: 'hot', label: '热播短剧', path: '/ranks/hot/' },
  { id: 'original', label: '黄果原创', path: '/original/' },
  { id: 'ai-duanju', label: 'AI短剧', path: '/ai-duanju/' },
  { id: 'ai-manju', label: 'AI漫剧', path: '/ai-manju/' },
];
const catPath = (id) => (CATEGORIES.find((c) => c.id === id) || CATEGORIES[0]).path;

function cleanText(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function absUrl(u) {
  if (!u) return null;
  const s = String(u).trim();
  if (!s || s.startsWith('blob:') || s.startsWith('data:') || s.startsWith('javascript:')) return null;
  try {
    const url = new URL(s, BASE + '/');
    if (url.protocol === 'http:') url.protocol = 'https:';
    if (url.protocol !== 'https:') return null;
    return url.href;
  } catch {
    return null;
  }
}

function coverFromImg(img) {
  if (!img) return null;
  for (const attr of ['data-src', 'data-original', 'data-lazy-src', 'src']) {
    const v = absUrl(img.attr(attr));
    if (v && !/placeholder|card-views|notice\.svg/i.test(v)) return v;
  }
  return null;
}

// 卡片容器：从作品链接向上找包含评分/集数文字的祖先
function cardContainer(link) {
  let node = link;
  let best = link;
  for (let i = 0; i < 5 && node && node.parent && node.parent(); i++) {
    node = node.parent();
    const t = node.text();
    if (t.length > 400) break;
    // 祖先里出现别的作品链接，说明爬出了卡片范围
    const ids = new Set();
    for (const a of node.select('a[href^="/video/"]')) {
      const m = String(a.attr('href') || '').match(/^\/video\/(\d+)\/?$/);
      if (m) ids.add(m[1]);
    }
    if (ids.size > 1) break;
    if (/分|更新至|全\d+集/.test(t)) best = node;
  }
  return best;
}

function parseCards(doc) {
  const seen = new Set();
  const items = [];
  for (const link of doc.select('a[href^="/video/"]')) {
    const m = String(link.attr('href') || '').match(/^\/video\/(\d+)\/?$/);
    if (!m) continue;
    const id = m[1];
    if (seen.has(id)) continue;
    const img = link.first('img');
    const aria = link.attr('aria-label') || '';
    const ariaTitle = aria.match(/《(.+?)》/);
    let title = cleanText((img && img.attr('alt')) || (ariaTitle && ariaTitle[1]) || '');
    const container = cardContainer(link);
    if (!title) {
      const h3 = container.first('h3');
      title = cleanText(h3 && h3.text());
    }
    if (!title) continue;
    seen.add(id);

    const item = { id, title: title.slice(0, 200), type: 'short' };
    const cover = coverFromImg(img) || coverFromImg(container.first('img'));
    if (cover) item.cover = cover;

    const text = container.text();
    const score = text.match(/(\d(?:\.\d)?)\s*分/);
    if (score) item.score = Number(score[1]);
    const updated = text.match(/更新至\s*(\d+)\s*集/);
    const total = text.match(/全\s*(\d+)\s*集/);
    if (total) {
      item.totalEpisodes = Number(total[1]);
      item.episodeCount = Number(total[1]);
      item.status = 'finished';
    }
    if (updated) {
      item.episodeCount = Number(updated[1]);
      item.status = 'ongoing';
    }
    const plays = text.match(/([\d.]+)\s*[Ww万]/);
    if (plays) item.stats = { plays: Math.round(Number(plays[1]) * 10000) };
    const badge = text.match(/(原创|新片|热播)/);
    if (badge) item.badge = badge[1];

    const tags = [];
    for (const a of container.select('a[href^="/tag/"]')) {
      const t = cleanText(a.text());
      if (t && t.length <= 30 && !tags.includes(t)) tags.push(t);
    }
    if (tags.length) item.tags = tags.slice(0, 20);
    items.push(item);
  }
  return items;
}

function nextCursor(doc, page) {
  for (const a of doc.select('a[href*="page="]')) {
    const m = String(a.attr('href') || '').match(/[?&]page=(\d+)/);
    if (m && Number(m[1]) === page + 1) return String(page + 1);
  }
  return null;
}

function pageOf(cursor) {
  const n = Number(cursor);
  return Number.isInteger(n) && n > 0 ? n : 1;
}

export default function (hg) {
  async function fetchPage(path, ctx) {
    const res = await hg.http.fetch({
      url: BASE + path,
      headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9' },
      responseType: 'text',
      signal: ctx && ctx.signal,
    });
    if (res.status === 404) throw new hg.PluginError('NOT_FOUND', '官网没有这个页面');
    if (!res.ok) throw new hg.PluginError('UPSTREAM_ERROR', `官网暂时不可用（${res.status}）`);
    if (typeof res.data !== 'string' || !res.data) {
      throw new hg.PluginError('UPSTREAM_CHANGED', '官网返回内容异常');
    }
    return { doc: hg.html.parse(res.data), html: res.data };
  }

  async function listPage(path, page, ctx) {
    const sep = path.includes('?') ? '&' : '?';
    const { doc } = await fetchPage(page > 1 ? `${path}${sep}page=${page}` : path, ctx);
    return { items: parseCards(doc), next: nextCursor(doc, page) };
  }

  return {
    home: {
      async getSections(params, ctx) {
        const defs = [
          { id: 'latest', title: '最近上新' },
          { id: 'hot', title: '热播短剧' },
          { id: 'original', title: '黄果原创' },
        ];
        const sections = [];
        for (const def of defs) {
          try {
            const { items } = await listPage(catPath(def.id), 1, ctx);
            if (items.length) {
              sections.push({ id: def.id, title: def.title, layout: 'grid', items: items.slice(0, 24), more: true });
            }
          } catch {
            // 单个栏目失败不拖垮首页
          }
        }
        if (!sections.length) throw new hg.PluginError('UPSTREAM_CHANGED', '首页栏目结构已变化');
        return { items: sections, next: null };
      },
      async listSection(params, ctx) {
        const page = pageOf(params && params.cursor);
        return listPage(catPath(String((params && params.sectionId) || 'latest')), page, ctx);
      },
    },

    catalog: {
      async getCategories() {
        return CATEGORIES.map((c) => ({ id: c.id, label: c.label }));
      },
      async list(params, ctx) {
        const page = pageOf(params && params.cursor);
        return listPage(catPath(String((params && params.categoryId) || 'latest')), page, ctx);
      },
    },

    search: {
      async search(params, ctx) {
        const query = cleanText(params && params.query);
        if (!query) return { items: [], next: null };
        const page = pageOf(params && params.cursor);
        try {
          return await listPage(`/search/video/${encodeURIComponent(query)}/`, page, ctx);
        } catch (e) {
          if (e && e.code === 'NOT_FOUND') return { items: [], next: null };
          throw e;
        }
      },
    },

    media: {
      async getDetail(params, ctx) {
        const id = String((params && params.id) || '');
        if (!/^\d+$/.test(id)) throw new hg.PluginError('INVALID_ARGUMENT', '作品 ID 不合法');
        const { doc } = await fetchPage(`/video/${id}/`, ctx);

        const h1 = doc.first('h1');
        const titleTag = doc.first('title');
        const title =
          cleanText(h1 && h1.text()) ||
          cleanText(titleTag && titleTag.text()).replace(/\s*-\s*短剧视频在线观看.*$/, '') ||
          id;
        const detail = { id, title: title.slice(0, 200), type: 'short' };

        const og = doc.first('meta[property="og:image"]');
        let cover = og ? absUrl(og.attr('content')) : null;
        if (!cover) {
          for (const img of doc.select('img')) {
            if (cleanText(img.attr('alt')) === title) {
              cover = coverFromImg(img);
              if (cover) break;
            }
          }
        }
        if (cover) detail.cover = cover;

        const text = doc.text();
        const score = text.match(/综合评分[^0-9]{0,4}(\d(?:\.\d)?)\s*分/) || text.match(/(\d(?:\.\d)?)\s*分/);
        if (score) detail.score = Number(score[1]);
        const date = text.match(/上线日期\s*(20\d{2})-\d{2}-\d{2}/);
        if (date) detail.year = Number(date[1]);
        const dur = text.match(/单集片长\s*(\d+):(\d{2})/);
        if (dur) detail.durationSec = Number(dur[1]) * 60 + Number(dur[2]);
        const plays = text.match(/播放次数\s*([\d.]+)\s*[Ww万]/);
        if (plays) detail.stats = { plays: Math.round(Number(plays[1]) * 10000) };

        // 简介：剧情简介标题后的段落；兜底取最长段落
        let description = '';
        const paras = doc.select('p').map((p) => cleanText(p.text())).filter((t) => t.length >= 20);
        description = paras.find((t) => !/下载|App|评论|地址|官网/.test(t)) || '';
        if (description) detail.description = description.slice(0, 5000);

        // 标签：只取相关推荐卡片出现之前的 /tag/ 链接
        const tags = [];
        for (const a of doc.select('a')) {
          const href = String(a.attr('href') || '');
          const vm = href.match(/^\/video\/(\d+)\/?$/);
          if (vm && vm[1] !== id && tags.length) break;
          if (href.startsWith('/tag/')) {
            const t = cleanText(a.text());
            if (t && t.length <= 30 && !tags.includes(t)) tags.push(t);
          }
        }
        if (tags.length) detail.tags = tags.slice(0, 20);

        // 选集：/video/<id>/ 为第1集，/video/<id>/<n>/ 为第 n 集
        let maxEp = 1;
        const epRe = new RegExp(`^/video/${id}/(\\d+)/?$`);
        for (const a of doc.select('a[href^="/video/"]')) {
          const m = String(a.attr('href') || '').match(epRe);
          if (m) maxEp = Math.max(maxEp, Number(m[1]));
        }
        const updated = text.match(/更新状态\s*更新至\s*(\d+)\s*集/) || text.match(/更新至\s*(\d+)\s*集/);
        const totalM = text.match(/全\s*(\d+)\s*集/);
        const total = Math.max(maxEp, updated ? Number(updated[1]) : 0, totalM ? Number(totalM[1]) : 0, 1);
        detail.episodeCount = total;
        if (totalM && Number(totalM[1]) >= total) {
          detail.totalEpisodes = Number(totalM[1]);
          detail.status = 'finished';
        } else {
          detail.status = 'ongoing';
        }
        const episodes = [];
        for (let n = 1; n <= total; n++) {
          episodes.push({ id: `ep-${n}`, index: n, label: String(n), episodeNumber: n });
        }
        detail.playlists = [{ id: 'main', label: '官网', kind: 'main', episodes }];

        const related = parseCards(doc).filter((i) => i.id !== id).slice(0, 12);
        if (related.length) detail.related = related;
        return detail;
      },

      async resolvePlayback(params, ctx) {
        const mediaId = String((params && params.mediaId) || '');
        if (!/^\d+$/.test(mediaId)) throw new hg.PluginError('INVALID_ARGUMENT', '作品 ID 不合法');
        const epMatch = String((params && params.episodeId) || '').match(/(\d+)/);
        const epNum = epMatch ? Number(epMatch[1]) : 1;
        const epPath = epNum > 1 ? `/video/${mediaId}/${epNum}/` : `/video/${mediaId}/`;
        const epUrl = BASE + epPath;

        // 先走站点 JSON 播放接口（公开实现里记录的路径），递归找 m3u8/mp4
        try {
          const res = await hg.http.fetch({
            url: `${BASE}/api/videos/${encodeURIComponent(mediaId)}/episodes/${epNum}/playback`,
            headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9', Referer: epUrl },
            responseType: 'json',
            signal: ctx && ctx.signal,
          });
          if (res.ok && res.data) {
            const found = [];
            const walk = (v) => {
              if (typeof v === 'string') {
                if (/^https:\/\/[^\s"'<>]+\.(m3u8|mp4)(\?[^\s"'<>]*)?$/i.test(v)) found.push(v);
              } else if (Array.isArray(v)) v.forEach(walk);
              else if (v && typeof v === 'object') Object.values(v).forEach(walk);
            };
            walk(res.data);
            const directApi = found.find((u) => /\.m3u8(\?|$)/i.test(u)) || found[0];
            if (directApi) {
              return {
                streams: [
                  {
                    url: directApi,
                    kind: 'media',
                    format: /\.m3u8(\?|$)/i.test(directApi) ? 'hls' : 'progressive',
                    headers: { Referer: epUrl },
                  },
                ],
              };
            }
          }
        } catch {
          // 接口失败则继续走页面提取
        }

        const { html } = await fetchPage(epPath, ctx);
        const unescaped = html.replace(/\\\//g, '/').replace(/\\u0026/g, '&');
        const urls = unescaped.match(/https:\/\/[^\s"'<>\\]+?\.(?:m3u8|mp4)(?:\?[^\s"'<>\\]*)?/gi) || [];
        const candidates = urls
          .map((u) => u.replace(/&amp;/g, '&'))
          .filter((u) => !/download|app|ads?|banner|promo/i.test(u));
        const direct = candidates.find((u) => /\.m3u8(\?|$)/i.test(u)) || candidates[0] || null;
        if (direct) {
          return {
            streams: [
              {
                url: direct,
                kind: 'media',
                format: /\.m3u8(\?|$)/i.test(direct) ? 'hls' : 'progressive',
                headers: { Referer: epUrl },
              },
            ],
          };
        }
        return {
          streams: [{ url: epUrl, kind: 'external', label: '在官网播放', external: { app: '浏览器' } }],
        };
      },

      async matchUrl(params) {
        const url = String((params && params.url) || '');
        const m = url.match(/^https?:\/\/(www\.)?huangguoai\.com\/video\/(\d+)(?:\/(\d+))?\/?/i);
        if (!m) return null;
        const out = { mediaId: m[2] };
        if (m[3]) out.episodeId = `ep-${m[3]}`;
        return out;
      },
    },
  };
}
