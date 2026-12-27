/**
 * 正文数值高亮：观测枢新接口的描述里经常没有内联颜色标记，
 * 这里在渲染前把百分比、数值以及「秒/层/点/次」等带单位的数字包成 <span class="hl">，
 * 交给各模板用主题色加粗显示。只在文本节点里处理，标签、属性、已有 <b>/<strong>/.hl 内部都不动。
 */

const VOID_TAGS = new Set(['img', 'br', 'hr', 'input', 'meta', 'link', 'source', 'area', 'base', 'col', 'embed', 'param', 'track', 'wbr'])
const SKIP_TAGS = new Set(['script', 'style', 'textarea'])

/** 匹配数值：千分位、小数、百分比，以及可选的中文单位 */
const NUMBER_RE = /(&(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);)|(\d+(?:,\d{3})*(?:\.\d+)?(?:\s*(?:%|％|秒|层|点|次|级|个|把|枚|份|种|倍|重|回合|冷却))?)/g

function markNumbers (text) {
  if (!/\d/.test(text)) return text
  NUMBER_RE.lastIndex = 0
  return text.replace(NUMBER_RE, (m, entity, num) => {
    if (entity) return entity
    // 纯小数/整数都标；单独的日期、版本号之类也会被标出来，正文里少见且不影响阅读
    return num ? `<span class="hl">${num}</span>` : m
  })
}

export function highlightNumbers (html) {
  const s = String(html ?? '')
  if (!s || !/\d/.test(s)) return s
  let out = ''
  let last = 0
  let skip = 0
  let quiet = 0
  const stack = []
  const re = /<\/?([a-zA-Z][\w-]*)(?:\s[^>]*)?\/?>/g
  let m
  while ((m = re.exec(s))) {
    if (m.index > last) {
      const text = s.slice(last, m.index)
      out += skip || quiet ? text : markNumbers(text)
    }
    out += m[0]
    last = re.lastIndex
    const tag = m[1].toLowerCase()
    const closing = m[0][1] === '/'
    if (closing) {
      // 找到最近的同名标记再出栈（中间可能夹着未跟踪的其他标签）
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].tag === tag) {
          const removed = stack.splice(i)
          for (const r of removed) {
            if (r.kind === 'skip') skip = Math.max(0, skip - 1)
            else if (r.kind === 'quiet') quiet = Math.max(0, quiet - 1)
          }
          break
        }
      }
      continue
    }
    if (VOID_TAGS.has(tag) || /\/\s*>$/.test(m[0])) continue
    if (SKIP_TAGS.has(tag)) {
      skip++
      stack.push({ tag, kind: 'skip' })
    } else if (tag === 'b' || tag === 'strong' || (tag === 'span' && /class\s*=\s*["'][^"']*\bhl\b/.test(m[0]))) {
      quiet++
      stack.push({ tag, kind: 'quiet' })
    } else {
      stack.push({ tag, kind: '' })
    }
  }
  if (last < s.length) {
    const tail = s.slice(last)
    out += skip || quiet ? tail : markNumbers(tail)
  }
  return out
}
