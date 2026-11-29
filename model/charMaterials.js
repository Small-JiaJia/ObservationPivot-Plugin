/**
 * 角色「关联素材」归并成 5 类（和常见角色卡一致）。
 *
 * 观测枢给两份列表，分工很清楚：
 *   materials（突破材料）：4 个品阶的宝石 + 幻人材料 + 地区特产 + 怪物掉落系列 + 摩拉
 *   talentMaterials（天赋材料）：3 阶天赋书 + 怪物掉落系列 + **周本材料**（无光质块）+ **智识之冕**
 *
 * 所以「周本材料」只在天赋那份里出现，不能从突破材料里猜 —— 突破那份数量最少的永远是宝石碎屑。
 * 分类根据突破清单顺序、两份清单交集、稀有度和书名判断，避免推断物品名称的共同后缀：
 *   - 突破清单按宝石、首领材料、地区特产、普通怪物掉落、摩拉排列
 *   - 怪物材料同时用于突破和天赋升级，取品阶最高的共有材料
 *   - 周本材料只在天赋清单里，排除书籍和智识之冕
 *   - 幻人材料按清单位置识别，不能单靠稀有度区分首领与普通怪物材料
 *   - 天赋书从带书名号的天赋材料中取数量最多的一阶
 */

const CROWN = /智识之冕|皇冠/
const BOOK = /[「『]/
const ELEMENT_GEM_COUNT = 4
const NORMAL_DROP_COUNT = 3

function num (v) {
  const s = String(v || '').replace(/[,，]/g, '')
  const n = parseFloat(s)
  if (!Number.isFinite(n)) return 0
  return /万/.test(s) ? n * 10000 : n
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
 * 观测枢的新旧角色接口都按固定顺序给出突破材料：宝石、可选的首领素材、特产、三阶普通掉落、摩拉。
 * 有些角色（如旅行者）没有单独的首领素材，所以从末尾的三阶掉落反推前面的特产和首领素材。
 */
function withAscensionTypes (materials = []) {
  const ascension = materials.filter(m => m?.name && m.name !== '摩拉')
  const gemCount = Math.min(ELEMENT_GEM_COUNT, ascension.length)
  const dropsStart = Math.max(gemCount, ascension.length - NORMAL_DROP_COUNT)
  const specialtyIndex = dropsStart - 1
  const positions = new Map(ascension.map((m, i) => [m.name, i]))

  return materials.map(m => {
    const index = positions.get(m?.name)
    if (index === undefined) return m
    let type = ''
    if (index < gemCount) type = 'gem'
    else if (index >= dropsStart) type = 'enemy'
    else if (index === specialtyIndex) type = 'specialty'
    else if (index < specialtyIndex) type = 'boss'
    return type ? { ...m, keyMaterialType: type } : m
  })
}

/**
 * @returns {{label:string, name:string, img:string, num:string, local:boolean}[]}
 */
export function keyMaterials (materials = [], talentMats = []) {
  const typedMaterials = withAscensionTypes(materials)
  const pool = mergePool(typedMaterials, talentMats)
  const used = new Set()
  const out = []
  const take = (label, m) => {
    if (!m || used.has(m.name)) return
    used.add(m.name)
    out.push({ label, name: m.name, img: m.img, num: m.num || '', local: !!m.local })
  }
  const talentNames = new Set((talentMats || []).map(m => String(m.name || '').trim()))
  const ascensionNames = new Set(typedMaterials.map(m => String(m.name || '').trim()))
  const fromTalent = pool.filter(m => talentNames.has(m.name))
  const ascensionMats = pool.filter(m => ascensionNames.has(m.name))
  const restAscension = () => ascensionMats.filter(m => !used.has(m.name))

  // 1. 天赋书：带书名号，品阶最高（哲学 ×38 比 教导 ×3 更该展示）
  const books = pool.filter(m => BOOK.test(m.name))
  take('天赋书', books.sort((a, b) => num(b.num) - num(a.num))[0])

  // 2. 周本材料：只在天赋材料里出现的非书、非皇冠材料。
  take('周本材料', fromTalent
    .filter(m => !ascensionNames.has(m.name) && !BOOK.test(m.name) && !CROWN.test(m.name))
    .sort((a, b) => num(a.num) - num(b.num))[0])

  // 3. 地区特产：在三阶普通掉落之前的最后一项。
  take('地区特产', restAscension().find(m => m.keyMaterialType === 'specialty'))

  // 4. 怪物材料：普通敌人掉落同时用于角色突破和天赋升级，取品阶最高的一项。
  // 这比按名称后缀拼系列可靠，面具、刀镡、箭簇等系列的品阶名称并不共享相同后缀。
  const sharedDrops = restAscension()
    .filter(m => m.keyMaterialType === 'enemy' && talentNames.has(m.name))
    .sort((a, b) => b.rarity - a.rarity || num(b.num) - num(a.num))
  // 旧接口没有单独提供天赋材料清单，稀有度 3 是普通敌人材料的最高品阶。
  const legacyDrop = restAscension()
    .filter(m => !talentNames.size && m.keyMaterialType === 'enemy' && m.rarity === 3)
    .sort((a, b) => num(b.num) - num(a.num))[0]
  take('怪物材料', sharedDrops[0] || legacyDrop)

  // 5. 幻人材料：清单中普通掉落和特产之前的首领素材。
  take('幻人材料', restAscension().find(m => m.keyMaterialType === 'boss'))

  return out.filter(x => x.img || x.name)
}
