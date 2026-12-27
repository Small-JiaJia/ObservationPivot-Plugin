/**
 * 材料系列与秘境开放日：
 * 武器突破材料名（如「远海夷地的瑚枝 / 玉枝 / 琼枝」）本身就带有系列名，
 * 这里从材料名自动推导「远海夷地系列」，再查内置的秘境日历表得到开放日。
 * config 里的 weapon.domainDays 仍可作为覆盖（自定义或新增系列改配置即可）。
 */

const BUILTIN_DAYS = {
  高塔孤王: '周一/四/日',
  孤云寒林: '周一/四/日',
  远海夷地: '周一/四/日',
  谧林涓露: '周一/四/日',
  悠古弦音: '周一/四/日',
  贡祭炽心: '周一/四/日',
  凛风奔狼: '周二/五/日',
  雾海云间: '周二/五/日',
  鸣神御灵: '周二/五/日',
  绿洲花园: '周二/五/日',
  纯圣露滴: '周二/五/日',
  谵妄圣主: '周二/五/日',
  狮牙斗士: '周三/六/日',
  漆黑陨铁: '周三/六/日',
  今昔剧画: '周三/六/日',
  烈日威权: '周三/六/日',
  无垢之海: '周三/六/日',
  神合秘烟: '周三/六/日'
}

const MUNDANE = /^(摩拉|精锻用|大英雄的经验|流浪者的经验|冒险家的经验|祝圣油膏|祝圣精华)/

/** 从材料名推导系列名：优先「的」字前的公共前缀，其次最长公共前缀 */
export function inferSeries (mats = []) {
  const names = mats.map(m => String(m?.name ?? '').trim()).filter(n => n && !MUNDANE.test(n))
  if (!names.length) return ''
  const heads = names.map(n => n.replace(/的.*$/, '')).filter(h => h.length >= 2)
  const count = new Map()
  for (const h of heads) count.set(h, (count.get(h) || 0) + 1)
  let best = ''
  let bestN = 0
  for (const [h, n] of count) {
    if (n > bestN || (n === bestN && h.length > best.length)) {
      best = h
      bestN = n
    }
  }
  if (bestN >= 2) return best
  if (best.length >= 2) return best

  let lcp = names[0]
  for (const n of names.slice(1)) {
    let i = 0
    while (i < lcp.length && i < n.length && lcp[i] === n[i]) i++
    lcp = lcp.slice(0, i)
  }
  lcp = lcp.replace(/的.*$/, '').replace(/[·・\-_之]+$/, '').trim()
  return lcp.length >= 2 ? lcp : ''
}

function configured (mats, table) {
  let hit = null
  for (const [days, list] of Object.entries(table || {})) {
    for (const k of list || []) {
      if (!k) continue
      if (mats.some(m => String(m?.name ?? '').includes(k)) && (!hit || String(k).length > hit.series.length)) {
        hit = { days: String(days), series: String(k) }
      }
    }
  }
  return hit
}

function builtinDays (series) {
  if (!series) return ''
  if (BUILTIN_DAYS[series]) return BUILTIN_DAYS[series]
  for (const [k, days] of Object.entries(BUILTIN_DAYS)) {
    if (series.includes(k) || k.includes(series)) return days
  }
  return ''
}

/**
 * @returns {{ series: string, title: string, days: string }}
 */
export function materialSeries (mats = [], table = {}) {
  const inferred = inferSeries(mats)
  const conf = configured(mats, table)
  const series = inferred || conf?.series || ''
  const days = conf?.days || builtinDays(series || conf?.series || '')
  const title = !series ? '' : (/系列$/.test(series) ? series : `${series}系列`)
  return { series, title, days }
}
