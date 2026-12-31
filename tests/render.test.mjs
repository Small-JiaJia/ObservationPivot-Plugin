import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { mod } from './_helper.mjs'
import { isolatedPlugin } from './helpers/isolated.mjs'

async function renderer (t) {
  const { load, root } = await isolatedPlugin(t)
  fs.cpSync(mod('tests/helpers/renderer.mjs'), path.join(root, 'lib/puppeteer/puppeteer.js'))
  const { calls } = await load('../../lib/puppeteer/puppeteer.js')
  const { renderEntry } = await load('model/render.js')
  return { calls, renderEntry }
}

test('卡片字段异常仍可渲染观测枢正文', async t => {
  const { renderEntry } = await renderer(t)
  const warn = t.mock.method(logger, 'warn', () => {})
  for (const [kind, data] of [
    ['圣遗物', { widgets: [{ id: 'rich_base_info', data: { list: {} } }] }],
    ['武器', { weapon: { materials: {} } }],
    ['食物', { widgets: [null] }]
  ]) {
    const pages = await renderEntry('gs', { id: '1', title: '样例', path: [kind] }, { ...data, content: '<p>原始正文</p>' })
    assert.match(pages[0].toString(), /原始正文/)
  }
  assert.ok(warn.mock.callCount() >= 3)
})

test('通用长图每次只渲染当前页及其正文', async t => {
  const { renderEntry } = await renderer(t)
  const contents = Array.from({ length: 4 }, (_, i) => ({ name: `章节${i}`, text: `<p>${'段落'.repeat(700)}</p>` }))
  const pages = await renderEntry('gs', { id: '1', title: '样例', path: ['书籍'] }, { contents })
  assert.equal(pages.length, 4)
  for (const [i, page] of pages.entries()) {
    const html = page.toString()
    assert.equal(html.match(/class="page" data-page=/g)?.length, 1)
    assert.equal(html.match(/class="raw"/g)?.length, 1)
    assert.ok(html.includes(`章节${i}`))
    assert.ok(html.includes(`${i + 1} / 4`))
  }
})

test('竖版卡片逐页传入内容及唯一保存标识', async t => {
  const { renderEntry, calls } = await renderer(t)
  const widgets = [
    { id: 'rich_base_info', data: { list: [{ key: '2件套', value: '效果甲' }, { key: '4件套', value: '效果乙' }] } },
    { id: 'artifact_list_v2', module: '生之花', data: { name: '花' } }
  ]
  const pages = await renderEntry('gs', { id: '2', title: '样例', path: ['圣遗物'] }, { widgets })
  assert.ok(pages.length > 1)
  assert.deepEqual(calls, pages.map((_, i) => `gs_2_${i + 1}`))
  for (const [i, page] of pages.entries()) {
    assert.equal(page.toString().match(/class="page" data-part=/g)?.length, 1)
    assert.ok(page.toString().includes(`data-part="${i + 1}"`))
  }
})
