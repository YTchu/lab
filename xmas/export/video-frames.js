// MP4 影格加速（rules 7.6）：把整張 SVG 依圖層順序拆成「靜態」與「會動」兩類。
// 靜態層（背景、月份、環體、枝葉、果實、花、蝴蝶結、字牌、圖例）只點陣化一次；
// 每幀只重畫會動的層（後景氛圍／後方燈串、緞帶、裝飾物、燈光、前景氛圍、時間文字），畫面與整張重畫相同。
const BOTTOM = ['center', 'months', 'layer-ring']; // rules 9.2：環內文字在最下層
const BACK = ['layer-atmosphere-back', 'layer-light-back'];
const MID = ['layer-foliage', 'layer-fruit', 'layer-flower'];
const FRONT = ['layer-ribbon', 'layer-ornament', 'layer-light', 'layer-atmosphere', 'wreath-hero'];
const TOP = ['wreath-bow', 'dataview', 'legend'];
const MARK = id => `@@${id}@@`;
// 單檔版：heroAttrs 由 index.html 以 window.__wreathHeroAttrs 提供。
const heroAttrs = (...a) => window.__wreathHeroAttrs(...a);

const loadImg = svg => new Promise((res, rej) => {
  const img = new Image(), url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  img.onload = () => { URL.revokeObjectURL(url); res(img); };
  img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('SVG 影格無法轉成圖片')); };
  img.src = url;
});

/** fullSvg：renderWreath(mode 'dynamic') 的完整輸出；frameOf(t) 回傳 musicFrame 的各層字串 */
export async function makeFrameRenderer(fullSvg, frameOf, { timeText, sampleEnd = 0, stats = {} }) {
  const doc = new DOMParser().parseFromString(fullSvg, 'image/svg+xml'), root = doc.documentElement;
  const ser = n => new XMLSerializer().serializeToString(n);
  const variant = (keep, { bg = false, font = false } = {}) => {
    const d = root.cloneNode(true);
    for (const el of [...d.children]) {
      const tag = el.localName;
      if (tag === 'defs') continue;
      if (tag === 'style') { if (!font && el.textContent.includes('@font-face')) el.remove(); continue; }
      if (tag === 'rect' && !el.id) { if (!bg) el.remove(); continue; }
      if (el.id === 'wreath-frame') { for (const c of [...el.children]) if (!keep.includes(c.id)) c.remove(); continue; }
      if (!keep.includes(el.id)) el.remove();
    }
    return d;
  };
  // 會動的文字：中央時間、圖例「目前畫面」那一行（靜態上層把它們隱藏，動態層只留它們）
  const isTimeT = el => el.id === 'time-label';
  const isTimeSpan = el => el.localName === 'tspan' && el.textContent.startsWith('目前畫面');
  const top = variant(TOP, { font: true });
  const bottom = variant(BOTTOM, { bg: true, font: true });
  for (const el of bottom.querySelectorAll('*')) if (isTimeT(el)) el.setAttribute('visibility', 'hidden');
  for (const el of top.querySelectorAll('*')) if (isTimeT(el) || isTimeSpan(el)) el.setAttribute('visibility', 'hidden');
  const [imgBottom, imgMid, imgTop] = await Promise.all([loadImg(ser(bottom)), loadImg(ser(variant(MID))), loadImg(ser(top))]);

  // 動態樣板：各層內容換成記號，每幀以字串替換
  const back = variant(BACK), front = variant([...FRONT, 'center', 'legend']);
  // rules 9.7：主角元件依時間出現；保留其內容，只把出現屬性換成記號
  const heroEl = root.querySelector('#wreath-hero .hero-show'), heroD = root.querySelector('#wreath-hero')?.dataset;
  const heroInner = heroEl ? [...heroEl.childNodes].map(ser).join('') : '';
  const heroIds = [...heroInner.matchAll(/href="#([^"]+)"/g)].map(m => m[1]);
  for (const d of [back, front]) for (const id of [...BACK, ...FRONT]) { const g = d.querySelector('#' + id); if (!g) continue; if (id === 'wreath-hero') { g.textContent = MARK('hero'); continue; } g.textContent = MARK(id); }
  // 先刪掉不含動態文字的元素，再把動態文字換成記號（順序不可顛倒，否則會認不出動態文字）
  for (const g of front.querySelectorAll('#legend > *')) if (![...g.querySelectorAll('tspan')].some(isTimeSpan)) g.remove();
  for (const g of front.querySelectorAll('#center > *')) if (!isTimeT(g) && !g.querySelector('#time-label')) g.remove();
  for (const g of front.querySelectorAll('#center *, #center > *, #legend *')) {
    if (isTimeT(g)) { g.textContent = MARK('time'); continue; }
    if (isTimeSpan(g)) { g.textContent = MARK('tspan'); continue; }
    if (g.localName === 'tspan') g.setAttribute('visibility', 'hidden');
  }
  // 動態層的 defs 只留會用到的：濾鏡／漸層全留，symbol 只留音樂層實際引用的（取樣整首曲子），大幅降低每幀解碼成本
  const used = new Set(), T = sampleEnd;
  for (let t = 0; t <= T + 1e-6; t += 0.25) { const fr = frameOf(t); for (const k in fr) for (const m of String(fr[k]).matchAll(/href="#([^"]+)"/g)) used.add(m[1]); } for (const h of heroIds) used.add(h);
  for (const d of [back, front]) for (const sym of d.querySelectorAll('defs symbol')) if (!used.has(sym.id)) sym.remove();
  const tplBack = ser(back), tplFront = ser(front);
  stats.backKB = Math.round(tplBack.length / 1024); stats.frontKB = Math.round(tplFront.length / 1024); stats.symbols = used.size;
  const KEY = { 'layer-atmosphere-back': 'atmosphereBack', 'layer-light-back': 'lightBack', 'layer-ribbon': 'ribbon', 'layer-ornament': 'ornament', 'layer-light': 'light', 'layer-atmosphere': 'atmosphere' };
  const fill = (tpl, fr, t) => tpl.replace(/@@([\w-]+)@@/g, (m, id) => id === 'time' ? timeText(t).center : id === 'tspan' ? timeText(t).legend : id === 'hero' ? (heroD ? `<g class="hero-show"${heroAttrs(+heroD.appear, +heroD.x, +heroD.y, t)}>${heroInner}</g>` : '') : fr[KEY[id]] ?? '');

  return async (ctx, t, w, h) => {
    const fr = frameOf(t);
    const [ib, ifr] = await Promise.all([loadImg(fill(tplBack, fr, t)), loadImg(fill(tplFront, fr, t))]);
    ctx.drawImage(imgBottom, 0, 0, w, h); ctx.drawImage(ib, 0, 0, w, h); ctx.drawImage(imgMid, 0, 0, w, h);
    ctx.drawImage(ifr, 0, 0, w, h); ctx.drawImage(imgTop, 0, 0, w, h);
  };
}

/** 有即時風場時：風影響整個花環，無法分層快取，改為每幀完整重繪（較慢但畫面與預覽一致）。svgOf(t) 回傳完整 SVG 字串。 */
export function makeWindFrameRenderer(svgOf) {
  return async (ctx, t, w, h) => { ctx.drawImage(await loadImg(svgOf(t)), 0, 0, w, h); };
}
