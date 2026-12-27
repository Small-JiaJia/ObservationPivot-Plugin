import { esc, strip, isUrl } from './html.js'
import { sanitizeHtml } from './sanitize.js'
import { highlightNumbers } from './highlight.js'
import { pluginName } from './config.js'

/** 卡片解析遇到坏数据时跳过的细节，统一按项目的 logger 写法留痕 */
const debugLog = msg => logger.debug(`[${pluginName}] ${msg}`)

const flat = x => (x && typeof x === 'object' && !Array.isArray(x) && 'value' in x) ? [].concat(x.value ?? []).join('') : x

/** 正文清洗：去掉内联样式和高亮标记，统一交给模板排版；数值按主题色高亮（已有 .hl/b 不重复处理） */
function clean (html) {
  return highlightNumbers(sanitizeHtml(html)
    .replace(/<sup\b[^>]*>[\s\S]*?<\/sup>/gi, '')
    .replace(/<\/?(html|head|body)\b[^>]*>/gi, '')
    .replace(/\sstyle="[^"]*"/gi, '')
    .replace(/<\/?(mark|span|a)\b[^>]*>/gi, '')
    .replace(/<p[^>]*>(\s|&nbsp;|<br[^>]*>)*<\/p>/gi, '')
    .trim())
}

const STAR_WORDS = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5 }
const starOf = v => {
  const m = String(v ?? '').match(/([一二三四五1-5])\s*星/)
  return m ? STAR_WORDS[m[1]] || Number(m[1]) : 0
}
/** 一个词条可能带多个星级标签（圣遗物常见「五星 + 四星」两档），取最高那档画星星 */
const maxStarOf = (entry, ...keys) => Math.max(0, ...(entry.tags || []).filter(t => keys.includes(t.k)).map(t => starOf(t.v)))
const tag = (entry, ...keys) => (entry.tags || []).find(t => keys.includes(t.k))?.v || ''

/** 旧版正文里 obc-tmpl 组件的 data-data（URL 编码的 JSON） */
function parseParts (content) {
  const out = []
  for (const s of Array.isArray(content?.contents) ? content.contents : []) {
    for (const m of String(s?.text ?? '').matchAll(/data-data="([^"]+)"/g)) {
      try {
        for (const p of [].concat(JSON.parse(decodeURIComponent(m[1])))) if (p?.tmplKey) out.push(p)
      } catch (err) {
        // 单个组件解不出来不该拖垮整张卡，但得留痕：旧版正文里格式损坏很常见，
        // 静默吞掉的话表现为「某些菜/材料莫名消失」，事后完全没法定位
        debugLog(`正文组件解析失败（已跳过）：${err.message}`)
      }
    }
  }
  return out
}

const block = (title, body, cls = '') => body ? `<div class="card block ${cls}">${title ? `<h2>${esc(title)}</h2>` : ''}${body}</div>` : ''
const textBlock = (title, html, cls = '') => html ? block(title, `<div class="rich fit">${html}</div>`, cls) : ''
const rowsBlock = (title, rows, cls = '') => {
  const body = rows.filter(r => r.html).map(r => `<div class="row"><span class="row-k">${esc(r.k)}</span><div class="row-v rich">${r.html}</div></div>`).join('')
  return body ? block(title, `<div class="fit">${body}</div>`, cls) : ''
}

/** 数值（带千分位、小数、百分号）切开：数字部分包成 <b>，其余原样，用来突出奇怪/美味之间唯一真正不同的地方 */
const NUM_RE = /\d[\d,.]*(?:\.\d+)?\s*[%％]?/g
const markNums = s => s.replace(NUM_RE, m => `<b>${m}</b>`)

/** 多条同构文本（各品质料理效果）求公共部分：按句拆开，位置和字面都一致的句子抽出来只留一句 */
const splitSentences = s => s.match(/[^。；;]+[。；;]?/g) || [s]
// 比较时忽略标点差异（「时，仅」和「时仅」是同一句话，原文本身就不统一）
const normSentence = s => s.replace(/[\s，,、]/g, '')
function diffLines (texts) {
  const lists = texts.map(t => splitSentences(String(t || '').trim()))
  const keys = lists.map(l => l.map(normSentence))
  const n = Math.min(...lists.map(l => l.length))
  // 前缀一致 → 公共前句；后缀一致 → 公共后句（通常都是「多人游戏时…」这类套话）
  let head = 0
  while (head < n && keys.every(k => k[head] === keys[0][head])) head++
  let tail = 0
  while (tail < n - head && keys.every(k => k[k.length - 1 - tail] === keys[0][keys[0].length - 1 - tail])) tail++
  const kept = lists.map((l, i) => l.slice(head, l.length - tail).join('').trim())
  const common = { head: lists[0].slice(0, head).join(''), tail: lists[0].slice(lists[0].length - tail).join('') }
  // 抽出来的公共句反而更长，说明各条本来就不一样，退化成整句高亮
  const short = kept.every(k => k && k.length <= texts[0].length)
  return short ? { kept, common } : { kept: texts.map(t => String(t || '').trim()), common: { head: '', tail: '' } }
}

/** 各品质效果：共用的开头/结尾收成一句灰字，中间真正不同的部分按数值高亮 */
function effectRows (items, single) {
  const texts = items.map(i => i.effect.join(' ') || '')
  const { kept, common } = items.length > 1 ? diffLines(texts) : { kept: texts, common: { head: '', tail: '' } }
  const rows = items.map((i, idx) => {
    const head = i.tier === '特色' && !single ? `<p class="dish-name"><b>${esc(i.name)}</b>${i.obtain ? `（${esc(i.obtain)}）` : ''}</p>` : ''
    return { k: single ? '效果' : i.tier, html: head + `<p>${markNums(esc(kept[idx] || '—'))}</p>` }
  })
  const tail = [common.head, common.tail].filter(Boolean).join('')
  return { rows, common: tail, commonVisible: !!tail }
}

const iconsBlock = (title, items, cls = '') => {
  const body = items.filter(i => i.name || i.img).map(i =>
    `<div class="icon-cell"><div class="tile">${i.img ? `<img src="${esc(i.img)}">` : ''}${i.num ? `<span class="num">${esc(i.num)}</span>` : ''}</div><span class="icon-name">${esc(i.name)}</span></div>`
  ).join('')
  return body ? block(title, `<div class="icons">${body}</div>`, cls) : ''
}
const tagsBlock = (title, items, cls = '') => {
  const body = items.filter(Boolean).map(t => `<span class="tag">${esc(t)}</span>`).join('')
  return body ? block(title, `<div class="tags">${body}</div>`, cls) : ''
}

/** 页面里的词条卡片（custom-entry-wrapper），取名称和图片 */
function entryCards (html) {
  const out = []
  for (const [t] of String(html ?? '').matchAll(/<span\b[^>]*class="[^"]*custom-entry-wrapper[^"]*"[^>]*>/g)) {
    const name = strip(t.match(/data-entry-name="([^"]+)"/)?.[1])
    const img = t.match(/data-entry-img="([^"]+)"/)?.[1]
    const num = strip(t.match(/data-entry-amount="([^"]*)"/)?.[1])
    if (name && img && !out.some(c => c.name === name)) out.push({ name, img, num })
  }
  return out
}

/** [{ key, value: [...] }] → { 去掉冒号的 key: 清洗后的 HTML } */
const kv = list => Object.fromEntries((Array.isArray(list) ? list : []).map(a => [strip(a.key).replace(/[：:]$/, ''), clean([].concat(a.value ?? []).join(''))]))
const widget = (content, test) => (Array.isArray(content?.widgets) ? content.widgets : []).find(test)

const chip = (k, v) => {
  const t = strip(v)
  // 「获得方式 / 食谱获取」这类说明性字段一定是整行：短了被推成两端对齐像排版错误，
  // 长了右对齐换行又会把第二行孤零零挂在右边，所以按标签判定而不是按字数
  const wide = /获得方式|食谱获[得取]|获取途径/.test(k) || t.length > 10
  return t ? { k, v: t, wide } : null
}

/** 道具字段：新版 material_base_info 组件，旧版 material 模板 */
function materialInfo (content) {
  const ws = Array.isArray(content?.widgets) ? content.widgets : []
  const main = ws.find(w => w.id === 'material_base_info' && w.data?.name)
  if (main) {
    const d = main.data
    const fields = {}
    const raw = {}
    for (const a of Array.isArray(d.attr) ? d.attr : []) {
      const key = strip(a.key)
      raw[key] = [].concat(a.value ?? []).join('')
      fields[key] = clean(raw[key])
    }
    return { name: strip(d.name), image: d.img || d.image || content.icon, star: Number(d.star) || 0, fields, raw }
  }
  const part = parseParts(content).find(p => p.tmplKey === 'material' && p.partKey === 'main')
  if (!part) return null
  const d = part.data || {}
  const fields = {}
  const raw = {}
  for (const c of Array.isArray(d.content) ? d.content : []) {
    const key = strip(c.name)
    raw[key] = c.content
    fields[key] = clean(c.content)
  }
  if (d.proceed) fields['获得方式'] = clean(d.proceed)
  return { name: strip(d.name), image: d.image || content.icon, star: 0, fields, raw }
}

const FOOD_TIERS = ['奇怪', '普通', '美味', '特色']

/** 加工材料 HTML 拆成 [{ name, num, img }]：优先读词条卡片的 data-entry-*，其次按 <img>鸟蛋*4 的文字 */
function materialList (html) {
  const h = String(html ?? '')
  const out = []
  for (const [t] of h.matchAll(/<span\b[^>]*class="[^"]*custom-entry-wrapper[^"]*"[^>]*>/g)) {
    const name = strip(t.match(/data-entry-name="([^"]+)"/)?.[1])
    if (name) out.push({ name, num: strip(t.match(/data-entry-amount="([^"]+)"/)?.[1]), img: t.match(/data-entry-img="([^"]+)"/)?.[1] })
  }
  if (out.length) return out
  for (const m of h.matchAll(/<img[^>]*src="([^"]+)"[^>]*>([\s\S]*?)(?=<img|$)/gi)) {
    const t = strip(m[2]).match(/^(.+?)\s*[*×xX]\s*(\d+)/)
    if (t) out.push({ img: m[1], name: t[1].trim(), num: t[2] })
  }
  if (!out.length) {
    for (const t of strip(h).matchAll(/([^\s*×，,、；;]+)\s*[*×]\s*(\d+)/g)) out.push({ name: t[1], num: t[2] })
  }
  return out
}

/** 效果段落拆成 效果行 / 获得方式 / 食谱获取 */
function splitEffect (html) {
  const out = { effect: [], obtain: '', recipe: '' }
  const paras = [...String(html ?? '').matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)].map(m => m[1])
  for (const p of paras.length ? paras : [html]) {
    const t = strip(p)
    if (/^获得方式[：:]/.test(t)) out.obtain = t.replace(/^获得方式[：:]\s*/, '')
    else if (/^食谱获[得取][：:]/.test(t)) out.recipe = t.replace(/^食谱获[得取][：:]\s*/, '')
    else if (t) out.effect.push(t.replace(/^使用效果[：:]\s*/, ''))
  }
  return out
}

/** 食物各品质：旧版每个品质一个 food 模板，新版每个品质一个 material_base_info 组件；iconOf 给旧版材料补图标 */
function foodItems (content, iconOf = () => '', matIcon = () => '') {
  const old = parseParts(content).filter(p => p.tmplKey === 'food' && p.data?.name).map(p => p.data)
  if (old.length) {
    return old.map(d => ({
      name: strip(d.name),
      img: d.image,
      star: Number(d.rate) || 0,
      desc: clean(d.description),
      mats: (d.material || []).map(m => ({ name: strip(m.name), num: strip(m.num), img: matIcon(strip(m.name)) || m.icon || iconOf(strip(m.name), m.url) })),
      proceed: strip(d.proceed),
      ...splitEffect(d.effect)
    }))
  }
  const ws = Array.isArray(content?.widgets) ? content.widgets : []
  return ws.filter(w => w.id === 'material_base_info' && strip(w.data?.name)).map(w => {
    const d = w.data
    const f = {}
    for (const a of Array.isArray(d.attr) ? d.attr : []) f[strip(a.key)] = [].concat(a.value ?? []).join('')
    const eff = splitEffect(f['使用效果'])
    return {
      name: strip(d.name),
      img: d.img || d.image,
      star: Number(d.star) || 0,
      desc: clean(f['描述']),
      mats: materialList(d.materials?.value).map(m => ({ ...m, img: matIcon(m.name) || m.img })),
      proceed: '',
      effect: eff.effect,
      obtain: strip(f['获得方式']) || eff.obtain,
      recipe: strip(f['食谱获得'] || f['食谱获取']) || eff.recipe
    }
  })
}

/** 食物页里的各品质料理名（奇怪 / 美味 / 特色料理等），用来建立搜索别名 */
export function dishNames (content) {
  return foodItems(content).map(i => i.name).filter(Boolean)
}

const matsBlock = mats => {
  const list = mats.filter(m => m.name && m.name !== '无')
  return list.some(m => m.img)
    ? iconsBlock('加工材料', list)
    : tagsBlock('加工材料', list.map(m => `${m.name}${m.num ? ` ×${m.num}` : ''}`))
}

/** 单独一道料理（特色料理 / 奇怪 / 美味品质）的卡片，注明所属的原料理 */
function dishCard (entry, content, dish, normal, opts = {}) {
  const title = strip(entry.title)
  const dishIcon = opts.dishIcon || (() => '')
  return {
    kind: '食物',
    name: dish.name,
    stars: dish.star || normal.star || starOf(tag(entry, '食物星级', '星级')),
    summary: `「${title}」的${dish.tier === '特色' ? '特色料理' : `${dish.tier}品质`}`,
    art: { mode: 'plate', images: [dishIcon(dish.name) || dish.img || normal.img || content.icon] },
    chips: [chip('获得方式', dish.obtain || dish.proceed), chip('食谱获取', dish.recipe || normal.recipe)],
    left: textBlock('', dish.desc, 'grow') + iconsBlock('原料理', [{ name: title, img: dishIcon(title) || normal.img }], 'round'),
    right: rowsBlock('料理效果', [{ k: '效果', html: dish.effect.map(t => `<p>${esc(t)}</p>`).join('') }], 'grow') +
      matsBlock(dish.mats.length ? dish.mats : normal.mats)
  }
}

/** 食物右栏「料理数据」卡：品质效果表 + 加工材料，合成一张大卡 */
function recipeBlock (rows, note, mats) {
  const body = rows.map(r => `<div class="row"><span class="row-k">${r.k}</span><div class="row-v rich">${r.html}</div></div>`).join('')
  const noteHtml = note ? `<p class="eff-note">${note}</p>` : ''
  const matItems = (mats || []).map(m => `<div class="mat-item"><div class="tile">${m.img ? `<img src="${esc(m.img)}" referrerpolicy="no-referrer">` : ''}${m.num ? `<span class="num">${esc(m.num)}</span>` : ''}</div><span class="icon-name">${esc(m.name)}${m.num ? ' ×' + esc(m.num) : ''}</span></div>`).join('')
  const matHtml = mats && mats.length
    ? `<div class="recipe-sub"><span class="sub-label">加工材料</span><span class="sub-line"></span></div><div class="mat-grid" style="--cols: ${Math.min(mats.length, 4)}">${matItems}</div>`
    : ''
  return `<div class="card block recipe"><h2>料理数据</h2><div class="fit">${body}</div>${noteHtml}${matHtml}</div>`
}

/** 食物左栏「档案」卡：描述文字 + 特色料理图标，两者合成一张，不再各占一个空盒子 */
function dossierBlock (desc, specials) {
  // desc 本身就是 HTML 片段（<p>…</p>），不能再 esc
  const text = desc ? `<div class="dossier-desc rich">${desc}</div>` : ''
  // 特色料理用网格均分整行宽度：2 个就各占一半，不会只堆在左边
  const sp = specials.length
    ? `<div class="dossier-sub">特色料理</div><div class="dish-grid" style="--cols: ${Math.min(specials.length, 3)}">${specials.map(x => `<div class="dish-item"><div class="tile"><img src="${esc(x.img || '')}" referrerpolicy="no-referrer"></div><span class="icon-name">${esc(x.name)}</span></div>`).join('')}</div>`
    : ''
  if (!text && !sp) return ''
  return `<div class="card block dossier"><h2>菜肴档案</h2>${text}${sp}</div>`
}

function food (entry, content, { dish, iconOf, matIcon, dishIcon } = {}) {
  const title = strip(entry.title)
  // nanoka 的透明原图优先（观测枢给的是「料理图 + 品质底 + 星级」的合成图，边缘带白框）
  const artOf = n => dishIcon?.(n) || ''
  // 「奇怪/美味」不总带「的」：薄荷泡泡糖的劣化版直接叫「奇怪薄荷泡泡糖」，
  // 原来只认「奇怪的」前缀，会把它当成特色料理单独开一张卡
  const tierOf = n => /^奇怪/.test(n) ? '奇怪' : /^美味/.test(n) ? '美味' : n === title ? '普通' : '特色'
  const items = foodItems(content, iconOf, matIcon)
    .map(i => ({ ...i, tier: tierOf(i.name) }))
    .sort((a, b) => FOOD_TIERS.indexOf(a.tier) - FOOD_TIERS.indexOf(b.tier))
  if (!items.length) return null
  const normal = items.find(i => i.tier === '普通') || items[0]
  const focus = dish && items.find(i => i.name === dish)
  if (focus && focus !== normal) return dishCard(entry, content, focus, normal, { dishIcon })
  const single = items.length === 1
  const eff = effectRows(items, single)
  const rows = eff.rows
  const specials = single ? [] : items.filter(i => i.tier === '特色').map(i => ({ name: i.name, img: artOf(i.name) || i.img }))
  return {
    kind: '食物',
    name: title,
    stars: normal.star || starOf(tag(entry, '食物星级', '星级')),
    art: { mode: 'plate', images: [artOf(normal.name) || normal.img || content.icon] },
    chips: [chip('获得方式', normal.obtain || normal.proceed), chip('食谱获取', normal.recipe)],
    // 左栏一张「档案」卡：描述 + 特色料理，右侧一张卡：效果表 + 材料
    left: dossierBlock(normal.desc, specials),
    // 各品质共用的套话收成一行灰字，不必四行重复
    effNote: eff.commonVisible ? esc(eff.common) : '',
    right: recipeBlock(rows, eff.commonVisible ? esc(eff.common) : '', normal.mats)
  }
}

/** 字段里带词条链接/图标的（比如“锻造材料”）改成和食物加工材料一样的小图标格子；纯文字字段保持原样 */
function splitMaterialFields (fields, raw, matIcon = () => '') {
  const rows = []
  const blocks = []
  for (const [k, html] of Object.entries(fields)) {
    if (k === '获得方式') continue
    const r = raw[k]
    const list = r && /<img\b|custom-entry-wrapper|entry-material-box/i.test(r) ? materialList(r).map(m => ({ ...m, img: matIcon(m.name) || m.img })) : []
    if (list.length) blocks.push(iconsBlock(k, list))
    else rows.push({ k, html })
  }
  return { rows, blocks }
}

function item (entry, content, { matIcon } = {}) {
  const info = materialInfo(content)
  if (!info) return null
  const f = info.fields
  const { rows, blocks } = splitMaterialFields(f, info.raw || {}, matIcon)
  return {
    kind: tag(entry, '道具类型') || '道具',
    name: info.name || entry.title,
    stars: info.star || starOf(tag(entry, '星级')),
    art: { mode: 'circle', images: [info.image] },
    chips: [chip('获取途径', tag(entry, '获取方式'))],
    left: textBlock('获得方式', f['获得方式'], 'grow'),
    right: rowsBlock('', rows, 'grow') + blocks.join('')
  }
}

/** 新版敌人：monster_base_info（属性 / 掉落 / 预览图）+ 攻略方法 / 背景故事 / 数据参考模块 */
/**
 * 原魔卡：不要攻略方法（篇幅占七到八成，且多为编辑写的长文），改成数据面板式。
 * 版面：左侧立绘 + 背景故事；右侧上方属性条（元素/生命/抗性），中间掉落物，底部攻击方式。
 */
/** 原魔数据面板：属性三格 + 抗性 + 攻击方式 + 出没 + 掉落，拼成 left 的 HTML */
function monsterPanel ({ stats, resist, resistRows = [], attackList, where, extraTables = [] }) {
  const statCells = stats.map(s => `<div class="mstat-cell${s.cls === 'el' ? ' is-el' : ''}${s.cls === 'hp' ? ' hp' : ''}${s.cls === 'hp2' ? ' hp2' : ''}"><span class="mstat-k">${esc(s.k)}</span><span class="mstat-v rich">${s.v}</span></div>`).join('')
  const moves = attackList.length
    ? `<div class="card block moves"><h2>攻击方式</h2><div class="move-list">${attackList.map(a => `<span class="move">${esc(a)}</span>`).join('')}</div></div>`
    : ''
  // 抗性：有八项精确数值就排成色块条（负抗标绿、高抗标红），没有就用观测枢的文字描述
  const resistHtml = resistRows.length
    ? `<div class="card block resist"><h2>伤害抗性</h2><div class="resist-grid">${resistRows.map(r => {
        // 只有负抗（易伤）才高亮，正抗统一中性色，否则满屏红看不出重点
        const cls = r.v < 0 ? 'low' : r.v >= 70 ? 'high' : 'zero'
        return `<div class="resist-cell ${cls}"><span class="resist-el">${esc(r.k)}</span><span class="resist-val">${r.v > 0 ? '+' : ''}${r.v}%</span></div>`
      }).join('')}</div></div>`
    : (resist
        ? `<div class="card block resist"><h2>抗性</h2><div class="resist-text rich">${resist}</div></div>`
        : '')
  // 其余形态的数据表（多阶段 Boss），横向排列
  const extraHtml = extraTables.length
    ? `<div class="card block extra-stats"><h2>其他形态</h2><div class="extra-list">${extraTables.map(t => `<div class="extra-row"><span class="extra-name">${esc(t.name)}</span><span class="extra-hp">${esc(t.hp)}${t.rel ? '　' + esc(t.rel) : ''}</span></div>`).join('')}</div></div>`
    : ''
  const whereHtml = where
    ? `<div class="where"><span class="where-k">出没</span><span class="where-v">${esc(where)}</span></div>`
    : ''
  // 列数跟着格数走：3 格三列、5 格五列
  return `<div class="mstat" style="--cols: ${stats.length}">${statCells}</div>${extraHtml}${resistHtml}${moves}${whereHtml}`
}

/** 原魔掉落物：单独一张通栏卡，放 bottom */
function monsterDrops (drops, cols) {
  if (!drops || !drops.length) return ''
  const items = drops.map(d => `<div class="drop-item"><div class="tile">${d.img ? `<img src="${esc(d.img)}" referrerpolicy="no-referrer">` : ''}${d.num ? `<span class="num">${esc(d.num)}</span>` : ''}</div><span class="icon-name">${esc(d.name)}</span></div>`).join('')
  return `<div class="card block drops-area"><h2>掉落物品</h2><div class="drop-grid" style="--cols: ${cols || 6}">${items}</div></div>`
}

/** 多元素 Boss 的元素字段可能是「岩，水，冰，火，雷」，拆成小标签，别把格子撑高 */
function elTags (raw) {
  // 原始值可能带 <p> 等标签（多元素 Boss 常见），先剥掉再拆
  const plain = String(raw || '').replace(/<[^>]+>/g, '')
  const list = plain.split(/[，,、\s\/]+/).map(s => s.trim()).filter(Boolean)
  if (!list.length) return '—'
  if (list.length === 1) return esc(list[0])
  return list.map(e => `<i class="el-tag">${esc(e)}</i>`).join('')
}

/**
 * 观测枢的生命值字段有两种写法：
 *   「世界8(93级)：120.69w / 世界9(103级)：176.71w」——普通敌人，按世界等级给
 *   「TPS(20级)：41.25k」——TPS 测算模式，这里的 20 级是**该模式的基准等级**，不是怪物等级
 * 直接照搬容易让人误读成「怪物只有 20 级」，所以把 TPS 的说法改成「TPS 测算 · 基准 20 级」。
 */
function hpText (raw) {
  const t = strip(String(raw || '').replace(/\[\d+\]/g, ''))
  const m = t.match(/^TPS\s*[（(]\s*(\d+)\s*级\s*[)）]\s*[：:]\s*(.+)$/)
  if (!m) return t
  return `${m[2]}（TPS 测算 · 基准 ${m[1]} 级）`
}

/**
 * 背景故事里偶尔会混进「挑战后掉落某某」的掉落说明。
 *
 * 观测枢把掉落物条目直接续写在 rich_text 后面，「多托雷」一条就有 5529 字，
 * 其中只有前面 219 字是真的背景，剩下全是四份「异质的树髓」试验报告——
 * 不切掉的话左栏故事会顶到 9 行上限还读不完，读者一脸问号。
 * 已缓存 425 个敌人里只有这一条有这种情况，但切一刀成本几乎为零。
 */
function storyText (html) {
  const txt = strip(html || '')
  const cut = txt.search(/此外[，,]?\s*挑战/)
  return (cut > 2 ? txt.slice(0, cut) : txt).trim()
}

function newMonster (entry, content, opts = {}) {
  const { matIcon = () => '' } = opts
  const base = widget(content, w => w.id === 'monster_base_info')?.data
  if (!base) return null
  const attr = kv(base.attr)
  const story = widget(content, w => w.module === '背景故事')?.data || {}
  const storyKv = kv(story.attr)
  // 数据参考可能有「多张表」：多阶段 / 多形态 Boss 各一份（如烁晶之人 + 斯露德），
  // 以前只取第一张会漏掉其余形态的数值
  const statTables = (widget(content, w => w.id === 'equipment_growth_info' && w.module.includes('数据'))?.data?.list || [])
    .map(t => ({ name: strip(t.tab_name), kv: kv(t.attr) }))
    .filter(t => t.kv['生命值'] || t.kv['抗性信息'] || t.kv['相对生命值'])
  const stats = statTables[0]?.kv || {}
  const where = strip(
    widget(content, w => w.id === 'timeline_base_info')?.data?.list?.[0]?.attr?.[0]?.value
  )
  const drops = (base.feedback || []).map(f => {
    const name = strip(f.nickname)
    return { name, img: matIcon(name) || f.img, num: Number(f.amount) > 0 ? String(f.amount) : '' }
  })
  const element = attr['元素'] || tag(entry, '元素')
  // 掉落物按数量决定排几列：13 个以上 6 列、9 个以上 5 列，其余 4 列
  // 横版 1280 宽，8 列能把 13~15 个掉落压到 2 行
  const dropCols = drops.length > 12 ? 8 : drops.length > 8 ? 6 : 4
  const attacks = strip(attr['攻击方式'])
  const attackList = attacks ? attacks.split(/[、,，]/).map(s => s.trim()).filter(Boolean) : ''
  // 属性三格：元素 / 生命值 / 相对生命值
  // nanoka 有精确数值时优先用它（观测枢只有「120.69w」这种约数），拿不到就退回观测枢原话
  // nanoka 数值只给原魔用，其他分类即便传进来也忽略
  const nx = (entry.path?.[entry.path.length - 1] === '敌人' ? opts.nano : null) || null
  const fmt = n => n == null ? '' : Number(n).toLocaleString('en-US')
  const statCells = nx
    ? [
        { k: '元素', v: elTags(element), cls: 'el' },
        { k: '生命值 (Lv.100)', v: fmt(nx.hp) || '—', cls: 'hp' },
        { k: '攻击力', v: fmt(nx.atk) || '—', cls: 'hp2' },
        { k: '防御力', v: fmt(nx.def) || '—', cls: 'hp2' },
        { k: '元素精通', v: String(nx.em ?? 0), cls: 'hp2' }
      ]
    : [
        { k: '元素', v: elTags(element), cls: 'el' },
        { k: '生命值', v: hpText(stats['生命值']) || '—', cls: 'hp' },
        { k: '相对生命值', v: stats['相对生命值'] || '—', cls: 'hp2' }
      ]
  // 回退路径下，多形态 Boss 把其余表也带上（表名当小标题），不然只有第一形态有数据
  const extraTables = nx ? [] : statTables.slice(1).map(t => ({
    name: t.name,
    // 这里是纯文本行，直接把所有标签剥掉（原值带 <p>）
    hp: hpText(t.kv['生命值']),
    // 原始值可能带 <p>，这里只要纯文本
    rel: strip(t.kv['相对生命值'] || '')
  }))
  return {
    kind: '原魔',
    name: entry.title,
    stars: 0,
    // 背景故事挪到左栏图下（模板 wide 用 left，tall 也接在属性面板后面），
    // 顶部不再堆一大段摘要 —— 右栏 3 行 clamp 本来就截得七零八落
    summary: '',
    // 图片优先级：nanoka 官方图标（纯色底头部特写，静态图里最清楚）→ 米游社立绘（实机 GIF 首帧，偏灰）
    art: { mode: 'frame', images: [nx?.icon || base.list?.[0]?.image || content.icon].filter(Boolean) },
    // 元素在属性格里已有一份，顶部 chips 不再重复
    chips: [chip('类型', tag(entry, '类型')), chip('所在区域', attr['所在区域'])],
    statCells,
    // 有精确抗性就用八项数值，没有就退回观测枢的文字描述
    resist: stats['抗性信息'] || '',
    resistRows: nx?.resist?.length ? nx.resist : [],
    extraTables,
    // 有第三方精确数值时在页脚标出来源，避免读者以为是观测枢自己的数据
    nanoNote: nx ? '数值来自 nanoka' : '',
    where,
    attackList,
    drops,
    note: storyKv['备注'] || '',
    isMonster: true,
    // 立绘放左栏，故事进右栏标题区，属性面板在右栏，掉落通栏在最下
    artSide: true,
    // 面板走 left，竖版拼接和分页都能自动带上
    dropCols,
    // 纯文本 + 行数截断：原文里的折叠列表（「异质的树髓一/二/三」）是页面交互组件，
    // 直接塞进富文本会把左栏撑到 500px 高，右栏下面空一大片
    left: story.rich_text ? textBlock('背景故事', esc(storyText(story.rich_text)), 'grow') : '',
    right: monsterPanel({ stats: statCells, resist: stats['抗性信息'] || '', resistRows: nx?.resist || [], attackList, where, extraTables }),
    bottom: monsterDrops(drops, dropCols)
  }
}

function monster (entry, content, opts = {}) {
  const fresh = newMonster(entry, content, opts)
  if (fresh) return fresh
  const matIcon = opts.matIcon || (() => '')
  const parts = parseParts(content).filter(p => p.tmplKey === 'monster')
  const main = parts.find(p => p.partKey === 'main')?.data
  if (!main) return null
  const bg = parts.find(p => p.partKey === 'background')?.data || {}
  const raid = parts.find(p => p.partKey === 'raid')?.data || {}
  const fields = Object.fromEntries((main.fields || []).map(x => [strip(x.name), clean(x.value)]))
  const drops = (main.material || []).map(m => { const name = strip(m.name); return { name, img: matIcon(name) || m.icon, num: strip(m.num) } })
  return {
    kind: '原魔',
    name: strip(main.name) || entry.title,
    stars: 0,
    summary: strip(bg.backgroundStory),
    art: { mode: 'frame', images: [main.preview?.[0]?.image || content.icon] },
    chips: [chip('类型', tag(entry, '类型')), chip('元素', fields['元素'] || tag(entry, '元素')), chip('所在区域', fields['所在区域'])],
    left: textBlock('攻略方法', clean(raid.content), 'grow'),
    right: iconsBlock('掉落物品', drops) + rowsBlock('', [{ k: '攻击方式', html: fields['攻击方式'] }, { k: '备注', html: clean(bg.remark) }], 'grow')
  }
}

/** 新版秘境：role_base_info（名称 / 消耗 / 场景图）+ 简述 / 秘境位置 / 秘境详情（每个难度一张表：信息、奖励、敌人） */
function newDomain (entry, content, { matIcon = () => '' } = {}) {
  const base = widget(content, w => w.id === 'role_base_info')?.data
  const levels = widget(content, w => w.id === 'multi_table' && w.module.includes('详情'))?.data?.tables || []
  if (!base && !levels.length) return null
  const attr = kv(base?.attr)
  const intro = widget(content, w => w.id === 'multi_table' && w.module.includes('简述'))?.data?.tables?.[0]?.row?.[0]?.[0]
  const maps = (Array.isArray(content.widgets) ? content.widgets : []).filter(w => w.id === 'map_desc').flatMap(w => (w.data?.list || []).map(x => x.image))
  const top = levels[levels.length - 1] || {}
  const [infoHtml = '', rewardHtml = '', enemyHtml = ''] = (top.row || []).map(r => String([].concat(r)[0] ?? ''))
  const info = {}
  for (const m of infoHtml.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)) {
    const t = strip(m[1])
    const i = t.search(/[：:]/)
    if (i > 0) info[t.slice(0, i).trim()] = t.slice(i + 1).trim()
  }
  const lv = strip(top.tab_name).match(/lv\s*\d+/i)?.[0]
  const pos = rewardHtml.indexOf('概率掉落')
  const drops = entryCards(pos >= 0 ? rewardHtml.slice(pos) : rewardHtml).map(d => ({ ...d, img: matIcon(d.name) || d.img, num: '' }))
  const enemies = entryCards(enemyHtml).map(e => ({ name: `${e.name}${e.num ? ` ×${e.num}` : ''}`, img: e.img }))
  return {
    kind: '',
    name: `${strip(base?.name) || entry.title}${lv ? `·${lv}` : ''}`,
    stars: 0,
    summary: strip(intro),
    art: { mode: 'frame', images: [base?.avatar_pc, ...maps].filter(isUrl).slice(0, 2) },
    chips: [chip('推荐元素', info['推荐元素'] || tag(entry, '推荐元素')), chip('冒险等级', info['冒险等级要求']), chip('秘境消耗', attr['消耗'] || tag(entry, '秘境消耗'))],
    left: iconsBlock('', enemies, 'round'),
    right: rowsBlock('', [{ k: '地脉异常', html: esc(info['地脉异常'] || '') }, { k: '挑战特性', html: esc(info['挑战特性'] || '') }], 'grow') + iconsBlock('可能掉落', drops)
  }
}

function domain (entry, content, opts = {}) {
  const fresh = newDomain(entry, content, opts)
  if (fresh) return fresh
  const parts = parseParts(content)
  const mission = parts.find(p => p.tmplKey === 'mission' && p.partKey === 'main')?.data
  if (!mission) return null
  const attr = Object.fromEntries((mission.attr || []).map(a => [strip(a.name), strip(a.content)]))
  const maps = (parts.find(p => p.tmplKey === 'mission' && p.partKey === 'map')?.data?.content || []).map(x => x?.image).filter(isUrl).slice(0, 2)
  const levelsOf = key => parts.find(p => p.tmplKey === 'illustration' && strip(p.data?.title).includes(key))?.data?.data || []
  const extend = (row, labels, label) => {
    const i = (labels || []).indexOf(label)
    return i >= 0 ? strip(row?.[`extend_${i}_`]) : ''
  }

  const entrances = levelsOf('入口')
  const top = entrances[entrances.length - 1]
  const topRow = top?.data?.[0] || {}
  const labels = top?.['data.extend_']
  const lv = String(top?.name_ ?? '').match(/lv\s*\d+/i)?.[0]

  const waves = levelsOf('怪物')
  const wave = waves.find(w => w.name_ === top?.name_) || waves[waves.length - 1]
  const monsters = (wave?.data || []).map(m => {
    const num = extend(m, wave['data.extend_'], '数量')
    return { name: `${strip(m.name)}${num ? ` ×${num}` : ''}`, img: m.image }
  })

  const html = (content.contents || []).map(s => s.text || '').join('')
  const rewards = [...new Set([...html.slice(Math.max(0, html.indexOf('秘境奖励'))).matchAll(/<a\b[^>]*>([^<]+)<\/a>/g)].map(m => strip(m[1])))]

  return {
    kind: '',
    name: `${attr['秘境名称'] || entry.title}${lv ? `·${lv}` : ''}`,
    stars: 0,
    summary: attr['秘境简述'],
    art: { mode: 'frame', images: maps.length ? maps : [content.icon] },
    chips: [
      chip('推荐元素', extend(topRow, labels, '推荐元素') || tag(entry, '推荐元素')),
      chip('冒险等级', extend(topRow, labels, '冒险等级要求')),
      chip('秘境消耗', attr['秘境消耗'] || tag(entry, '秘境消耗'))
    ],
    left: iconsBlock('', monsters, 'round'),
    right: textBlock('地脉异常', clean(topRow[`extend_${(labels || []).indexOf('地脉异常')}_`] || ''), 'grow') + tagsBlock('可能掉落', rewards)
  }
}

const SET_NAMES = { 1: '一件套', 2: '两件套', 4: '四件套' }

/**
 * 部位一览（图为主，放底部通栏）：五个部位横向并排，每格 = 方形图标 + 部位名 + 件名。
 *
 * 不再套圆盘 —— 观测枢的部件图自带品质底和星级，再垫个渐变量圆环有两层底、
 * 圆里还空一圈，看着笨重；方图直接铺满格子，跟升级材料的视觉语言一致。
 * 位置也从主区右侧换到底部通栏：套装效果（文字为主）升到主区占大版面，部位图压下来当配图。
 * @param {Array} pieces
 */
function artifactPieces (pieces) {
  if (!pieces.length) return ''
  const cells = pieces.map(p => `
      <div class="piece">
        <div class="piece-art">${p.img ? `<img src="${esc(p.img)}" alt="${esc(p.name)}" referrerpolicy="no-referrer">` : ''}</div>
        <span class="piece-slot">${esc(p.slot)}</span>
        <span class="piece-name">${esc(p.name)}</span>
      </div>`).join('')
  return `<div class="card block pieces-area"><h2>部位一览</h2><div class="pieces">${cells}</div></div>`
}

function artifact (entry, content, { pieceArt, matIcon } = {}) {
  const ws = Array.isArray(content?.widgets) ? content.widgets : []
  const info = {}
  let pieces = []
  const base = ws.find(w => w.id === 'rich_base_info')
  if (base) {
    for (const x of base.data?.list || []) {
      const raw = [].concat(x.value ?? []).join('')
      info[strip(x.key)] = clean(raw)
    }
    // 部位名一般是模块名；个别套装（如烬城勇者绘卷）模块名是空的，部位写在 name.key 里（「生之花：」）
    pieces = ws.filter(w => w.id === 'artifact_list_v2').map(w => ({
      slot: strip(w.module) || strip(w.data?.name?.key).replace(/[：:]$/, ''),
      name: strip(flat(w.data?.name)),
      img: w.data?.icon_url,
      desc: strip(flat(w.data?.desc))
    }))
  } else {
    const parts = parseParts(content)
    for (const x of parts.find(p => p.tmplKey === 'common' && p.partKey === 'recommend')?.data?.list?.[0]?.recommend || []) info[strip(x.key)] = clean(x.introduction)
    pieces = parts.filter(p => p.tmplKey === 'relic').map(p => p.data || {}).map(d => ({ slot: strip(d.content?.[0]?.name), name: strip(d.title || d.content?.[0]?.value), img: d.image, desc: strip(d.desc) }))
  }
  // 部件立绘优先用喵喵插件的本地透明图，没有再用观测枢的图标兜底
  // 按部位名 → 部件名 → 顺序依次匹配；顺序只在正好 5 件（花羽沙杯冠齐全）时才可信
  if (pieceArt) pieces = pieces.map((p, i, all) => ({ ...p, img: pieceArt(entry.title, p.slot, p.name, all.length === 5 ? i : -1) || p.img }))
  if (!pieces.length && !Object.keys(info).length) return null

  const rarity = strip(info['稀有度'])
  const sets = Object.entries(info)
    .filter(([k]) => k.includes('件套'))
    .map(([k, html]) => ({ k: SET_NAMES[k.match(/\d/)?.[0]] || k.replace(/效果$/, ''), html }))
  return {
    kind: '圣遗物',
    name: entry.title,
    stars: Math.max(0, ...(rarity.match(/[1-5]/g) || []).map(Number)) || maxStarOf(entry, '星级'),
    summary: rarity ? `稀有度：${rarity}` : '',
    art: null,
    chips: [],
    left: '',
    // 套装效果升到主区（文字为主，看图鉴主要看它），右侧留给它独占整行
    right: rowsBlock('套装效果', sets, 'artifact-effects'),
    hasArtifactEffects: sets.length > 0,
    isArtifact: true,
    // 部位图退到下方通栏当配图：模板和竖版分页都按这一块整体排
    bottom: artifactPieces(pieces),
    pieces,
    // 主区高度跟着内容走（标题档案 + 套装效果）；之前写死 380 会让画布固定 960 高，
    // 套装效果短的时候部位一览上下各空一大条。0 = 交给 layoutCard 量高，够放就 auto
    mainHeight: 0
  }
}

const BUILDERS = { 食物: food, 背包: item, 敌人: monster, 秘境: domain, 圣遗物: artifact }

/** 按目录分类生成专属卡片数据；opts.dish 指定只看某一道料理；没有对应分类或解析失败返回 null，走通用模板 */
export function buildCard (entry, content, opts = {}) {
  // 观测枢根节点下直接挂条目时 path 可能是空数组，这里统一兜一下，
  // 免得模板/解析层任何一处 .includes 抛错把整条出图链路打断
  const path = Array.isArray(entry?.path) ? entry.path : []
  const key = Object.keys(BUILDERS).find(k => path.includes(k))
  if (!key) return null
  const view = BUILDERS[key](entry, content, opts)
  if (!view) return null
  view.chips = view.chips.filter(Boolean)
  return view
}
