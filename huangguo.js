// HGhub plugin: 黄果短剧 (huangguo.com)
// 解析官网服务端渲染的 HTML：首页栏目 / 栏目页 / 搜索 / 详情 / 选集。
// 官网只开放部分集数，未开放集标 locked；播放先尝试从详情页内嵌数据里
// 提取直链（m3u8/mp4），提取不到则 external 打开官网详情页播放，不伪造地址。

export const meta = {
  id: 'com.huangguo',
  name: '黄果短剧',
  version: '1.0.0',
  protocol: 1,
  description: '黄果短剧官网（huangguo.com）点播源',
  homepage: 'https://huangguo.com/',
  updateUrl: 'https://raw.githubusercontent.com/godmnn20/hghub-plugins/main/manifest.json',
  mature: true,
  linkDomains: ['huangguo.com', 'www.huangguo.com'],
  defaultHeaders: { Referer: 'https://huangguo.com/' },
  requires: [{ type: 'api', name: 'html.parse' }],
};

const BASE = 'https://huangguo.com';
const UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

// 官网栏目（实测 /modules/<slug>）
const MODULES = [
  { id: 'jingxuan', label: '黄果精选' },
  { id: 'zuixinshangxian', label: '最新上线' },
  { id: 'jijiangshangxian', label: '即将上线' },
  { id: 'jingdiandazuo', label: '经典大作' },
  { id: 'guoguonvshen', label: '果果女神' },
  { id: 'lvmaolunxian', label: '绿帽乱伦' },
  { id: 'diaojiaozhipei', label: '调教支配' },
  { id: 'nixishuangwen', label: '逆袭爽文' },
  { id: 'guzhuang', label: '古装' },
];

function cleanText(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

// 卡片标题是 SEO 长标题，去掉尾部套话
function cleanTitle(s) {
  let t = cleanText(s);
  t = t.replace(/[-|｜]?\s*黄果短剧.*$/, '').trim();
  t = t
    .replace(
      /\s*(高清在线观看|免费在线观看|全集在线观看|短剧在线观看|短剧在线看|在线观看|高清在线看|首集在线观看|首集在线看|黄果短剧在线|黄果短剧|在线看)\s*$/,
      '',
    )
    .trim();
  return t.slice(0, 200);
}

function slugFromHref(href) {
  const m = String(href || '').match(/\/videos\/([^/?#]+)/);
  return m ? decodeURIComponent(m[1]) : null;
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
    if (v) return v;
  }
  const srcset = img.attr('srcset') || img.attr('data-srcset');
  if (srcset) {
    const first = srcset.split(',')[0].trim().split(/\s+/)[0];
    return absUrl(first);
  }
  return null;
}

function parseCard(article) {
  const link = article.first('a[href*="/videos/"]');
  if (!link) return null;
  const id = slugFromHref(link.attr('href'));
  if (!id) return null;
  const h3 = article.first('h3');
  const img = article.first('img');
  const title = cleanTitle((h3 && h3.text()) || (img && img.attr('alt')) || '');
  if (!title) return null;

  const text = article.text();
  const item = { id, title, type: 'short' };
  const cover = coverFromImg(img);
  if (cover) item.cover = cover;

  const total = text.match(/全\s*(\d+)\s*集/);
  const updated = text.match(/更新至第\s*(\d+)\s*集/);
  if (total) item.totalEpisodes = Number(total[1]);
  if (updated) item.episodeCount = Number(updated[1]);
  else if (total) item.episodeCount = Number(total[1]);

  const tags = [];
  for (const a of article.select('a[href^="/search?keyword="]')) {
    const t = cleanText(a.text());
    if (t && t.length <= 30 && !tags.includes(t)) tags.push(t);
  }
  if (tags.length) item.tags = tags.slice(0, 20);
  return item;
}

function parseCards(root) {
  const seen = new Set();
  const items = [];
  for (const article of root.select('article')) {
    const item = parseCard(article);
    if (item && !seen.has(item.id)) {
      seen.add(item.id);
      items.push(item);
    }
  }
  return items;
}

// 分页：找指向 page=<当前+1> 的链接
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
  async function fetchDoc(path, ctx) {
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
    const { doc } = await fetchDoc(page > 1 ? `${path}${sep}page=${page}` : path, ctx);
    return { items: parseCards(doc), next: nextCursor(doc, page) };
  }

  // 详情页选集状态：开放集号集合 + 总集数（解析不到时为 null）
  function episodeState(doc) {
    const open = new Set();
    let maxBtn = 0;
    for (const btn of doc.select('button[aria-label]')) {
      const label = btn.attr('aria-label') || '';
      const m = label.match(/第\s*(\d+)\s*集/);
      if (!m) continue;
      const n = Number(m[1]);
      maxBtn = Math.max(maxBtn, n);
      if (/可播放/.test(label)) open.add(n);
    }
    if (!open.size) {
      const summary = doc.text().match(/官网可看第\s*(\d+)(?:\s*[-~至]\s*(\d+))?\s*集/);
      if (summary) {
        const from = Number(summary[1]);
        const to = summary[2] ? Number(summary[2]) : from;
        for (let n = from; n <= to; n++) open.add(n);
      }
    }
    return { open, maxBtn };
  }

  function totalEpisodes(doc, maxBtn) {
    const text = doc.text();
    const m =
      text.match(/总集数[^0-9]{0,6}(\d+)\s*集/) ||
      text.match(/共\s*(\d+)\s*集/) ||
      text.match(/全\s*(\d+)\s*集/);
    const total = m ? Number(m[1]) : 0;
    return Math.max(total, maxBtn, 1);
  }

  return {
    home: {
      async getSections(params, ctx) {
        const { doc } = await fetchDoc('/', ctx);
        const sections = [];
        for (const section of doc.select('section')) {
          const h2 = section.first('h2');
          const title = h2 ? cleanText(h2.text()).replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, '') : '';
          const items = parseCards(section);
          if (!title || !items.length) continue;
          let moduleId = null;
          for (const a of section.select('a[href^="/modules/"]')) {
            const m = String(a.attr('href')).match(/\/modules\/([^/?#]+)/);
            if (m) moduleId = m[1];
          }
          sections.push({
            id: moduleId || `home-${sections.length}`,
            title: title.split('|')[0].trim().slice(0, 60),
            layout: 'row',
            items: items.slice(0, 24),
            more: Boolean(moduleId),
          });
        }
        if (!sections.length) {
          const items = parseCards(doc);
          if (!items.length) throw new hg.PluginError('UPSTREAM_CHANGED', '首页结构已变化');
          sections.push({ id: 'jingxuan', title: '黄果精选', layout: 'grid', items, more: true });
        }
        return { items: sections, next: null };
      },
      async listSection(params, ctx) {
        const page = pageOf(params && params.cursor);
        const id = String((params && params.sectionId) || 'jingxuan');
        if (!/^[a-z0-9-]+$/i.test(id)) throw new hg.PluginError('INVALID_ARGUMENT', '栏目不存在');
        return listPage(`/modules/${id}`, page, ctx);
      },
    },

    catalog: {
      async getCategories() {
        return MODULES.map((m) => ({ id: m.id, label: m.label }));
      },
      async getFilters() {
        return {
          sorts: [
            { id: 'latest', label: '最新更新' },
            { id: 'hot', label: '当前热播' },
            { id: 'random', label: '随机推荐' },
          ],
        };
      },
      async list(params, ctx) {
        const page = pageOf(params && params.cursor);
        const id = String((params && params.categoryId) || 'jingxuan');
        if (!/^[a-z0-9-]+$/i.test(id)) throw new hg.PluginError('INVALID_ARGUMENT', '栏目不存在');
        const sort = params && params.sort;
        const mode = sort === 'hot' || sort === 'random' ? `?mode=${sort}` : '';
        return listPage(`/modules/${id}${mode}`, page, ctx);
      },
    },

    search: {
      async search(params, ctx) {
        const query = cleanText(params && params.query);
        if (!query) return { items: [], next: null };
        const page = pageOf(params && params.cursor);
        // 官网搜索不稳定：无结果/异常页都兜底为空，不抛错
        try {
          return await listPage(`/search?keyword=${encodeURIComponent(query)}`, page, ctx);
        } catch (e) {
          if (e && e.code === 'NOT_FOUND') return { items: [], next: null };
          throw e;
        }
      },
      async trending(params, ctx) {
        try {
          const { doc } = await fetchDoc('/search', ctx);
          const words = [];
          for (const a of doc.select('a[href^="/search?keyword="]')) {
            const t = cleanText(a.text())
              .replace(/^\d+\s*/, '')
              .replace(/\s*[\d.]+\s*[wkW万]?\s*$/, '')
              .trim();
            if (t && t.length <= 30 && !words.includes(t)) words.push(t);
            if (words.length >= 10) break;
          }
          return words;
        } catch {
          return [];
        }
      },
    },

    media: {
      async getDetail(params, ctx) {
        const id = String((params && params.id) || '');
        if (!/^[a-z0-9-]+$/i.test(id)) throw new hg.PluginError('INVALID_ARGUMENT', '作品 ID 不合法');
        const { doc } = await fetchDoc(`/videos/${id}`, ctx);

        const h1 = doc.first('h1');
        const titleTag = doc.first('title');
        const title =
          cleanText(h1 && h1.text()) ||
          cleanTitle(titleTag && titleTag.text()) ||
          id;

        const detail = { id, title, type: 'short' };

        const og = doc.first('meta[property="og:image"]') || doc.first('meta[name="twitter:image"]');
        let cover = og ? absUrl(og.attr('content')) : null;
        if (!cover) {
          for (const img of doc.select('img')) {
            const alt = img.attr('alt') || '';
            if (alt.includes('封面') || alt.includes(title)) {
              cover = coverFromImg(img);
              if (cover) break;
            }
          }
        }
        if (cover) detail.cover = cover;

        const metaDesc = doc.first('meta[name="description"]');
        let description = metaDesc ? cleanText(metaDesc.attr('content')) : '';
        if (!description || description.length < 10) {
          for (const p of doc.select('p')) {
            let node = p;
            let inArticle = false;
            while (node && node.parent && node.parent()) {
              node = node.parent();
              if (node.tag === 'article') inArticle = true;
            }
            if (inArticle) continue;
            const t = cleanText(p.text());
            if (t.length >= 20 && !/下载|App|官网可观看|选集|说明/.test(t)) {
              description = t;
              break;
            }
          }
        }
        if (description) detail.description = description.slice(0, 5000);

        const tags = [];
        for (const a of doc.select('a[href^="/search?keyword="]')) {
          let node = a;
          let inArticle = false;
          while (node && node.parent && node.parent()) {
            node = node.parent();
            if (node.tag === 'article') inArticle = true;
          }
          if (inArticle) continue;
          const t = cleanText(a.text());
          if (t && t.length <= 30 && !tags.includes(t)) tags.push(t);
        }
        if (tags.length) detail.tags = tags.slice(0, 20);

        const text = doc.text();
        const { open, maxBtn } = episodeState(doc);
        const total = totalEpisodes(doc, maxBtn);
        detail.totalEpisodes = total;
        const updated = text.match(/更新至第\s*(\d+)\s*集/);
        detail.episodeCount = updated ? Number(updated[1]) : total;
        if (/已完结|全集完|完结/.test(text)) detail.status = 'finished';
        else if (/即将上线|预告/.test(title)) detail.status = 'upcoming';
        else detail.status = 'ongoing';
        const year = text.match(/·\s*(20\d{2})\b/);
        if (year) detail.year = Number(year[1]);

        // 解析不到开放集信息时，默认第 1 集可播（官网通行做法），其余锁定
        const openSet = open.size ? open : new Set([1]);
        const episodes = [];
        for (let n = 1; n <= total; n++) {
          const ep = { id: `ep-${n}`, index: n, label: String(n), episodeNumber: n };
          if (!openSet.has(n)) {
            ep.locked = true;
            ep.lockReason = '官网未开放，需在 App 查看';
          }
          episodes.push(ep);
        }
        detail.playlists = [{ id: 'main', label: '官网', kind: 'main', episodes }];

        const related = parseCards(doc).filter((i) => i.id !== id).slice(0, 12);
        if (related.length) detail.related = related;
        return detail;
      },

      async resolvePlayback(params, ctx) {
        const mediaId = String((params && params.mediaId) || '');
        if (!/^[a-z0-9-]+$/i.test(mediaId)) {
          throw new hg.PluginError('INVALID_ARGUMENT', '作品 ID 不合法');
        }
        const epMatch = String((params && params.episodeId) || '').match(/(\d+)/);
        const epNum = epMatch ? Number(epMatch[1]) : 1;
        const detailUrl = `${BASE}/videos/${mediaId}`;

        const { doc, html } = await fetchDoc(`/videos/${mediaId}`, ctx);
        const { open } = episodeState(doc);
        const openSet = open.size ? open : new Set([1]);
        if (!openSet.has(epNum)) {
          throw new hg.PluginError('CONTENT_LOCKED', '该集官网未开放，需在 App 查看');
        }

        // 尝试从页面内嵌数据提取直链；只认 https 的 m3u8/mp4，排除下载/广告域名
        const unescaped = html.replace(/\\\//g, '/').replace(/\\u0026/g, '&');
        const urls = unescaped.match(/https:\/\/[^\s"'<>\\]+?\.(?:m3u8|mp4)(?:\?[^\s"'<>\\]*)?/gi) || [];
        const candidates = urls
          .map((u) => u.replace(/&amp;/g, '&'))
          .filter((u) => !/download|app|ads?|banner|promo/i.test(u));
        const direct =
          candidates.find((u) => /\.m3u8(\?|$)/i.test(u)) || candidates[0] || null;
        if (direct) {
          return {
            streams: [
              {
                url: direct,
                kind: 'media',
                format: /\.m3u8(\?|$)/i.test(direct) ? 'hls' : 'progressive',
                headers: { Referer: detailUrl },
              },
            ],
          };
        }

        // 拿不到直链：外部打开官网详情页，用站内播放器看开放集
        return {
          streams: [
            {
              url: detailUrl,
              kind: 'external',
              label: '在官网播放',
              external: { app: '浏览器' },
            },
          ],
        };
      },

      async matchUrl(params) {
        const url = String((params && params.url) || '');
        if (!/^https?:\/\/(www\.)?huangguo\.com\//i.test(url)) return null;
        const id = slugFromHref(url);
        return id ? { mediaId: id } : null;
      },
    },
  };
}
