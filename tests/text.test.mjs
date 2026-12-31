import test from 'node:test'
import assert from 'node:assert/strict'
import { installFrameworkStubs } from './_helper.mjs'
import { matchName } from '../model/nanoka.js'
import { sanitizeHtml } from '../model/sanitize.js'
import { highlightNumbers } from '../model/highlight.js'
import { refineInfo } from '../model/refine.js'
import { strip, stripRaw } from '../model/html.js'

installFrameworkStubs()

test('strip 折叠空白，stripRaw 保留换行', () => {
  const html = '<p>第一行</p><p>第二行&nbsp;尾巴</p>'
  assert.equal(strip(html), '第一行第二行 尾巴')
  assert.equal(stripRaw(html), '第一行第二行&nbsp;尾巴')
})

test('nanoka 名称对齐：精确 / 符号归一 / 互为前缀', () => {
  const idx = {
    '德波大蛋糕·绚丽型': { icon: 'a' },
    '歇止一刻': { icon: 'b' },
    '无相之草': { icon: 'c' },
    '北风的王狼，奔狼的领主': { icon: 'd' }
  }
  assert.deepEqual(matchName(idx, '歇止一刻'), { icon: 'b' })
  assert.deepEqual(matchName(idx, '德波大蛋糕●绚丽型'), { icon: 'a' })
  assert.deepEqual(matchName(idx, '无相之草 扎因'), { icon: 'c' })
  assert.deepEqual(matchName(idx, '北风的王狼'), { icon: 'd' })
  assert.equal(matchName(idx, '完全不存在'), null)
})

test('sanitizeHtml 去掉脚本与事件属性', () => {
  const out = sanitizeHtml('<p>正文</p><script>alert(1)</script><img src=x onerror=alert(1)>')
  assert.ok(out.includes('<p>正文</p>'))
  assert.ok(!/script/i.test(out))
  assert.ok(!/onerror/i.test(out))
})

test('highlightNumbers 只包文本节点里的数值', () => {
  const out = highlightNumbers('造成 12.5% 伤害')
  assert.ok(out.includes('<span class="hl">12.5%</span>'))
  assert.equal(highlightNumbers('<b>12</b>'), '<b>12</b>')
  assert.equal(highlightNumbers('<span class="hl">12%</span>'), '<span class="hl">12%</span>')
})

test('refineInfo 去掉精炼标记并合并 5 档数值', () => {
  const single = refineInfo('<p>效果</p><p>精炼（1/2/3/4/5）阶</p>', '<p>效果</p><p>精炼（1/2/3/4/5）阶</p>')
  assert.equal(single.label, '精炼 1~5 阶')
  assert.ok(!single.html.includes('精炼'))

  const raw = [1, 2, 3, 4, 5].map((n, i) => `<p>精炼${n}阶：造成${12 + i * 3}%伤害</p>`).join('')
  const merged = refineInfo(raw, raw)
  assert.equal(merged.label, '精炼 1~5 阶')
  assert.ok(merged.html.includes('12%/15%/18%/21%/24%'))
})
