/**
 * 角色属性：全部取自喵喵 data.json 的 **90 级基础**数据（不含武器加成）。
 *
 * 喵喵给了三块：
 *   attr.details['90'] —— 90 级**基础**属性（不含武器），[hpBase, atkBase, defBase, cpct...]
 *   baseAttr          —— 满级**含武器**属性（不用，用户要求不含武器）
 *   growAttr          —— 突破加成 { key:'cpct', value:19.2 }
 *
 * 只要三项基础值 + 一项突破加成，暴击伤害/元素充能这类不展示。
 */

const GROW_NAME = {
  cpct: '暴击率',
  cdmg: '暴击伤害',
  hp: '生命值',
  atk: '攻击力',
  def: '防御力',
  em: '元素精通',
  er: '元素充能效率'
}

const fmt = n => {
  const v = Number(n)
  if (!Number.isFinite(v)) return '—'
  return v >= 1000 ? Math.round(v).toLocaleString('en-US') : (Math.round(v * 10) / 10).toString()
}

/**
 * @returns {{rows:{k:string,v:string}[], lv:string}}
 */
export function charAttrs (miao) {
  if (!miao?.attr?.details) return { rows: [], lv: '90' }
  const lvl = miao.attr.details['90'] || miao.attr.details[90]
  if (!Array.isArray(lvl)) return { rows: [], lv: '90' }

  const keys = miao.attr.keys || []
  const pick = k => lvl[keys.indexOf(k)]

  const rows = [
    { k: '生命值', v: fmt(pick('hpBase')) },
    { k: '攻击力', v: fmt(pick('atkBase')) },
    { k: '防御力', v: fmt(pick('defBase')) }
  ].filter(r => r.v !== '—')

  // 突破加成：data.json 的 growAttr（暴击率 +19.2% / 暴击伤害 +38.4% 等）
  const g = miao.growAttr
  if (g?.key) {
    const pct = ['cpct', 'cdmg', 'er'].includes(g.key)
    rows.push({ k: GROW_NAME[g.key] || g.key, v: `+${g.value}${pct ? '%' : ''}`, grow: true })
  }

  return { rows, lv: '90' }
}
