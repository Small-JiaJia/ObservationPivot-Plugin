import test from 'node:test'
import assert from 'node:assert/strict'
import { installFrameworkStubs } from './_helper.mjs'
import { norm } from '../model/match.js'

installFrameworkStubs()

test('六种间隔号归一后一致（丹恒•饮月 = 丹恒·饮月）', () => {
  const base = norm('丹恒·饮月')
  for (const mark of ['·', '・', '•', '‧', '⋅', '∙']) {
    assert.equal(norm(`丹恒${mark}饮月`), base, `间隔号 ${mark} 未归一`)
  }
  assert.equal(base, '丹恒饮月')
})

test('全角、大小写、空白归一', () => {
  assert.equal(norm('  ＡＢＣ　１２３ '), 'abc123')
})

test('书名号与引号去掉', () => {
  assert.equal(norm('「多托雷」'), '多托雷')
  assert.equal(norm('“真·风神杂烩菜”'), '真风神杂烩菜')
})

test('空值安全', () => {
  assert.equal(norm(null), '')
  assert.equal(norm(undefined), '')
})
