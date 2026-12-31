import { esc } from './html.js'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { getConfig, pluginRoot, pluginName } from './config.js'
import { sanitizeHtml } from './sanitize.js'
import { highlightNumbers } from './highlight.js'
import { refineInfo } from './refine.js'
import { materialSeries } from './materials.js'
import { extractWeapon, statPanel, matColumns } from './weapon.js'
import { extractCharacter } from './character.js'
import { layoutCard } from './card-layout.js'
import { monsterStats, itemIcon } from './nanoka.js'
import { keyMaterials } from './charMaterials.js'
import { charAttrs } from './charAttrs.js'
import { dishBgColor } from './dishEdge.js'
import { buildCard, dishNames } from './card.js'

const TPL = path.join(pluginRoot, 'resources', 'html', 'entry.html')
const WTPL = path.join(pluginRoot, 'resources', 'html', 'weapon.html')
const CTPL = path.join(pluginRoot, 'resources', 'html', 'card.html')
const ChTPL = path.join(pluginRoot, 'resources', 'html', 'character.html')
const HTPL = path.join(pluginRoot, 'resources', 'html', 'help.html')

let renderer = null
export async function getRenderer () {
  // Yunzai 自带的渲染器（TRSS / Miao 都有这个兼容入口），不另起浏览器
  if (!renderer) renderer = (await import('../../../lib/puppeteer/puppeteer.js')).default
  return renderer
}

// 全局最多同时渲染几张（默认 2），避免 4G 内存机器上 Chromium 同时开太多页
const pendingJobs = []
let runningJobs = 0
const maxConcurrent = () => {
  const n = Number(getConfig().render?.maxConcurrent)
  return Number.isFinite(n) && n > 0 ? Math.min(4, Math.floor(n)) : 2
}
function enqueue (fn) {
  return new Promise((resolve, reject) => {
    const run = async () => {
      runningJobs++
      try {
        resolve(await fn())
      } catch (err) {
        reject(err)
      } finally {
        runningJobs--
        while (pendingJobs.length && runningJobs < maxConcurrent()) pendingJobs.shift().run()
      }
    }
    if (runningJobs < maxConcurrent()) run()
    else pendingJobs.push({ run })
  })
}

/** 活跃出图槽位：按「会话+词条」去重，全局同时最多 maxConcurrent 个 */
const activeSlots = new Map()
export function acquireRenderSlot (session, entryKey) {
  const max = maxConcurrent()
  const key = `${session}|${entryKey}`
  for (const slot of activeSlots.values()) {
    if (slot.key === key) return { ok: false, reason: 'duplicate' }
  }
  if (activeSlots.size >= max) return { ok: false, reason: 'busy' }
  const token = Symbol(key)
  activeSlots.set(token, { key })
  let released = false
  return {
    ok: true,
    release () {
      if (released) return
      released = true
      activeSlots.delete(token)
    }
  }
}

const inflight = new Map()

/** 固定出图尺寸（像素），模板按这个尺寸排版，不开放配置 */
export const SIZE = { weapon: [1280, 800], card: [1280, 800], entry: 760, character: 800 }
/** 单个分类可以有自己的横版画布；没配就沿用 SIZE.card */
export const SIZE_BY_KIND = { 圣遗物: [1280, 960], 食物: [1280, 960], 敌人: [1280, 960] }

const STAR_WORDS = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5 }
const ELEMENTS = { 火: '#EF7938', 水: '#4CC2F1', 风: '#72E2C2', 雷: '#D376F0', 草: '#A5C83B', 冰: '#9FD6E3', 岩: '#F0B232' }

/** 从目录标签里挑出星级、元素，其余做成小标签 */
function headerTags (tags = []) {
  let stars = 0
  let accent = ''
  const chips = []
  for (const { k, v } of Array.isArray(tags) ? tags : []) {
    const star = v.match(/^([一二三四五1-5])\s*星$/)
    if (star && !stars) {
      stars = STAR_WORDS[star[1]] || Number(star[1])
      continue
    }
    const el = v.replace(/元素$/, '')
    if (!accent && ELEMENTS[el] && (k.includes('元素') || v.length <= 3)) {
      accent = ELEMENTS[el]
      chips.push({ text: v, accent: true })
      continue
    }
    if (chips.length < 5) chips.push({ text: v, accent: false })
  }
  return { stars, starText: '★'.repeat(stars), accent, chips }
}

/** 取出要渲染的分段 */
function pickSections (content, r = {}) {
  let secs = (Array.isArray(content?.contents) ? content.contents : [])
    .filter(s => typeof s?.text === 'string' && s.text.trim())
    .map(s => ({ name: String(s.name ?? '').trim(), text: s.text }))
  if (!secs.length && typeof content?.content === 'string' && content.content.trim()) {
    secs = [{ name: '', text: content.content }]
  }
  const exclude = (r.excludeSections || []).filter(Boolean)
  return secs
    .filter(s => !exclude.some(k => s.name.includes(k)))
    .slice(0, r.maxSections || 12)
    .map(s => ({ name: /^页签\d*$/.test(s.name) ? '' : s.name, html: highlightNumbers(sanitizeHtml(s.text)) }))
}

/** 分段里的纯文字量，用来估这一页会有多长（标签、空白都不算） */
const textLen = html => String(html ?? '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim().length

/** 自闭合标签：扫 HTML 分层时不能算进层级，否则后面全错位 */
const VOID_TAGS = new Set(['img', 'br', 'hr', 'input', 'meta', 'link', 'source', 'area', 'base', 'col', 'embed', 'param', 'track', 'wbr'])

/**
 * 按顶层元素把一段 HTML 切成块：只在最外层标签闭合处下刀，
 * 表格、列表、图片 paragraph 都是一个整体，不会从中间切断
 */
function htmlBlocks (html) {
  const s = String(html ?? '')
  const blocks = []
  const re = /<(\/?)([a-zA-Z][\w-]*)[^>]*>/g
  let depth = 0
  let start = 0
  let m
  while ((m = re.exec(s))) {
    const closing = !!m[1]
    const tag = m[2].toLowerCase()
    const selfClose = VOID_TAGS.has(tag) || /\/\s*>$/.test(m[0])
    if (closing) {
      if (depth > 0) depth--
      if (depth === 0) {
        blocks.push(s.slice(start, re.lastIndex))
        start = re.lastIndex
      }
    } else if (!selfClose) {
      depth++
    } else if (depth === 0) {
      blocks.push(s.slice(start, re.lastIndex))
      start = re.lastIndex
    }
  }
  if (start < s.length) blocks.push(s.slice(start))
  return blocks.map(b => b.trim()).filter(Boolean)
}

/**
 * 估算一段 HTML 渲染出来有多高（CSS px）。实测校准过的三档：
 * 正文每字 1.2px；表格里的小图标 70px；正文配图大多只有 150~200px 高
 */
const estHeight = (html, imgH = 170) => {
  const s = String(html)
  const tables = (s.match(/<table\b[\s\S]*?<\/table>/gi) || []).join('')
  const imgs = (s.match(/<img\b/gi) || []).length
  const tableImgs = (tables.match(/<img\b/gi) || []).length
  return Math.round(textLen(s) * 1.2 + tableImgs * 70 + (imgs - tableImgs) * imgH)
}

/** 每个 .sec 自己的开销：外边距 28 + 标题约 60 */
const SEC_OVERHEAD = 88

/** 几乎是纯图片的段落（立绘展示这类）：排双列，否则一张张整宽竖图能把一页顶到几千像素 */
const isGallery = (name, html) => {
  const imgs = (String(html).match(/<img\b/gi) || []).length
  return imgs >= 3 && textLen(html) < 260 && !/表|数值|材料|升级|属性/.test(name || '')
}
/** 双列后单张图按 110px 估高 */
const GALLERY_IMG_H = 110

/** 把超高的表格按行切开，每段重抄表头；切不动（行太长）就原样返回 */
function splitTable (table, imgH, limit) {
  const open = (table.match(/^<table\b[^>]*>/i) || ['<table>'])[0]
  const thead = (table.match(/<thead\b[\s\S]*?<\/thead>/i) || [''])[0]
  const bodyMatch = table.match(/<tbody\b[^>]*>([\s\S]*?)<\/tbody>/i)
  const inner = bodyMatch ? bodyMatch[1] : table.slice(open.length).replace(/<\/table>[\s\S]*$/i, '')
  const rows = inner.split(/(?=<tr\b)/i).filter(r => r.trim())
  if (rows.length < 2) return [table]
  const out = []
  let buf = []
  let h = estHeight(thead, imgH)
  for (const row of rows) {
    const rh = estHeight(row, imgH)
    if (buf.length && h + rh > limit) {
      out.push(`${open}${thead}<tbody>${buf.join('')}</tbody></table>`)
      buf = []
      h = estHeight(thead, imgH)
    }
    buf.push(row)
    h += rh
  }
  if (buf.length) out.push(`${open}${thead}<tbody>${buf.join('')}</tbody></table>`)
  return out.length > 1 ? out : [table]
}

/**
 * 一整块比一页还高时继续往下拆：表格按行切，容器拆开后再套回同样的标签。
 * 拆不动就原样返回，由调用方让它独占一页
 */
function splitTallBlock (html, imgH, limit, depth = 0) {
  if (depth > 3 || estHeight(html, imgH) <= limit) return [html]
  if (/^<table\b[\s\S]*<\/table>\s*$/i.test(html)) return splitTable(html, imgH, limit)
  const box = html.match(/^<([a-zA-Z][\w-]*)([^>]*)>([\s\S]*)<\/\1>\s*$/i)
  if (!box) return [html]
  const kids = htmlBlocks(box[3])
  if (kids.length < 2) return [html]
  const out = []
  for (const kid of kids) out.push(...splitTallBlock(kid, imgH, limit, depth + 1))
  return out.length > 1 ? out.map(k => `<${box[1]}${box[2]}>${k}</${box[1]}>`) : [html]
}

/** 一页正文的高度上限（CSS px）。太高在手机上缩完看不清，太低页数多、翻着烦 */
const PAGE_LIMIT = 2400
/** 首页还有大标题和摘要，正文可用高度要扣掉一截 */
const FIRST_PAGE_HEAD = 210

/**
 * 把分段排成若干页。按「实际高度」估算而不是字数：
 * 一段几千字的长文会在段落/表格边界处切成几页（续页标「（续）」），
 * 一整张就超过一页的巨型表格则单独成页，宁可留白也不切断
 */
function paginateSections (sections, limit = PAGE_LIMIT) {
  const cost = (html, imgH) => estHeight(html, imgH)
  /** 一段正文装进页面后的实际占高（含 section 外边距和标题） */
  const chunkCost = (html, imgH) => cost(html, imgH) + SEC_OVERHEAD
  const pages = []
  let cur = []
  let used = FIRST_PAGE_HEAD
  const newPage = () => {
    if (cur.length) pages.push(cur)
    cur = []
    used = 0
  }
  /** 往当前页塞一段；塞不下就翻页，装进去的块不会因为放不下被退回上一页 */
  const put = (entry, h) => {
    if (cur.length && used + h > limit) newPage()
    cur.push(entry)
    used += h
  }
  for (const sec of sections) {
    const gallery = isGallery(sec.name, sec.html)
    const imgH = gallery ? GALLERY_IMG_H : 170
    const kind = gallery ? 'gallery' : ''
    const blocks = htmlBlocks(sec.html)
      .filter(b => textLen(b) || /<img\b/i.test(b))
      .flatMap(b => splitTallBlock(b, imgH, limit))
    let buf = []
    let cont = false
    // 续页不再重复小标题：一页里可能连着两个（续），重复的标题比不标更乱
    const name = () => (cont ? '' : sec.name)
    const emit = () => {
      if (!buf.length) return
      const html = buf.join('')
      put({ name: name(), html, kind }, chunkCost(html, imgH))
      buf = []
      cont = true
    }
    for (const b of blocks) {
      const bh = cost(b, imgH)
      // 加进这一块会溢出，就先把已攒的收尾翻页；单块本身超高也只能独占
      if (buf.length && used + chunkCost(buf.join(''), imgH) + bh > limit) emit()
      buf.push(b)
    }
    emit()
  }
  newPage()
  // 只剩一两行的小页别单独成页（前面一页放得下就并过去）
  const total = arr => arr.reduce((sum, s) => sum + cost(s.html, s.kind === 'gallery' ? GALLERY_IMG_H : 170), 0)
  for (let i = pages.length - 1; i > 0; i--) {
    if (total(pages[i]) > 900) continue
    if (total(pages[i - 1]) + total(pages[i]) > limit) continue
    pages[i - 1] = pages[i - 1].concat(pages[i])
    pages.splice(i, 1)
  }
  return pages.map((items, i) => ({ no: i + 1, first: i === 0, sections: items }))
}


/**
 * 通用长图的整页 HTML。在 JS 里直接拼，模板那边只留一个 <%=# pageHtml %> 占位：
 * art-template 处理多层嵌套的 each/if 时经常解析出错，拼字符串反而最稳
 */
function buildPageHtml (p, total, { title, summary, icon, tags, time }) {
  const head = p.first
    ? `<header class="head" style="--accent: ${esc(tags.accent || '#C9A66B')}">
      <div class="frame"><i></i><i></i><i></i><i></i></div>
      ${icon ? `<img class="icon" src="${esc(icon)}" referrerpolicy="no-referrer">` : ''}
      <div>
        ${tags.starText ? `<div class="stars">${esc(tags.starText)}</div>` : ''}
        <h1 class="title">${esc(title)}</h1>
        <div class="sub">
          <span class="brand">米游社观测枢 · 原神图鉴</span>
          ${tags.crumb ? `<span class="crumb">${esc(tags.crumb)}</span>` : ''}
          ${(tags.chips || []).map(c => `<span class="chip${c.accent ? ' el' : ''}">${esc(c.text)}</span>`).join('')}
        </div>
      </div>
    </header>
    ${summary ? `<div class="summary">${summary}</div>` : ''}`
    : `<div class="page-head"><b>${esc(title)}</b><span>${p.no} / ${total}</span></div>`
  return `<div class="page" data-page="${p.no}">
    ${head}

    <main class="sections"></main>

    <footer class="foot">
      <span>数据来源：米游社观测枢，内容版权归米哈游所有</span>
      <span>${total > 1 ? `${p.no} / ${total} 页 · ` : ''}${esc(time)}</span>
    </footer>
  </div>`
}

/** 渲染器可能返回 Buffer、Buffer 数组、segment 或 base64，统一成 Buffer 数组 */
function toBuffers (ret) {
  const out = []
  for (let x of Array.isArray(ret) ? ret : [ret]) {
    if (!x) continue
    if (typeof x === 'object' && !Buffer.isBuffer(x) && !(x instanceof Uint8Array) && 'file' in x) x = x.file
    if (Buffer.isBuffer(x)) out.push(x)
    else if (x instanceof Uint8Array) out.push(Buffer.from(x))
    else if (typeof x === 'string') {
      if (x.startsWith('base64://')) {
        out.push(Buffer.from(x.slice(9), 'base64'))
      } else if (/^file:/i.test(x)) {
        let file = x
        try { file = fileURLToPath(x) } catch { file = x.replace(/^file:\/\//, '') }
        if (fs.existsSync(file)) out.push(fs.readFileSync(file))
      } else {
        if (fs.existsSync(x)) out.push(fs.readFileSync(x))
      }
    }
  }
  return out
}

const WEAPON_DIRS = { 单手剑: 'sword', 双手剑: 'claymore', 长柄武器: 'polearm', 弓: 'bow', 法器: 'catalyst' }

/** 武器立绘：优先用喵喵插件的本地图（透明底），没有再用观测枢的图标兜底 */
export function weaponArt (weapon, dir) {
  const type = WEAPON_DIRS[weapon.type]
  if (dir && type && weapon.name) {
    const file = path.resolve(process.cwd(), dir, type, weapon.name, 'gacha.webp')
    if (fs.existsSync(file)) return { image: pathToFileURL(file).href, local: true, artType: type }
  }
  return { image: weapon.image || '', local: false, artType: type || '' }
}

/** 武器卡配色：配置成 parchment / azure 就固定，其余（默认随机）每次出图随机挑一个 */
const WEAPON_SKINS = ['parchment', 'azure']
export function pickSkin (v) {
  const s = String(v || '').trim().toLowerCase()
  return WEAPON_SKINS.includes(s) ? s : WEAPON_SKINS[Math.random() < 0.5 ? 0 : 1]
}

/** 圣遗物部件槽位 → 喵喵插件图片文件名（1~5 固定对应生之花/死之羽/时之沙/空之杯/理之冠） */
const ARTIFACT_SLOT_IDX = { 生之花: 1, 死之羽: 2, 时之沙: 3, 空之杯: 4, 理之冠: 5 }

const pieceIndexCache = new Map()
/** 喵喵插件的圣遗物数据（imgs 目录的上一级 data.json）：部件名 → { set, idx } */
function artifactPieceIndex (dir) {
  if (pieceIndexCache.has(dir)) return pieceIndexCache.get(dir)
  const map = new Map()
  try {
    const data = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), dir, '..', 'data.json'), 'utf8'))
    for (const set of Object.values(data || {})) {
      for (const [idx, piece] of Object.entries(set?.idxs || {})) {
        if (piece?.name && set?.name) map.set(piece.name, { set: set.name, idx })
      }
    }
  } catch (err) {
    // 喵喵插件没装、或目录结构变了：退回用「部位名」匹配（仍能出图，只是个别套装有偏差）
    if (err.code !== 'ENOENT') logger?.debug?.(`[${pluginName}] 读取圣遗物部件索引失败 ${dir}：${err.message}`)
  }
  pieceIndexCache.set(dir, map)
  return map
}

/**
 * 圣遗物部件立绘：优先用喵喵插件的本地图（透明底，imgs/<套装名>/1~5.webp），没有再用观测枢的图标兜底。
 * 依次按「部位名」「部件名（查喵喵的 data.json）」「部件顺序（花羽沙杯冠）」找，观测枢个别套装的部位名写法不标准时也能对上
 */
export function artifactPieceArt (setName, slot, dir, pieceName = '', order = -1) {
  if (!dir) return ''
  const fileOf = (set, idx) => {
    if (!set || !idx) return ''
    const file = path.resolve(process.cwd(), dir, set, `${idx}.webp`)
    return fs.existsSync(file) ? pathToFileURL(file).href : ''
  }
  const bySlot = Object.entries(ARTIFACT_SLOT_IDX).find(([k]) => String(slot || '').includes(k))?.[1]
  const byName = artifactPieceIndex(dir).get(pieceName)
  return fileOf(setName, bySlot) ||
    (byName ? fileOf(byName.set, byName.idx) : '') ||
    (order >= 0 && order < 5 ? fileOf(setName, order + 1) : '')
}

/**
 * CV：中日英韩四国。观测枢那份最全（喵喵 data.json 只有中/日两种）。
 * 原文是 <p>中：钱琛</p><p>日：…</p>，最后还带一句「四国语音展示请下划浏览」要去掉。
 * @returns {{lang:string, name:string}[]}
 */
function cvList (html, miao) {
  const out = []
  for (const seg of String(html || '').split(/<\/p>/i)) {
    const txt = seg.replace(/<[^>]+>/g, '').trim()
    const m = txt.match(/^(中|日|英|韩)\s*[：:]\s*(.+)$/)
    if (m) out.push({ lang: m[1], name: m[2].trim() })
  }
  // 观测枢没给全时，用喵喵的中/日补上
  if (miao) {
    if (!out.some(x => x.lang === '中') && miao.cncv) out.unshift({ lang: '中', name: miao.cncv })
    if (!out.some(x => x.lang === '日') && miao.jpcv) out.push({ lang: '日', name: miao.jpcv })
  }
  // 固定按 中日英韩 排序
  const order = { 中: 0, 日: 1, 英: 2, 韩: 3 }
  return out.sort((a, b) => order[a.lang] - order[b.lang])
}

/**
 * CV 压成一行：「中 钱琛 · 日 水濑祈 · 英 Amber Lee Connors · 韩 김하영」
 * 观测枢原文是 <p>中：钱琛</p><p>日：…</p>，最后还有一句「四国语音展示请下划浏览」要去掉。
 */
function cvLine (html) {
  const lines = String(html || '')
    // 先按段落切（<p> 里可能还嵌着 <span>，不能直接全拆成换行）
    .split(/<\/p>/i)
    .map(s => s.replace(/<[^>]+>/g, '').trim())
    .filter(Boolean)
    // 只要「X：名字」这种行，语言标记限定在中日英韩
    .map(s => s.match(/^(中|日|英|韩)\s*[：:]\s*(.+)$/))
    .filter(Boolean)
    .map(m => `${m[1]} ${m[2]}`)
  return lines.join(' · ')
}

/**
 * 角色名片：**必须用喵喵的 card.webp**，不能用观测枢的。
 *
 * 观测枢「名片」模块给的两张图都自带内容，放卡片里不对：
 *   long_img —— 完整介绍页，带旅行者头像、角色名标题、纹饰说明和获得方式
 *   card_img —— 好友列表视角的横条，左上角同样是旅行者头像
 * 喵喵的 card.webp 才是干净的纯底纹（无头像无文字）。
 * 喵喵没有这个角色时返回空，模板那一块会整块不显示。
 */
export function characterCard (name, dir) {
  if (dir && name) {
    const file = path.resolve(process.cwd(), dir, name, 'imgs', 'card.webp')
    if (fs.existsSync(file)) return pathToFileURL(file).href
  }
  return ''
}

/**
 * 读喵喵插件的角色 data.json（meta-gs/character/<名字>/data.json）。
 *
 * 比从观测枢的大段 HTML 里抠字段可靠得多：
 *   cncv/jpcv —— 中日 CV，直接给干净的字符串
 *   growAttr  —— 突破属性 { key:'cpct', value:19.2 }，key 形如 cpct/hp/atk/def，
 *                就是卡片上「突破：暴击率 +19.2%」那一格的数据来源
 *   desc      —— 一句话简介
 *   materials —— 已按 gem/boss/specialty/normal/talent/weekly 分好类
 * 喵喵没这个角色时返回 null，调用方退回观测枢的数据。
 */
const MIAO_GROW = {
  cpct: '暴击率',
  cdmg: '暴击伤害',
  hp: '生命值',
  atk: '攻击力',
  def: '防御力',
  em: '元素精通',
  er: '元素充能效率',
  spr: '元素精通'
}

function miaoData (name, dir) {
  if (!dir || !name) return null
  try {
    const file = path.resolve(process.cwd(), dir, name, 'data.json')
    if (!fs.existsSync(file)) return null
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/** 把喵喵的 growAttr 转成「暴击率 +19.2%」这种可读形式 */
function growLabel (g) {
  if (!g || !g.key) return ''
  const k = MIAO_GROW[g.key] || g.key
  const pct = ['cpct', 'cdmg', 'er'].includes(g.key)
  return `${k} +${g.value}${pct ? '%' : ''}`
}

/**
 * 角色立绘：**优先用喵喵的 gacha.webp**（统一构图、干净抠图），喵喵没有这个角色时退回观测枢的图。
 *
 * 观测枢的图构图不固定，常是大幅场景插画，同一个角色卡摆在一起风格不统一；
 * gacha.webp 是官方立绘，按高度铺满、顶部对齐，人物完整、两侧自然留白。
 */
export function characterArt (name, image, dir) {
  if (dir && name) {
    const file = path.resolve(process.cwd(), dir, name, 'imgs', 'gacha.webp')
    if (fs.existsSync(file)) return { image: pathToFileURL(file).href, local: true }
  }
  return { image: image || '', local: false }
}

/** 命之座图标：优先用喵喵插件本地图（cons-1.webp ~ cons-6.webp），没有再用观测枢的图标兜底 */
export function characterConsArt (name, level, dir) {
  if (dir && name && level) {
    const file = path.resolve(process.cwd(), dir, name, 'icons', `cons-${level}.webp`)
    if (fs.existsSync(file)) return pathToFileURL(file).href
  }
  return ''
}

const materialIndexCache = new Map()

/** 扫一遍喵喵插件材料图标目录（boss/gem/monster/normal/specialty/talent/weapon/weekly 等子目录），建立 名称 → 本地文件路径 的索引；每个进程只扫一次 */
function materialIndex (dir) {
  if (materialIndexCache.has(dir)) return materialIndexCache.get(dir)
  const map = new Map()
  try {
    const root = path.resolve(process.cwd(), dir)
    for (const sub of fs.readdirSync(root, { withFileTypes: true })) {
      if (!sub.isDirectory()) continue
      const subDir = path.join(root, sub.name)
      for (const file of fs.readdirSync(subDir)) {
        if (file.endsWith('.webp')) map.set(file.slice(0, -5), path.join(subDir, file))
      }
    }
  } catch (err) {
    // 喵喵的材料图目录不存在时，全部走观测枢图标兜底；其余错误记一笔
    if (err.code !== 'ENOENT') logger?.debug?.(`[${pluginName}] 读取材料图标索引失败 ${dir}：${err.message}`)
  }
  materialIndexCache.set(dir, map)
  return map
}

/**
 * 材料 / 掉落物图标：优先用喵喵插件的本地透明图（武器突破材料、地区特产、怪物掉落等），没有再用观测枢自己的图标兜底。
 * 喵喵插件没有食物材料图，食物走这条路查不到，照常用观测枢的图。
 */
export function materialIcon (name, dir) {
  if (!dir || !name) return ''
  const file = materialIndex(dir).get(name)
  return file ? pathToFileURL(file).href : ''
}

/** 渲染精度：配置 renderScale（50~300）换算成缩放倍数 */
export function renderScale () {
  const n = Number(getConfig().renderScale)
  return Math.min(300, Math.max(50, Number.isFinite(n) && n > 0 ? n : 100)) / 100
}

/** 只把模板渲染成 HTML 文件（不截图），量高、调试都用这个 */
export function renderTemplateFile (rd, data) {
  if (typeof rd?.dealTpl !== 'function') return null
  return rd.dealTpl(pluginName, data)
}

async function doRender (gameKey, entry, view, r, tplFile = TPL, opts = {}) {
  const rd = await getRenderer()
  const scale = renderScale()
  const pageCfg = JSON.stringify({
    remove: r.removeSelectors || [],
    imgProcess: String(r.imageProcess || '').replace(/w_(\d+)/, (_, w) => `w_${Math.round(w * Math.max(1, scale))}`),
    imgHosts: r.imageHosts || []
  }).replace(/</g, '\\u003c')

  // 注意：别用 path / resPath 这类字段名，Yunzai 渲染器会拿去当保存路径
  const data = {
    tplFile,
    saveId: `${gameKey}_${entry.id}`,
    imgType: 'jpeg',
    quality: r.quality || 90,
    // 通用长图已经自己按字数分好页，不再让渲染器再按高度硬切，免得一张表被切成两半
    multiPage: false,
    pageGotoParams: { waitUntil: 'networkidle0', timeout: r.timeout || 60000 },
    width: SIZE.entry,
    ...view,
    bodyStyle: scale === 1 ? '' : `transform:scale(${scale});transform-origin:0 0`,
    pageCfg
  }

  // 测量模式：只落 HTML、不截图，交给量高逻辑开一页量 #container 高度
  if (opts.measure) {
    if (typeof rd.dealTpl !== 'function') return null
    const file = rd.dealTpl(pluginName, data)
    return file ? path.resolve(file) : null
  }

  const started = Date.now()
  let ret
  if (typeof rd.render === 'function') ret = await rd.render(pluginName, data)
  else if (typeof rd.screenshots === 'function') ret = await rd.screenshots(pluginName, data)
  else ret = await rd.screenshot(pluginName, { ...data, multiPage: false })
  const bufs = toBuffers(ret)
  logger.mark(`[${pluginName}] 渲染 ${entry.title} ${bufs.length} 张，用时 ${Date.now() - started}ms`)
  return bufs
}


/**
 * 渲染一个条目，返回图片 Buffer 数组；不缓存图片，每次都重新生成。
 *
 * 同一条目并发查询（两个群同时发同一条）只渲染一次。去重必须在最外层：
 * 原来放在解析、排版、量高之后，等走到那里两边重活都干完了，等于没去重。
 */
export async function renderEntry (gameKey, entry, content, opts = {}) {
  const key = `${gameKey}:${entry.id}:${opts.epoch ?? 0}:${opts.dish || ''}`
  const running = inflight.get(key)
  if (running) return running
  const job = renderEntryNow(gameKey, entry, content, opts).finally(() => inflight.delete(key))
  inflight.set(key, job)
  return job
}

async function cardView (entry, content, cfg, { dish, iconOf }) {
  const r = cfg.render || {}
  const weapon = entry.path.includes('武器') ? extractWeapon(content) : null
  const character = !weapon && entry.path.includes('角色') ? extractCharacter(content) : null
  const pieceArt = (setName, slot, name, order) => artifactPieceArt(setName, slot, cfg.artifact?.artDir, name, order)
  const matIcon = name => materialIcon(name, cfg.material?.artDir)
  // nanoka 只用于「敌人」图鉴，别的分类一律不碰（它的数值只对怪物有意义）。
  // 先取一次第三方精确数值（HP/攻击/防御/精通/八项抗性），拿不到就退回观测枢的约数
  const isMonster = !weapon && !character && entry.path[entry.path.length - 1] === '敌人'
  // 这里两个网络请求（nanoka 数值 / 料理图底色采样）互不依赖，提前一起发出去再 await，
  // 别串行等——串行时最坏情况要等两次超时
  const nanoP = isMonster ? monsterStats(entry.title).catch(() => null) : Promise.resolve(null)
  // 食物图同理：观测枢那张是「料理小图 + 品质底 + 星级」的合成图，四边带白框，
  // 塞进图版怎么放都不贴合；nanoka 的 item 图标是游戏内透明原图，优先用它
  const isFood = !weapon && !character && entry.path[entry.path.length - 1] === '食物'
  const dishIconP = isFood
    ? (async () => {
        const names = new Set(dishNames(content))
        if (dish) names.add(dish)
        const map = new Map()
        await Promise.all([...names].map(async n => {
          const url = await itemIcon(n).catch(() => '')
          if (url) map.set(n, url)
        }))
        return map
      })()
    : Promise.resolve(null)
  const dishBgP = character?.dish?.img ? dishBgColor(character.dish.img) : Promise.resolve('')
  const nano = await nanoP
  const dishIcons = await dishIconP
  const card = (weapon || character) ? null : buildCard(entry, content, {
    dish,
    iconOf,
    pieceArt,
    matIcon,
    nano,
    dishIcon: dishIcons ? n => dishIcons.get(n) || '' : null
  })

  let view
  let tplFile = TPL
  if (weapon) {
    tplFile = WTPL
    const wc = cfg.weapon || {}
    const base = weapon.base || []
    const obtain = weapon.obtain || ''
    // 武器类型：新版接口自带 type，旧接口只有目录标签里的「武器类型」
    const wtype = weapon.type || (entry.tags || []).find(t => t.k === '武器类型')?.v || ''
    const rate = weapon.rate || Number(String((entry.tags || []).find(t => t.k === '武器星级')?.v || '').match(/\d/)?.[0]) || 0
    // 武器名用汉仪文黑（原神 UI 用的就是这一系），本机没有该文件时模板会回退系统字体
    const fontFile = path.resolve(process.cwd(), 'resources/common/font/HYWH-65W.woff')
    const refine = refineInfo(weapon.skillDesc || '', weapon.skillHtml || '')
    const series = materialSeries(weapon.materials || [], wc.domainDays)
    view = {
      ...weapon,
      skillDesc: highlightNumbers(refine.html),
      refineLabel: refine.label,
      type: wtype,
      rate,
      rarity: String(Math.min(5, Math.max(1, rate || 1))),
      base,
      fontUrl: fs.existsSync(fontFile) ? pathToFileURL(fontFile).href : '',
      // 双主题：parchment（羊皮纸+暗金）/ azure（蓝白），配置留空即随机
      skin: pickSkin(wc.skin),
      ...weaponArt(weapon, wc.artDir),
      width: SIZE.weapon[0],
      height: SIZE.weapon[1],
      // 属性面板：固定两行（攻击力 / 副词条），副词条缺失时第二行放获取途径
      panel: statPanel(base, obtain),
      stars: Array.from({ length: Math.min(rate, 5) }, (_, i) => i),
      // 立绘背景星芒按星级取色（五星金 / 四星紫 / 三星及以下蓝），和游戏里一致
      rayId: rate >= 5 ? 'ray5' : rate >= 4 ? 'ray4' : 'ray3',
      // 材料图标：优先用喵喵的透明底图（local=true，模板据此决定要不要画格子底）；
      // 退回观测枢的图标时它自带品质底色和星级，模板里直接铺满、不再套框
      materials: (weapon.materials || []).map(m => {
        const local = matIcon(m.name)
        return { ...m, img: local || m.img, local: !!local }
      }),
      // 材料列数：按数量选一个能整除的列数，别让最后一行空出半排。
      // 12 个 → 4 列 3 行（正好铺满）；10 个 → 5 列 2 行；9 个 → 3 列 3 行
      matCols: matColumns((weapon.materials || []).length),
      days: series.days,
      seriesTitle: series.title,
      obtainWide: String(weapon.obtain || '').length > 6,
      time: '',
      entryId: entry.id
    }
  } else if (character) {
    tplFile = ChTPL
    const cc = cfg.character || {}
    const charMat = m => {
      const local = matIcon(m.name)
      return { ...m, img: local || m.img, local: !!local }
    }
    // 喵喵的角色 data.json：补 CV、突破属性、简介这些观测枢给得不干净或没有的字段
    const miao = miaoData(character.name, cc.artDir)
    // 料理图四角透明，采样它的边缘色当容器底色，圆角处才不会漏出卡片色
    // 请求在函数开头就发出了（dishBgP），这里只是等结果，不额外占时间
    const dishBg = await dishBgP
    view = {
      ...character,
      element: character.element || (entry.tags || []).find(t => t.k === '元素')?.v || '',
      ...characterArt(character.name, character.image, cc.artDir),
      // 名片一律用喵喵的 card.webp（观测枢那两张都带旅行者头像）
      namecard: characterCard(character.name, cc.artDir),
      // 天赋材料和突破材料一样优先用喵喵的透明底图标；喵喵没有的（如智识之冕）才用观测枢的，
      // 观测枢的是自带品质底色和星级的卡片图，模板里不加内边距直接铺满方块（local=false），不然就成了框里套框
      materials: character.materials.map(charMat),
      talentMaterials: (character.talentMaterials || []).map(charMat),
      // 概览页只展示 5 类关键素材（特产/幻人/周本/怪物/天赋书），避免 10 个格子铺一大片
      keyMaterials: keyMaterials(character.materials.map(charMat), (character.talentMaterials || []).map(charMat)),
      dishBg,
      // 角色属性：90 级基础 / 满级含武器 两套并排
      attrs: charAttrs(miao),
      // 一句话简介：喵喵的 desc 比观测枢的长篇概述更适合放标题下
      intro: miao?.desc || '',
      // CV：中日英韩四国，观测枢那份最全（喵喵只有中日）
      cvList: cvList(character.cv, miao),
      constellations: character.constellations.map(c => {
        const local = characterConsArt(character.name, c.level, cc.artDir)
        // 命座名通常是一整句诗（「爱是难驯鸟，哀乞亦无用。」），一排六格放不下，
        // 去掉书名号只留前半句，完整名字放 title 里
        // 命座名是一整句诗，图标下放不下。名字统一列在底部图例里，这里只去掉书名号
        const plainName = String(c.name || '').replace(/[「」『』]/g, '').trim()
        return { ...c, icon: local || c.icon, localIcon: !!local, plainName }
      }),
      stars: Array.from({ length: Math.min(character.star || 0, 5) }, (_, i) => i),
      rarity: String(Math.min(5, Math.max(1, character.star || Number(String((entry.tags || []).find(t => t.k === '星级')?.v || '').match(/[1-5]/)?.[0]) || 5))),
      // 角色卡也支持双主题，配置留空即随机
      skin: pickSkin(cc.skin),
      width: SIZE.character,
      height: 0,
      time: '',
      entryId: entry.id
    }
    // 一张长图在手机上缩下来字太小，拆成概览、战斗天赋、固有天赋几张窄图，没内容的页不出
    // 天赋页原本 6 个技能挤一页，3 张数值表把高度撑到 5000+，手机上缩得看不清；
    // 战斗天赋按倍率表或标签识别，兼容旧接口没有倍率表的普通攻击/战技/爆发
    const isCombatTalent = t => t.table || /普通攻击|元素战技|元素爆发/.test(t.tag || '')
    view.activeTalents = view.talents.filter(isCombatTalent)
    view.passiveTalents = view.talents.filter(t => !isCombatTalent(t))
    view.pages = [
      'overview',
      view.activeTalents.length && 'talents',
      view.passiveTalents.length && 'passive'
      // 命之座和推荐装备两块已去掉（用户要求），模板里对应分支也一并删了
    ].filter(Boolean)
  } else if (card) {
    tplFile = CTPL
    const cc = cfg.card || {}
    // 标题用汉仪文黑，和武器卡一致；缺字体时模板回退系统黑体
    const fontFile = path.resolve(process.cwd(), 'resources/common/font/HYWH-65W.woff')
    const w = SIZE.card[0]
    view = {
      ...card,
      fontUrl: fs.existsSync(fontFile) ? pathToFileURL(fontFile).href : '',
      // 双主题：parchment（羊皮纸+暗金）/ azure（蓝白），配置留空即随机
      skin: pickSkin(cc.skin),
      rarity: card.stars ? String(Math.min(5, Math.max(1, card.stars))) : '',
      stars: Array.from({ length: Math.min(card.stars || 0, 5) }, (_, i) => i),
      summary: card.summary || '',
      art: card.art || null,
      bottom: card.bottom || '',
      width: w,
      height: card.mainHeight ? 0 : SIZE.card[1],
      // 让内容决定版式：横版装不下就转 760 宽的竖版，再多就分页（见 layoutCard）
      mode: 'wide',
      tallWidth: 760,
      mainHeight: card.mainHeight || 0,
      time: '',
      entryId: entry.id
    }
    Object.assign(view, await layoutCard(entry, view, r))
  } else return null
  return { view, tplFile }
}

async function renderEntryNow (gameKey, entry, content, opts) {
  const cfg = getConfig()
  const r = cfg.render || {}
  let prepared
  try {
    prepared = await cardView(entry, content, cfg, opts)
  } catch (err) {
    logger.warn(`[${pluginName}] 卡片解析失败「${entry.title}」，回退观测枢正文：${err.message}`)
  }
  let { view, tplFile = TPL } = prepared || {}
  if (!view) {
    const sections = pickSections(content, r)
    if (!sections.length) throw new Error('这个条目没有可显示的正文')
    const icon = [entry.icon, content.icon].find(u => typeof u === 'string' && /^https?:\/\//.test(u)) || ''
    const pages = paginateSections(sections)
    const title = content.title || entry.title
    const summary = typeof content.summary === 'string' ? content.summary.trim() : ''
    const tags = headerTags(entry.tags)
    view = {
      title,
      pages,
      summary, icon, tags,
      pageCount: pages.length,
      rarity: tags.stars ? String(Math.min(5, Math.max(1, tags.stars))) : '',
      entryId: entry.id
    }
  }

  view.time = new Date().toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' })

  opts.onStart?.()
  const bufs = []
  // 角色卡用页名，竖版卡片用 part，通用长图用 no。
  const pageList = view.pages
  if (pageList) {
    // 分页逐张排队渲染，不一次占住渲染器太久
    for (const [i, item] of pageList.entries()) {
      const page = typeof item === 'string' ? item : item.part ?? item.no
      const pv = { ...view, page, pageNo: i + 1, pageCount: pageList.length }
      if (tplFile === CTPL) pv.pages = [item]
      if (tplFile === TPL) {
        pv.pages = [item]
        pv.pageHtml = buildPageHtml(item, pageList.length, view)
        // 正文嵌入 script[type=text/plain]，避免提前闭合。
        pv.sections = item.sections.map(sec => ({
          ...sec, page, html: String(sec.html || '').replace(/<\/(script)/gi, '<\\/$1')
        }))
      }
      bufs.push(...await enqueue(() => doRender(gameKey, { ...entry, id: `${entry.id}_${page}`, title: `${entry.title}·${i + 1}` }, pv, r, tplFile)))
    }
  } else {
    bufs.push(...await enqueue(() => doRender(gameKey, entry, view, r, tplFile)))
  }
  if (!bufs.length) throw new Error('渲染器没有返回图片，看一下后台日志')
  return bufs
}

/** 渲染帮助页（网页排版，不是纯文字）；调用方自己接住失败情况，退回纯文字帮助 */
export async function renderHelp (gameKey, view) {
  const cfg = getConfig()
  const r = cfg.render || {}
  const data = {
    ...view,
    width: 1280,
    height: 0,
    time: new Date().toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' })
  }
  const bufs = await enqueue(() => doRender(gameKey, { id: 'help', title: '帮助' }, data, r, HTPL))
  if (!bufs.length) throw new Error('渲染器没有返回图片，看一下后台日志')
  return bufs
}
