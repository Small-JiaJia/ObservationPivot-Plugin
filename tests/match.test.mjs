import test from 'node:test'
import assert from 'node:assert/strict'
import { installFrameworkStubs, sampleIndex as index } from './_helper.mjs'
import { matchEntry, listCategory, itemTab, starOf, norm } from '../model/match.js'

installFrameworkStubs()

test('精确标题命中', () => {
  const res = matchEntry('雾切之回光', index)
  assert.equal(res.type, 'hit')
  assert.equal(res.via, 'exact')
  assert.equal(res.entry.id, '2')
})

test('别名命中（含间隔号变体）', () => {
  const aliases = new Map([[norm('雷神'), '雷电将军']])
  const res = matchEntry('雷神', index, { aliases })
  assert.equal(res.type, 'hit')
  assert.equal(res.via, 'alias')
  assert.equal(res.entry.title, '雷电将军')

  const markAliases = new Map([[norm('丹恒•饮月'), '丹恒·饮月']])
  const index2 = [...index, { id: '6', title: '丹恒·饮月', path: ['图鉴', '角色'], tags: [] }]
  const r2 = matchEntry('丹恒·饮月', index2, { aliases: markAliases })
  assert.equal(r2.type, 'hit')
  assert.equal(r2.via, 'alias')
  assert.equal(r2.entry.title, '丹恒·饮月')
})

test('模糊命中多个返回 multi 列表', () => {
  const res = matchEntry('之', index)
  assert.equal(res.type, 'multi')
  assert.ok(res.list.length >= 2)
})

test('未命中给出候选建议或空列表', () => {
  const res = matchEntry('完全不存在的东西', index)
  assert.equal(res.type, 'none')
  assert.ok(Array.isArray(res.suggest))
})

test('分类列表按星级从高到低', () => {
  const list = listCategory('圣遗物', index)
  assert.ok(list)
  assert.equal(list.length, 2)
  assert.equal(list[0].entry.title, '翠绿之影')
})

test('星级取最高（四星+五星 -> 5）', () => {
  assert.equal(starOf(index[2]), 5)
  assert.equal(starOf(index[3]), 0)
})

test('背包页签归类', () => {
  assert.equal(itemTab(index[4]), '材料')
})
