/**
 * 角色「关联素材」归并成 5 类（和常见角色卡一致）。
 *
 * 观测枢给两份列表，分工很清楚：
 *   materials（突破材料）：4 个品阶的宝石 + 幻人材料 + 地区特产 + 怪物掉落系列 + 摩拉
 *   talentMaterials（天赋材料）：3 阶天赋书 + 怪物掉落系列 + **周本材料**（无光质块）+ **智识之冕**
 *
 * 所以「周本材料」只在天赋那份里出现，不能从突破材料里猜 —— 突破那份数量最少的永远是宝石碎屑。
 * 五类归属固定，不靠启发式判断：
 *   1. 地区特产  materials 里 rarity=1 且数量最大的
 *   2. 幻人材料  materials 里 rarity=2、名字非宝石、数量最多的（未能达成超越之水）
 *   3. 周本材料  talentMaterials 里既不是书、也不是花蜜、也不是皇冠的那个（无光质块）
 *   4. 怪物材料  两份里成员最多的系列（花蜜），取品阶最高的
 *   5. 天赋书    talentMaterials 里带书名号的，取品阶最高的（哲学）
 */

const GEM = /(青金|冰玉|紫晶|碧玉|黄玉|晶石|燧玉|玉珂|原核|晶核)(碎屑|断片|块)?$/
const CROWN = /智识之冕|皇冠/
const BOOK = /[「『]/

function num (v) {
  const s = String(v || '').replace(/[,，]/g, '')
  const n = parseFloat(s)
  if (!Number.isFinite(n)) return 0
  return /万/.test(s) ? n * 10000 : n
}

/** 系列键：把同一系列的三个品阶归到一起 */
function seriesKey (name) {
  return String(name)
    .replace(/[「」『』]/g, '')
    .replace(/(的)?(教导|指引|哲学)$/g, '书')
    .replace(/(骗骗花蜜|微光花蜜|原素花蜜|花蜜)$/g, '花蜜')
    .replace(/(碎屑|断片|块|整)$/g, '')
    .trim()
}

/** 合并两份列表（保留有图和数量的信息） */
function mergePool (materials = [], talentMats = []) {
  const map = new Map()
  for (const m of [...materials, ...talentMats]) {
    const k = String(m.name || '').trim()
    if (!k || /^摩拉$/.test(k)) continue
    const prev = map.get(k) || {}
    map.set(k, {
      ...prev,
      ...m,
      img: prev.img || m.img,
      rarity: Number(m.rarity || prev.rarity || 0),
      num: prev.num || m.num || ''
    })
  }
  return [...map.values()]
}

/**
 * @returns {{label:string, name:string, img:string, num:string, local:boolean}[]}
 */
export function keyMaterials (materials = [], talentMats = []) {
  const pool = mergePool(materials, talentMats)
  const byName = new Map(pool.map(m => [m.name, m]))
  const used = new Set()
  const out = []
  const take = (label, m) => {
    if (!m || used.has(m.name)) return
    used.add(m.name)
    out.push({ label, name: m.name, img: m.img, num: m.num || '', local: !!m.local })
  }
  const talentNames = new Set((talentMats || []).map(m => String(m.name || '').trim()))
  const fromTalent = pool.filter(m => talentNames.has(m.name))
  const rest = () => pool.filter(m => !used.has(m.name))

  // 1. 天赋书：带书名号，品阶最高（哲学 ×38 比 教导 ×3 更该展示）
  const books = pool.filter(m => BOOK.test(m.name))
  take('天赋书', books.sort((a, b) => num(b.num) - num(a.num))[0])

  // 2. 周本材料：只在天赋那份里，排除书、花蜜、皇冠后剩下的就是它
  take('周本材料', fromTalent
    .filter(m => !BOOK.test(m.name) && !CROWN.test(m.name) && !/花蜜$/.test(m.name))
    .sort((a, b) => num(a.num) - num(b.num))[0])

  // 3. 地区特产：突破材料里 rarity=1、数量最大（湖光铃兰 ×168）
  take('地区特产', rest()
    .filter(m => m.rarity === 1 && !/花蜜$/.test(m.name))
    .sort((a, b) => num(b.num) - num(a.num))[0])

  // 4. 怪物材料：成员最多的系列（花蜜三兄弟），取品阶最高的（原素花蜜）
  const groups = []
  for (const m of rest()) {
    if (GEM.test(m.name) || BOOK.test(m.name)) continue
    const k = seriesKey(m.name)
    const g = groups.find(x => x.key === k)
    if (g) g.items.push(m); else groups.push({ key: k, items: [m] })
  }
  const big = groups.sort((a, b) => b.items.length - a.items.length)[0]
  take('怪物材料', big?.items.sort((a, b) => b.rarity - a.rarity)[0])

  // 5. 幻人材料：剩下的里数量最多的（未能达成超越之水 ×46），宝石系列跳过
  take('幻人材料', rest()
    .filter(m => !GEM.test(m.name))
    .sort((a, b) => num(b.num) - num(a.num))[0])

  return out.filter(x => x.img || x.name)
}
