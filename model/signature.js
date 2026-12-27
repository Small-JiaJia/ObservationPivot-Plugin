/**
 * 「角色/角色别名 + 专武」解析：#火神专武 → 焚曜千阳、#冰神专武 → 银昼。
 *
 * 数据全部来自现有别名表，不另维护一份专武清单：
 *  - 武器别名里形如「XX专武」的条目（如 胡桃专武 → 护摩之杖）给出「角色称呼 → 专武」；
 *  - 角色别名里形如 火神 → 玛薇卡 的条目负责把称呼换成角色本名，再查本名的「本名专武」。
 * 所以以后补角色/武器别名时，专武查询会自动跟着生效。
 */

import { norm } from './match.js'

let cache = null

function build (index, aliases) {
  if (cache && cache.index === index && cache.aliases === aliases) return cache

  const chars = new Set()
  const weapons = new Map()
  for (const e of Array.isArray(index) ? index : []) {
    const p = Array.isArray(e?.path) ? e.path : []
    if (p.includes('角色')) chars.add(norm(e.title))
    else if (p.includes('武器')) weapons.set(norm(e.title), e.title)
  }

  // 角色别名 → 角色本名（规范化键）
  const charAlias = new Map()
  for (const [k, title] of aliases) {
    const t = norm(title)
    if (chars.has(t)) charAlias.set(k, t)
  }

  // 「XX专武」→ 武器标题（只收目标确实是目录里武器的，避免别名指到别的分类）
  const direct = new Map()
  for (const [k, title] of aliases) {
    if (!k.endsWith('专武') || k.length <= 2) continue
    const wt = norm(title)
    if (!weapons.has(wt)) continue
    const base = k.slice(0, -2)
    if (base && !direct.has(base)) direct.set(base, weapons.get(wt))
  }

  cache = { index, aliases, chars, charAlias, direct }
  return cache
}

/**
 * 解析专武查询，返回武器标题；不是专武查询或无法确定时返回空字符串。
 * @param {string} query 用户输入（可带 #）
 * @param {Array} index 观测枢目录
 * @param {Map<string,string>} aliases getAliases(game) 返回的别名表
 */
export function signatureWeapon (query, index, aliases) {
  const k = norm(query)
  if (!k.endsWith('专武') || k.length <= 2) return ''
  const base = k.slice(0, -2)
  const c = build(index, aliases)
  // 已经是别名表里的「XX专武」（如火神专武 若有人手写过），直接用
  if (c.direct.has(base)) return c.direct.get(base)
  // base 是角色本名，或能通过角色别名解析到本名
  const canon = c.chars.has(base) ? base : c.charAlias.get(base)
  if (!canon) return ''
  if (c.direct.has(canon)) return c.direct.get(canon)
  // 旅行者各元素形态：统一用「旅行者专武」
  if (canon.startsWith('旅行者') && c.direct.has('旅行者')) return c.direct.get('旅行者')
  return ''
}
