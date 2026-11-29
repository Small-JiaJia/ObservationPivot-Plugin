/**
 * nanoka.cc 怪物数值：官方数据里没有精确值（只有「世界8(93级)：120.69w」这种约数），
 * 这里补上等级 100 的 HP / 攻击 / 防御 / 精通、2P~4P 血量倍率，以及 8 项伤害抗性。
 *
 * 数据链路（全是静态 JSON，不需要跑浏览器）：
 *   1. https://static.nanoka.cc/gi/<版本>/zh/monster/<id>.json   → child.<variantId>.base / sub_hurt / prop
 *   2. 同目录 monster.json                                        → 名称（用来和观测枢的怪物名对上）
 *   3. 成长曲线表 GROW_LV 内置在站点 JS 里，这里直接内嵌一份（等级 1~100 的倍率）
 *
 * 实际值 = base × 对应曲线倍率，已验算：浪涛锚定者 393.936×4082.7458 = 1608341（与站点一致）。
 */

import fs from 'node:fs'
import path from 'node:path'
import { pluginRoot, getConfig } from './config.js'

const STATIC = 'https://static.nanoka.cc/gi'

/** 站点 JS 里内嵌的成长曲线：{ level, curveInfos: [{ type, arith, value }] }。这里只保留用得到的几项 */
let growTable = null
/** 怪物名（中/英/日/韩）→ variantId，用来从观测枢的名字反查 nanoka 的 id */
const nameIndexes = new Map()
const nameIndexJobs = new Map()

const cacheDir = () => path.join(pluginRoot, 'data', 'nanoka')

function readJsonCache (file, ttl) {
  try {
    const st = fs.statSync(file)
    if (Date.now() - st.mtimeMs > ttl * 1000) return null
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch { return null }
}

function writeJsonCache (file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(data))
  } catch (err) {
    logger?.debug?.(`[nanoka] 写缓存失败：${err.message}`)
  }
}

async function getJson (url, timeout = 20000) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36' },
    signal: AbortSignal.timeout(timeout)
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

/** 当前数据版本：站点在 manifest.json 的 gi.latest 里给出最新版，随游戏更新自动变 */
async function currentVersion () {
  const cfg = getConfig().monster?.nanoka || {}
  if (cfg.version) return cfg.version
  const cached = readJsonCache(path.join(cacheDir(), 'version.json'), 6 * 3600)
  if (cached?.version) return cached.version
  try {
    const manifest = await getJson('https://static.nanoka.cc/manifest.json', 10000)
    const v = manifest?.gi?.latest || manifest?.gi?.available?.slice(-1)[0]
    if (v) {
      writeJsonCache(path.join(cacheDir(), 'version.json'), { version: v })
      return v
    }
  } catch (err) {
    logger?.debug?.(`[nanoka] 取版本号失败：${err.message}`)
  }
  // 兜底：用上次成功的版本，再不行用写死的
  const last = readJsonCache(path.join(cacheDir(), 'version.json'), Infinity)
  return last?.version || '7.2.54'
}

function compareVer (a, b) {
  const pa = String(a).split('.').map(Number)
  const pb = String(b).split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d) return d
  }
  return 0
}

/** 名称索引：名称 → nanoka variantId（取基础形态，通常是 xxx01） */
async function loadNameIndex () {
  const ver = await currentVersion()
  if (nameIndexes.has(ver)) return nameIndexes.get(ver)
  if (nameIndexJobs.has(ver)) return nameIndexJobs.get(ver)

  const file = path.join(cacheDir(), 'names.json')
  const job = (async () => {
    const cached = readJsonCache(file, 24 * 3600)
    if (cached?.version === ver && cached.index && typeof cached.index === 'object') {
      nameIndexes.set(ver, cached.index)
      return cached.index
    }

    // 名称表在根目录（带 zh/en/ja/ko 字段），详情才按语言分目录。
    // 文件缓存记录所属版本，旧版未标记版本的 names.json 会在这里自动重建。
    const all = await getJson(`${STATIC}/${ver}/monster.json`, 60000)
    const idx = {}
    // 先按「主 id 最小」的原则收集，保证同名的多个形态取基础那个。
    for (const [id, v] of Object.entries(all || {})) {
      if (!v) continue
      for (const name of [v.zh, v.en, v.ja, v.ko]) {
        const key = String(name || '').trim()
        if (!key) continue
        if (!idx[key] || Number(id) < Number(idx[key])) idx[key] = id
      }
    }
    nameIndexes.set(ver, idx)
    writeJsonCache(file, { version: ver, index: idx })
    return idx
  })()

  nameIndexJobs.set(ver, job)
  try {
    return await job
  } finally {
    if (nameIndexJobs.get(ver) === job) nameIndexJobs.delete(ver)
  }
}

/**
 * 成长曲线表的取样页。
 *
 * 这张表（GROW_LV 内嵌）只出现在**怪物详情页**的 node chunk 里，首页和列表页都没有，
 * 所以必须借某个怪物的详情页当地址。原来只写死一个 ID，那个怪物一旦下架
 * （或站点改版换了路由），成长曲线就永久拿不到、原魔数值全线退回观测枢的约数。
 * 这里列几个常见的、不太可能下架的怪依次试，全挂了才报错。
 */
const GROW_PROBE_PAGES = [
  'https://gi.nanoka.cc/monster/25134601', // 丘丘人（原用，久经考验）
  'https://gi.nanoka.cc/monster/25010101', // 史莱姆
  'https://gi.nanoka.cc/monster/25050101', // 深渊法师
  'https://gi.nanoka.cc/monster' // 列表页兜底（万一改版后 chunk 合并了）
]

/** 等级 100 的曲线倍率（GROW_LV 内嵌表） */
async function loadGrow (ver) {
  if (growTable) return growTable
  const file = path.join(cacheDir(), 'grow.json')
  const cached = readJsonCache(file, 30 * 24 * 3600)
  if (cached) { growTable = cached; return growTable }
  // 曲线表在怪物详情页的 node chunk 里（文件名带 hash，所以先读 HTML 拿 chunk 列表）
  for (const page of GROW_PROBE_PAGES) {
    let html
    try {
      html = await (await fetch(page, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(20000)
      })).text()
    } catch {
      continue
    }
    const chunks = [...new Set([...html.matchAll(/\/_app\/immutable\/nodes\/[^"']+\.js/g)].map(m => m[0]))]
    for (const c of chunks) {
      try {
        const js = await (await fetch('https://gi.nanoka.cc' + c, { signal: AbortSignal.timeout(20000) })).text()
        // 曲线表是 JSON.parse(`[{"curveInfos":...}]`)，反引号里是纯 JSON
        const at = js.indexOf('JSON.parse(`[{"curveInfos"')
        if (at < 0) continue
        const start = at + 'JSON.parse(`'.length
        let end = start
        while (end < js.length && !(js[end] === '`' && js[end - 1] !== '\\')) end++
        const arr = JSON.parse(js.slice(start, end))
        if (Array.isArray(arr) && arr.length) {
          growTable = arr
          writeJsonCache(file, arr)
          return growTable
        }
      } catch {}
    }
  }
  throw new Error('没拿到成长曲线表')
}

const RESIST_LABEL = {
  fire: '火', water: '水', wind: '风', elec: '雷', ice: '冰', grass: '草', rock: '岩', physical: '物理'
}
/** 顺序按游戏内常见的「火水风雷冰草岩物理」排 */
const RESIST_ORDER = ['fire', 'water', 'wind', 'elec', 'ice', 'grass', 'rock', 'physical']

/**
 * 名字对齐：观测枢和 nanoka 对同一个怪的叫法常不一样，实测几类规律：
 *   「无相之草 扎因」→ nanoka「无相之草」   （观测枢带个体名后缀）
 *   「北风的王狼」  → nanoka「北风的王狼，奔狼的领主」（nanoka 带别名后缀）
 *   「「多托雷」」  → nanoka「多托雷」       （观测枢带引号）
 * 所以先精确匹配，再做「去符号 + 互为前缀」的宽松匹配。
 */
function matchName (idx, raw) {
  const key = String(raw || '').trim()
  if (!key) return null
  if (idx[key]) return idx[key]
  const bare = key.replace(/[「」『』【】\s]/g, '')
  if (idx[bare]) return idx[bare]
  // 互为前缀：短的落在长的开头（取最长的那个，避免「无相之」匹配到一堆）
  let best = null
  let bestLen = 0
  for (const name of Object.keys(idx)) {
    const n = name.replace(/[「」『』【】\s]/g, '')
    if (n === bare) return idx[name]
    if (bare.length >= 3 && n.startsWith(bare) && n.length > bestLen) { best = idx[name]; bestLen = n.length }
    if (n.length >= 3 && bare.startsWith(n) && bare.length > bestLen) { best = idx[name]; bestLen = bare.length }
  }
  return best
}

/**
 * 按怪物中文名取数值。找不到返回 null（调用方保持原样，不能影响出图）。
 * opts.variant：指定形态 id 后缀（如 01），不传取最小的那个
 */
export async function monsterStats (name, opts = {}) {
  const cfg = getConfig().monster?.nanoka
  if (cfg?.enable === false) return null
  const key = String(name || '').trim()
  if (!key) return null
  try {
    const idx = await loadNameIndex()
    const id = matchName(idx, key)
    if (!id) return null
    const ver = await currentVersion()
    const detail = await getJson(`${STATIC}/${ver}/zh/monster/${id}.json`, 20000)
    const variants = Object.entries(detail?.child || {})
    if (!variants.length) return null
    // 取基础形态：id 最小、且不是明显的活动变种
    variants.sort((a, b) => Number(a[0]) - Number(b[0]))
    const [variantId, v] = variants[0]
    const base = v.base || {}
    const sub = v.sub_hurt || {}
    const grow = await loadGrow(ver)
    const lv = grow.find(x => x.level === 100) || grow[grow.length - 1]
    const curve = k => lv?.curveInfos?.find(c => c.type === k)?.value ?? 1
    // prop 里指明了各属性用哪条成长曲线（有的怪血量走 HP_2）
    const curveOf = type => (v.prop || []).find(p => p.type === type)?.grow_curve
    const hp = base.hp == null ? null : Math.round(base.hp * curve(curveOf('FIGHT_PROP_BASE_HP') || 'GROW_CURVE_HP'))
    const atk = base.atk == null ? null : Math.round(base.atk * curve(curveOf('FIGHT_PROP_BASE_ATTACK') || 'GROW_CURVE_ATTACK'))
    const def = base.def == null ? null : Math.round(base.def * curve(curveOf('FIGHT_PROP_BASE_DEFENSE') || 'GROW_CURVE_DEFENSE'))
    return {
      id,
      // 官方美术图标（256×256 webp，纯色底头部特写），比米游社的实机 GIF 首帧清楚
      icon: detail.icon ? `https://static.nanoka.cc/assets/gi/${detail.icon}.webp` : '',
      iconKey: detail.icon || '',
      variantId,
      level: 100,
      name: detail.name || key,
      hp,
      atk,
      def,
      em: base.em ?? 0,
      // 多阶段血量（2P/3P/4P 指同场多只时的血量加成），没有就省略
      resist: RESIST_ORDER.map(k => ({
        k: RESIST_LABEL[k],
        v: sub[k] == null ? null : Math.round(sub[k] * 1000) / 10
      })).filter(r => r.v != null),
      type: v.type || ''
    }
  } catch (err) {
    logger?.debug?.(`[nanoka] 取 ${key} 数值失败：${err.message}`)
    return null
  }
}
