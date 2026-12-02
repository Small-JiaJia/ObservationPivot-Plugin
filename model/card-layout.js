import fs from 'node:fs'
import path from 'node:path'
import { pluginRoot, getConfig, pluginName } from './config.js'
import { getRenderer, renderScale, SIZE, SIZE_BY_KIND, renderTemplateFile } from './render.js'

const CTPL = path.join(pluginRoot, 'resources', 'html', 'card.html')

/** 页面脚本需要的图片处理配置；量高和真实出图必须一致，否则图片尺寸不同、量出来的高度会偏 */
function pageCfg (r) {
  const scale = renderScale()
  return JSON.stringify({
    remove: r.removeSelectors || [],
    imgProcess: String(r.imageProcess || '').replace(/w_(\d+)/, (_, w) => `w_${Math.round(w * Math.max(1, scale))}`),
    imgHosts: r.imageHosts || []
  }).replace(/</g, '\\u003c')
}

/**
 * 通用卡排版：入口。先量一次横版的自然高度，再决定版式。
 * 返回值直接 Object.assign 到模板数据上（mode / width / height / pages）。
 */
export async function layoutCard (entry, view, r) {
  // 分类专属画布：圣遗物内容更密，横版用 1280×960，其余沿用 1280×800
  const kind = Object.keys(SIZE_BY_KIND).find(k => (entry.path || []).includes(k))
  const [W, H] = SIZE_BY_KIND[kind] || SIZE.card
  // 老模板里的 mainHeight 会把主区钉死，自适应的前提是交给内容
  // 量高时不能让容器撑满 800，否则量出来的永远是 800；autoH 让高度跟着内容走
  const wideView = { ...view, mode: 'wide', width: W, height: 0, wideH: 'auto', mainHeight: 0 }
  const pageView = { ...view, mode: 'wide', width: W, height: H, wideH: H, mainHeight: 0 }
  delete wideView.pages
  const h = await measureTpl(entry, wideView, r, CTPL)
  // 注意：wideView 带 wideH:'auto'（量高用），竖版不能继承，否则渲染成 height: autopx
  const tall = { ...wideView, mode: 'tall', width: CARD_TALL_W, height: CARD_TALL_H, wideH: CARD_TALL_H, tallWidth: CARD_TALL_W }
  const tallLayout = async () => {
    if (h <= CARD_TALL_AT) {
      // 竖版单页也走同一套结构：第一页 = 头部（立绘+标题+属性）+ 内容，观感和分页版一致
      return { ...tall, pages: [{ part: 1, total: 1, head: headHtml(tall), contTitle: '', html: tallPageHtml(tall) }] }
    }
    const pages = await paginateCard(entry, tall, r)
    return pages ? { ...tall, pages, pageCount: pages.length } : tall
  }
  const wideLayout = () => ({ mode: 'wide', width: W, height: H, wideH: H })
  // 量不出来：保持横版，交由模板的脚本做最后的缩字号兜底
  if (!h) return wideLayout()
  // 横版装得下：画布高度跟着内容走（自适应），不再硬撑到 H
  // —— 留白比尺寸不统一更难看，同一套内容永远出同一个高度，观感也稳定
  if (h <= H + 4) return { mode: 'wide', width: W, height: 0, wideH: 'auto', autoWide: true }
  return tallLayout()
}

/** 竖版单页/续页的内容体：左栏 + 右栏 + 底部，按顺序接起来 */
function tallPageHtml (view) {
  return [view.left, view.right, view.bottom].filter(Boolean).join('')
}

/**
 * 通用卡排版：让内容决定版式，不再把字硬压进 1280×800。
 * - 横版装得下：横版，左右两栏各自按内容到底，不留大片空白
 * - 装不下但不算多：760 宽竖版单页，字更大、一行更短
 * - 实在太多：竖版按卡片分页，单块还超就按段落继续切，一页不超过 CARD_PAGE_H
 */
const CARD_PAGE_H = 900
const CARD_TALL_AT = 1100
const CARD_TALL_W = 760
const MEASURE_VIEWPORT = { width: 1400, height: 4000 }
/** 竖版单页的高度上限：渲染器按 #container 高度裁，页面本身短于它也不留白 */
const CARD_TALL_H = 1400

/**
 * 量高用的浏览器页：整个进程只留一张。
 *
 * 原来每次量高都 newPage + goto(file, networkidle0)。networkidle0 的定义是「连续 500ms 没有网络活动」，
 * 一张长卡要量十几次（每个块、每个 put 各一次），光这个空闲等待就是好几秒。
 * 现在同一张 page 反复 setContent(html, 'load')：CSS 是内联的、图片走浏览器缓存，
 * 量出来的高度和 goto 完全一致（同一套 CSS、同一个容器），但省掉了新建页面和空闲等待。
 *
 * ⚠ 这张页是**全进程共享**的，而 layoutCard 跑在出图队列之外（见 render.js 的 enqueue
 * 只包住了 doRender）。两个不同条目并发查询时，A 的 setContent 会把 B 刚注入的内容冲掉，
 * 量到的高度属于另一张卡，导致分页判断错乱。所以所有对这张页的操作都必须串行走 measureLock。
 */
let measurePage = null
async function measurePageOf (rd) {
  if (measurePage && !measurePage.isClosed()) return measurePage
  // 浏览器是懒加载的：第一次出图前 rd.browser 还是 false，量高会直接失败（长卡退化成横版、溢出）
  if (!rd.browser && typeof rd.browserInit === 'function') {
    try { await rd.browserInit() } catch { return null }
  }
  if (!rd.browser) return null
  measurePage = await rd.browser.newPage()
  await measurePage.setViewport(MEASURE_VIEWPORT)
  return measurePage
}

/**
 * 量高互斥锁：用 Promise 链实现，保证同一时刻只有一个量高任务在操作共享页。
 *
 * 注意这里是**全局**串行，不是按条目加锁 —— 共享页只有一张，按条目加锁没有意义。
 * 量高本身很便宜（优化后单次 3~15ms），串行的代价远小于量错高度带来的分页错乱。
 */
let measureLock = Promise.resolve()
function withMeasureLock (fn) {
  const run = measureLock.then(fn, fn)
  // 用 catch 兜住，避免一次失败把整条锁链变成 rejected 状态导致后续全部跳过
  measureLock = run.then(() => {}, () => {})
  return run
}

/** 量高失败时把复用的页扔掉，下次重新开一张，别让一张坏页拖垮后面所有卡片 */
async function dropMeasurePage () {
  const page = measurePage
  measurePage = null
  if (page) await page.close().catch(() => {})
}

/**
 * 量高：Yunzai 渲染器没有单独的量高接口，借它的 dealTpl 把 HTML 落到磁盘（模板、图片规则和出图一致），
 * 再在复用的量高页里 setContent 后量 #container。量不出来返回 0，调用方按横版处理，不阻断出图。
 *
 * 注意：这里每次都走 `dealTpl`（写盘 + 模板编译），是**贵操作**（实测 10~30ms，且随图片规则复杂度上升）。
 * 分页时一个长卡要量十几次，所以 `paginateCard` 另有一条便宜路径：模板只渲染一次，
 * 之后用 replacePages() 直接替换页面里的 `.page` 节点来量，不再经过模板引擎。
 */
async function measureTpl (entry, view, r, tplFile) {
  const rd = await getRenderer()
  if (typeof rd.dealTpl !== 'function') return 0
  // 模板渲染（写盘）在锁外做，可以并发
  const file = renderMeasureFile(rd, entry, view, r, tplFile)
  if (!file) return 0
  // 操作共享页必须串行：setContent 会整页替换，两个任务交错时量到的是别人的内容
  return withMeasureLock(() => injectAndMeasure(rd, file, r))
}

/**
 * 锁内实际干活的部分：把已落盘的 html 灌进共享页并量高。
 * 单独抽出来是因为 cheapMeasurer 在**持锁状态下**也需要重新灌一次页面，
 * 如果它直接调 measureTpl 就会二次申请同一把锁、永久挂死。
 */
async function injectAndMeasure (rd, file, r) {
  const page = await measurePageOf(rd)
  if (!page) return 0
  try {
    const html = fs.readFileSync(path.resolve(file), 'utf8')
    await page.setContent(html, { waitUntil: 'load', timeout: r.timeout || 60000 })
    // 等图片解码完，图片没撑开会把高度量矮
    await page.evaluate(() => Promise.all([...document.images].map(img => (img.decode ? img.decode().catch(() => {}) : null))))
    const h = await page.evaluate(() => Math.ceil((document.getElementById('container') || document.body).getBoundingClientRect().height))
    return h || 0
  } catch (e) {
    logger.debug(`[${pluginName}] 通用卡量高失败，按横版处理：${e.message}`)
    await dropMeasurePage()
    return 0
  }
}

/** 把一份 view 渲染成临时文件（不碰共享页），供锁内注入使用 */
function renderMeasureFile (rd, entry, view, r, tplFile) {
  const scale = renderScale()
  try {
    return renderTemplateFile(rd, {
      tplFile,
      saveId: `measure_${entry.id}`,
      imgType: 'jpeg',
      quality: r.quality || 90,
      multiPage: false,
      pageGotoParams: { waitUntil: 'load', timeout: r.timeout || 60000 },
      width: view.width || SIZE.card[0],
      ...view,
      pageCfg: pageCfg(r),
      bodyStyle: scale === 1 ? '' : `transform:scale(${scale});transform-origin:0 0`
    })
  } catch { return null }
}

/**
 * 便宜量高：先把「某一份 pages 内容」渲染成 HTML 并注入复用的量高页，
 * 之后同一张卡的所有试探都只替换 `.page` 节点，不再走模板引擎、不再写盘。
 *
 * 做法：首帧仍然让模板渲染一次（拿到完整的 head/style/脚本），
 * 把其中 `.page` 的外壳留作样板；后续每次只换内层 HTML。
 * 返回一个 measure(html) 函数，量不出来抛错由调用方兜底。
 *
 * 注意两点：
 * 1. **不缓存 page 引用** —— measureTpl 量高失败时会 dropMeasurePage() 把页关掉，
 *    缓存下来的引用立刻变成死对象，后续 evaluate 会抛 "Target closed"。
 *    所以每次调用时重新 measurePageOf()，它内部本来就有存活检查。
 * 2. **依赖页面上已注入的样式** —— 这是比"内容被覆盖"更隐蔽的问题：
 *    如果期间有别的条目走了 measureTpl 的 setContent，整页样式会被换成它那套，
 *    虽然结构还在，但换 `.page` 量出来的高度已不可信。
 *    因此每次替换前都用 epoch 校验页面还是不是自己注入的那一版，不是就重新灌一次。
 */
let pageEpoch = 0
async function cheapMeasurer (entry, view, r) {
  const rd = await getRenderer()
  if (typeof rd.dealTpl !== 'function') return null
  // 首帧：用一个空 pages 占位，只为把样式和脚本灌进页面
  const first = await measureTpl(entry, { ...view, pages: [{ part: 1, head: '', html: '' }] }, r, CTPL)
  if (!first) return null
  const myEpoch = ++pageEpoch

  return async function measureHtml (html) {
    return withMeasureLock(async () => {
      // 页面已被别的任务重灌过：重新灌一遍自己的样式，否则量出来的高度没有意义。
      // 这里必须调 injectAndMeasure（已经在锁内，直接干活），不能调 measureTpl —— 那会二次申请同一把锁、永久挂死
      if (pageEpoch !== myEpoch) {
        const file = renderMeasureFile(rd, entry, { ...view, pages: [{ part: 1, head: '', html: '' }] }, r, CTPL)
        if (!file || !await injectAndMeasure(rd, file, r)) return 0
        pageEpoch = ++pageEpoch
      }
      const page = await measurePageOf(rd)
      if (!page) return 0
      try {
        const h = await page.evaluate(body => {
          const box = document.getElementById('container')
          if (!box) return 0
          // 保留 footer 等外壳，只换中间的 .page 序列
          box.querySelectorAll('.page').forEach(n => n.remove())
          const holder = document.createElement('div')
          holder.className = 'page'
          holder.setAttribute('data-part', '1')
          holder.innerHTML = body
          const foot = box.querySelector('.foot')
          if (foot) box.insertBefore(holder, foot)
          else box.appendChild(holder)
          return Math.ceil(box.getBoundingClientRect().height)
        }, html)
        return h || 0
      } catch {
        // 页面坏了：扔掉，让下一次重新开一张，本次按未知处理
        await dropMeasurePage()
        return 0
      }
    })
  }
}

/**
 * 单块超过一页时切开：优先按段落 / 列表项切（行式属性表整体保留，不按 p 拆）。
 * 返回 [{ title, html }]，title 是这块卡片的小标题，拆开后页尾会标「（续）」，
 * 换页时重新带一次小标题，读者不会断在半截。
 */
function splitBlock (html) {
  const open = html.match(/^<div class="([^"]*)">/)?.[1] || 'card block'
  const inner = html.replace(/^<div class="[^"]*">/, '').replace(/<\/div>\s*$/, '')
  const headTag = inner.match(/^<h2>([\s\S]*?)<\/h2>/)
  const head = headTag ? headTag[0] : ''
  const title = headTag ? headTag[1] : ''
  const body = inner.slice(head.length)
  // 有 .row 的块按整行切，没行的才按 p / li 切
  // 数据面板（属性格 / 掉落格）不能被按段落拆，拆了会散成一堆无序文字
  if (/class="(mstat|drop-grid|dish-grid|mat-grid)/.test(body)) return [{ title, html }]
  const rows = body.match(/<div class="row">[\s\S]*?<\/div><\/div>/g)
  const units = rows && rows.length > 1 ? rows : body.match(/<(p|li)\b[\s\S]*?<\/\1>/g)
  if (!units || units.length < 2) return [{ title, html }]
  return units.map((u, i) => ({ title, html: `<div class="${open}">${i === 0 ? head : ''}${u}</div>` }))
}

/** 通用卡竖版分页：块是装填单位；单块太大才按段落/整行拆，拆出来的小块在同一页里会重新拼回一张卡 */
async function paginateCard (entry, view, r) {
  const blocks = [
    { src: 'left', html: view.left },
    { src: 'right', html: view.right },
    { src: 'bottom', html: view.bottom }
  ].filter(b => b.html)

  const pageHtml = list => {
    // 同源相邻小块拼回同一张卡：拆开只是为了装页，视觉上还是一张
    const merged = []
    for (const it of list) {
      const last = merged[merged.length - 1]
      // 只有「同一张卡被拆开」才需要拼回；独立的多张卡（.mstat/.drops-area 等）直接并列
      const joinable = last && last.src === it.src && !/class="card block (moves|resist|drops-area)/.test(it.html) && !/class="mstat"/.test(it.html)
      if (joinable) last.html = joinCards(last.html, it.html)
      else merged.push({ ...it })
    }
    return merged.map(b => {
      // 这块是从一张卡里拆出来的（有续页），页尾标「续」，下一见就知道没结束
      const more = b.part && b.part.total > 1 && b.part.idx < b.part.total
      return b.html + (more ? '<p class="cont">（续）</p>' : '')
    }).join('')
  }
  // 便宜量高：模板只渲染一次，之后每次换 .page 内容直接量（见 cheapMeasurer）。
  // 拿不到（渲染器不支持/首帧失败）就退回每次都走模板的老路径。
  const cheap = await cheapMeasurer(entry, { ...view, width: CARD_TALL_W, height: CARD_TALL_H, mode: 'tall' }, r)
    .catch(() => null)
  const measure = list => {
    const html = pageHtml(list)
    if (cheap) return cheap(html).catch(() => 0)
    return measureTpl(entry, { ...view, width: CARD_TALL_W, height: CARD_TALL_H, mode: 'tall', pages: [{ part: 1, head: '', html }] }, r, CTPL)
  }

  const pages = []
  let cur = []
  const flush = () => { if (cur.length) { pages.push(cur); cur = [] } }
  const put = async item => {
    cur.push(item)
    if (cur.length > 1 && await measure(cur) > CARD_PAGE_H) { cur.pop(); flush(); cur = [item] }
  }

  for (const blk of blocks) {
    cur.push(blk)
    if (await measure(cur) <= CARD_PAGE_H) continue
    if (cur.length > 1) { cur.pop(); flush() }
    // 这块自己就超一页：按段落 / 整行继续拆，逐段往上装
    const parts = splitBlock(blk.html)
    if (parts.length === 1) {
      // 不可拆的整块（如原魔数据面板）：单独占一页，即使超页也整块放，裁切交给渲染器的缩字兜底
      cur = [blk]
      flush()
      continue
    }
    cur = []
    for (const [idx, p] of parts.entries()) {
      await put({ src: blk.src, html: p.html, title: p.title, part: { idx, total: parts.length } })
    }
  }
  flush()
  if (pages.length < 2) return null
  // 第一页给出标题栏 + 立绘，之后各页只接内容；续页在页脚上方标出页码
  const head = headHtml(view)
  const total = pages.length
  return pages.map((list, i) => ({
    part: i + 1,
    total,
    // 跨页的卡片在续页开头补一个小标题（「攻略方法（续）」），读者不会断在半截
    head: i === 0 ? head : '',
    contTitle: list[0] && list[0].part && list[0].part.idx > 0 ? list[0].title : '',
    html: pageHtml(list)
  }))
}

/** 竖版第一页的头部：立绘（有就放）+ 名称 + 星级 + 摘要 + 属性 */
function headHtml (view) {
  const art = view.art && view.art.images && view.art.images.length
    ? `<div class="page-art">${view.art.images.slice(0, 1).map(img => `<img src="${img}" referrerpolicy="no-referrer">`).join('')}</div>`
    : ''
  const stars = view.stars && view.stars.length
    ? `<div class="page-stars">${view.stars.map(() => '<svg viewBox="-16 -16 32 32"><path d="M0 -14 L4.1 -5.6 L13.3 -4.3 L6.7 2.1 L8.2 11.3 L0 7 L-8.2 11.3 L-6.7 2.1 L-13.3 -4.3 L-4.1 -5.6Z" fill="url(#gold)" stroke="var(--gold-bd)" stroke-width="2" stroke-linejoin="round"/></svg>').join('')}</div>`
    : ''
  const summary = view.summary ? `<p class="page-summary">${view.summary}</p>` : ''
  const chips = (view.chips || []).length
    ? `<div class="page-chips">${view.chips.map(c => `<span class="chip"><i>${c.k}</i>${c.v}</span>`).join('')}</div>`
    : ''
  return `<div class="page-head">${art}<div class="page-title"><span class="page-brand">${view.kind ? view.kind + '·' : ''}观测枢</span><h1>${view.name}</h1>${stars}${summary}${chips}</div></div>`
}

/** 把两张同源卡片拼回一张：去掉后一张的外壳，内容接进前一张 */
function joinCards (a, b) {
  const inner = b.replace(/^<div class="[^"]*">/, '').replace(/<\/div>\s*$/, '')
  const noHead = inner.replace(/^<h2>[\s\S]*?<\/h2>/, '')
  return a.replace(/<\/div>\s*$/, noHead + '</div>')
}
