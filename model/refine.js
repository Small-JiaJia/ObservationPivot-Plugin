/**
 * 武器精炼效果整理：
 *  1. 观测枢的合并写法「精炼(1/2/3/4/5)阶」在卡片上改成短标签，正文里去掉这行标记；
 *  2. 括号里被展开成「12%/15%/18%/21%/24%」的数值，统一清理空格，保持一句读顺；
 *  3. 如果拿到的是 5 段独立的「精炼1阶 / … / 精炼5阶」描述，按数字 token 对齐合并成 a/b/c/d/e 一句。
 */

const REFINE_MARK = /精炼\s*[（(]?\s*(?:1\s*[/~～\-、至]\s*2\s*[/~～\-、至]\s*3\s*[/~～\-、至]\s*4\s*[/~～\-、至]\s*5|1\s*[-~～至]\s*5)\s*[)）]?\s*阶/
const TIER_RE = /精炼\s*([1-5])\s*阶\s*[：:]?/g

export function hasRefinement (html) {
  return REFINE_MARK.test(String(html ?? ''))
}

/** 把 5 段独立的精炼描述按数字位置合并；结构对不齐时返回空字符串 */
export function mergeRefinementTiers (tiers) {
  if (!Array.isArray(tiers) || tiers.length !== 5) return ''
  const texts = tiers.map(t => String(t ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim())
  const split = texts.map(t => t.split(/(\d+(?:,\d{3})*(?:\.\d+)?%?)/).filter(x => x !== ''))
  const skeleton = parts => parts.filter((_, i) => i % 2 === 0).join('\u0001')
  const base = skeleton(split[0])
  if (!base || !split.every(p => skeleton(p) === base)) return ''
  const hasNum = split[0].some((_, i) => i % 2 === 1)
  if (!hasNum) return ''
  return split[0].map((x, i) => {
    if (i % 2 === 0) return x
    const vals = split.map(p => p[i] ?? '')
    // 五档都一样的数字（持续时间、冷却之类）不必重复成 5/5/5/5/5
    return vals.every(v => v === vals[0]) ? vals[0] : vals.join('/')
  }).join('')
}

/** 从原始 HTML 里抽出 5 个独立的精炼段落（旧数据 / 其他来源的写法），没有返回空数组 */
function separateTiers (html) {
  const s = String(html ?? '')
  const marks = []
  TIER_RE.lastIndex = 0
  let m
  while ((m = TIER_RE.exec(s))) marks.push({ level: Number(m[1]), start: m.index, end: TIER_RE.lastIndex })
  const levels = new Set(marks.map(x => x.level))
  if (marks.length < 5 || ![1, 2, 3, 4, 5].every(n => levels.has(n))) return []
  const out = []
  for (let i = 0; i < marks.length; i++) {
    const end = i + 1 < marks.length ? marks[i + 1].start : s.length
    out[marks[i].level - 1] = s.slice(marks[i].end, end)
  }
  return out.filter(Boolean)
}

/** 清理精炼标记所在的空段落，顺带收掉括号里多余的空格 */
function tidy (html) {
  return String(html ?? '')
    .replace(/<p[^>]*>\s*(?:<span[^>]*>)?\s*精炼\s*[（(]?[^<]{0,24}[)）]?\s*阶\s*(?:<\/span>)?\s*<\/p>/gi, '')
    .replace(/[（(]\s*([\d%/.\s|~～]+?)\s*[)）]/g, (m, v) => `(${v.replace(/\s*\|\s*/g, ' | ').replace(/\s+/g, ' ').trim()})`)
    .replace(/<p[^>]*>\s*<\/p>/gi, '')
    .trim()
}

/**
 * @param {string} descHtml 已解析出的技能描述（可能已带 .hl）
 * @param {string} rawHtml 原始技能 HTML（含精炼标记），用于判断是否精炼词条
 * @returns {{ html: string, label: string }}
 */
export function refineInfo (descHtml, rawHtml = '') {
  const src = String(descHtml ?? '')
  const raw = String(rawHtml ?? '')
  let html = src
  let label = ''

  const tiers = separateTiers(raw || src)
  if (tiers.length === 5) {
    const merged = mergeRefinementTiers(tiers)
    if (merged) {
      html = `<p>${merged.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`
      label = '精炼 1~5 阶'
    }
  }
  if (!label && (hasRefinement(raw) || hasRefinement(src))) label = '精炼 1~5 阶'
  return { html: tidy(html), label }
}
