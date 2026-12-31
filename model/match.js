import fs from 'node:fs'
import path from 'node:path'
import { pluginRoot, mtime, readYaml } from './config.js'
import { versionsFile } from './versionSync.js'

export const norm = s => String(s ?? '')
  .normalize('NFKC')
  // 六种间隔号（·・•‧⋅∙）一并去掉：同一名字在不同来源里会混用这几种写法
  // （miao 的 丹恒•饮月 与标准名 丹恒·饮月、罪恶 ‧ 非必要处理型 等），不归一就互相搜不到
  .replace(/[\s#·・•‧⋅∙「」『』《》\u201c\u201d\u2018\u2019\-—_]/g, '')
  .toLowerCase()

const aliasCache = new Map()

/** 别名表：resources/alias/<game>.yaml（自带）+ config/alias/<game>.yaml（你自己加的）；以 # 开头的是弱别名 */
export function getAliases (game, { snapshot = false } = {}) {
  if (snapshot && aliasCache.has(game)) return aliasCache.get(game).map
  return loadAliases(game).map
}

/** 弱别名的规范化键：只在消息带 # 或「图鉴」时生效 */
export function getWeakAliases (game) {
  return loadAliases(game).weak
}

function loadAliases (game) {
  const files = [
    path.join(pluginRoot, 'resources', 'alias', `${game}.yaml`),
    path.join(pluginRoot, 'config', 'alias', `${game}.yaml`)
  ]
  const sig = files.map(mtime).join('|')
  const hit = aliasCache.get(game)
  if (hit?.sig === sig) return hit

  const map = new Map()
  const weak = new Set()
  for (const file of files) {
    if (!fs.existsSync(file)) continue
    for (const [title, list] of Object.entries(readYaml(file))) {
      for (const alias of [].concat(list ?? [])) {
        if (alias === null || alias === '') continue
        const k = norm(alias)
        map.set(k, String(title))
        if (String(alias).startsWith('#')) weak.add(k)
        else weak.delete(k)
      }
    }
  }
  const res = { sig, map, weak }
  aliasCache.set(game, res)
  return res
}

const versionCache = new Map()

/**
 * 版本表，返回 { 分类: Map(规范化名称 → 版本号) }，按优先级从低到高：
 * data/<插件名>/<game>/versions.json（后台自动从 genshin-db 同步的） → config/version/<game>.yaml（你自己加的）
 * 不再带一份插件自带的底表：那份文件要跟插件代码一起进 git，运行时同步的数据没法写回去，还得单独维护，
 * 不如干脆不带，装好后台自动同步（启动后 1 分钟内，或发 #图鉴更新）一次就有数据了。
 */
export function getVersions (game) {
  const files = [
    versionsFile(game),
    path.join(pluginRoot, 'config', 'version', `${game}.yaml`)
  ]
  const sig = files.map(mtime).join('|')
  const hit = versionCache.get(game)
  if (hit?.sig === sig) return hit.data

  const data = {}
  for (const file of files) {
    if (!fs.existsSync(file)) continue
    for (const [cat, list] of Object.entries(readYaml(file))) {
      const map = data[cat] || (data[cat] = new Map())
      for (const [name, ver] of Object.entries(list || {})) if (ver != null && ver !== '') map.set(norm(name), String(ver))
    }
  }
  versionCache.set(game, { sig, data })
  return data
}

/** 条目上线版本：按条目所属分类查版本表，查不到返回空字符串 */
function versionOf (entry, versions, t = normTitle(entry)) {
  for (const [cat, map] of Object.entries(versions || {})) {
    if (entry.path.includes(cat) && map.has(t)) return map.get(t)
  }
  return ''
}

/** 版本号比较：新版本在前，没有版本的排最前（多半是版本表还没收录的新条目） */
function compareVersion (a, b) {
  if (!a || !b) return (a ? 1 : 0) - (b ? 1 : 0)
  const [x1, y1] = a.split('.').map(Number)
  const [x2, y2] = b.split('.').map(Number)
  return x2 - x1 || (y2 || 0) - (y1 || 0)
}

function similarity (a, b) {
  if (!a || !b) return 0
  const pool = [...b]
  let hit = 0
  for (const ch of a) {
    const i = pool.indexOf(ch)
    if (i >= 0) {
      hit++
      pool.splice(i, 1)
    }
  }
  return hit / Math.max(a.length, b.length)
}

function uniqueByTitle (list) {
  const seen = new Set()
  return list.filter(e => !seen.has(e.title) && seen.add(e.title))
}

/**
 * 目录的规范化索引：标题数组、标题反查表，按目录对象缓存。
 * matchEntry 一次查询要把 4600 个标题 norm 三遍（NFKC + 一堆正则），实测 8ms；
 * 预计算后同样的查询 1ms 出头。目录刷新会换新数组对象，缓存自动失效。
 */
const metaCache = new WeakMap()
/** 条目对象 → 规范化标题，建索引时顺手记，供 versionOf 复用 */
const normOf = new WeakMap()

function indexMeta (index) {
  let m = metaCache.get(index)
  if (m) return m
  const titles = new Array(index.length)
  const byTitle = new Map()
  for (let i = 0; i < index.length; i++) {
    const e = index[i]
    const t = norm(e.title)
    titles[i] = t
    normOf.set(e, t)
    const arr = byTitle.get(t)
    if (arr) arr.push(e)
    else byTitle.set(t, [e])
  }
  m = { titles, byTitle }
  metaCache.set(index, m)
  return m
}

/** 标题的规范化形式：目录建过索引就直接取，没有就现算（条目对象是同一个，过滤出来的子集也能命中） */
const normTitle = e => normOf.get(e) ?? norm(e.title)

/** 分类名就那么几十个，norm 结果缓存起来，免得 listCategory 对每个条目的每个路径层级都算一遍 */
const pathNormMemo = new Map()
const normPath = p => {
  let v = pathNormMemo.get(p)
  if (v === undefined) {
    v = norm(p)
    if (pathNormMemo.size < 200) pathNormMemo.set(p, v)
  }
  return v
}

/**
 * 返回：
 *   { type: 'hit', entry, via: 'alias' | 'exact' | 'partial' }
 *   { type: 'multi', list }
 *   { type: 'none', suggest }
 */
export function matchEntry (query, index, { aliases = new Map(), priority = [] } = {}) {
  const q = norm(query)
  if (!q) return { type: 'none', suggest: [] }

  const { titles, byTitle } = indexMeta(index)
  const rank = e => {
    const i = priority.findIndex(p => e.path.includes(p))
    return i < 0 ? priority.length : i
  }
  const byRank = (a, b) => rank(a) - rank(b) || a.title.length - b.title.length

  const target = aliases.get(q)
  if (target) {
    // byTitle 里的是缓存数组，排序前先复制一份，别把缓存顺序改掉
    const hits = byTitle.get(norm(target))
    if (hits?.length) return { type: 'hit', entry: [...hits].sort(byRank)[0], via: 'alias' }
    // 目录没有单独的「旅行者」角色，别名只展开元素形态，不混入同前缀的道具。
    if (target === '旅行者') {
      const forms = uniqueByTitle(index.filter(e => e.path.includes('角色') && /^旅行者[风岩雷草水火冰]$/.test(normTitle(e))))
      if (forms.length === 1) return { type: 'hit', entry: forms[0], via: 'alias' }
      if (forms.length) return { type: 'multi', list: forms }
    }
  }

  const exact = byTitle.get(q)
  if (exact?.length) return { type: 'hit', entry: [...exact].sort(byRank)[0], via: 'exact' }

  // 模糊匹配：命中多个时按分类优先级（角色>武器>圣遗物…）排，再按标题长度
  const partialAll = []
  for (let i = 0; i < titles.length; i++) if (titles[i].includes(q)) partialAll.push(index[i])
  const partial = uniqueByTitle(partialAll.sort(byRank))
  if (partial.length === 1) return { type: 'hit', entry: partial[0], via: 'partial' }
  if (partial.length > 1) return { type: 'multi', list: partial.slice(0, 12) }

  const suggest = []
  for (let i = 0; i < titles.length; i++) {
    const s = similarity(q, titles[i])
    if (s >= 0.5) suggest.push({ e: index[i], s })
  }
  return {
    type: 'none',
    suggest: uniqueByTitle(suggest.sort((a, b) => b.s - a.s || byRank(a.e, b.e)).map(x => x.e)).slice(0, 5)
  }
}

const STAR_WORDS = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5 }

/** 条目星级：取目录标签里最高的「X星」（圣遗物同时有四星、五星），没有返回 0 */
export function starOf (entry) {
  let star = 0
  for (const { v } of entry.tags || []) {
    const m = String(v).match(/^([一二三四五1-5])\s*星$/)
    if (m) star = Math.max(star, STAR_WORDS[m[1]] || Number(m[1]))
  }
  return star
}

/** 条目排序：星级从高到低，同星级按上线版本从新到旧；每项为 { entry, star, ver } */
function sortEntries (list, versions) {
  return uniqueByTitle(list)
    .map(entry => ({ entry, star: starOf(entry), ver: versionOf(entry, versions) }))
    .sort((a, b) => b.star - a.star || compareVersion(a.ver, b.ver))
}

/** 查询词正好是某个分类名（如“武器”）时，返回该分类下排好序的条目 */
export function listCategory (query, index, versions = {}) {
  const q = norm(query)
  const list = index.filter(e => (e.path || []).some(p => normPath(p) === q))
  return list.length ? sortEntries(list, versions) : null
}

/** 背包条目的道具类型（目录标签「道具类型/xx」），没有返回空字符串 */
const typeCache = new WeakMap()
function itemType (entry) {
  let v = typeCache.get(entry)
  if (v === undefined) {
    v = (entry.tags || []).find(t => t.k === '道具类型')?.v || ''
    typeCache.set(entry, v)
  }
  return v
}

/** 游戏背包页签 → 观测枢道具类型；“xx地区特产”都归材料，没列到的新类型单独成组 */
export const BAG_TABS = {
  养成道具: ['角色培养素材', '角色与武器培养素材', '角色天赋素材', '角色突破素材', '角色经验素材', '武器突破素材', '武器强化材料', '武器精炼材料', '圣遗物强化素材'],
  材料: ['素材', '食材', '鱼饵', '锻造用矿石', '武器制作素材', '炼金素材', '道具锻造素材', '家园摆设制作素材'],
  贵重道具: ['贵重道具', '消耗品'],
  任务: ['任务道具'],
  小道具: ['小道具']
}

/** 背包条目所属的游戏页签；没有道具类型返回空字符串。目录里条目对象是固定的，算一次就够 */
const tabCache = new WeakMap()
export function itemTab (entry) {
  let v = tabCache.get(entry)
  if (v !== undefined) return v
  const type = itemType(entry)
  if (!type) v = ''
  else {
    const tab = Object.keys(BAG_TABS).find(k => BAG_TABS[k].includes(type))
    v = tab || (type.endsWith('地区特产') ? '材料' : type)
  }
  tabCache.set(entry, v)
  return v
}

/** 查询词是背包页签（如“养成道具”“任务”）或观测枢道具类型（如“角色天赋素材”，可只写开头，需唯一）时，返回 { type, list }；否则 null */
export function listItemType (query, index, versions = {}) {
  const q = norm(query)
  if (!q) return null
  const pick = (names, of) => {
    const starts = names.filter(t => norm(t).startsWith(q))
    const name = names.find(t => norm(t) === q) || (starts.length === 1 ? starts[0] : '')
    return name ? { type: name, list: sortEntries(index.filter(e => of(e) === name), versions) } : null
  }
  return pick([...new Set(index.map(itemTab).filter(Boolean))], itemTab) ||
    pick([...new Set(index.map(itemType).filter(Boolean))], itemType)
}
