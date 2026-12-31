import test from 'node:test'
import assert from 'node:assert/strict'
import { installFrameworkStubs } from './_helper.mjs'
import { isBlockedMessage } from '../model/dispatch.js'

installFrameworkStubs()

test('面板指令被屏蔽', () => {
  assert.equal(isBlockedMessage('#丝柯克面板 换千织专武'), true)
  assert.equal(isBlockedMessage('面板'), true)
})

test('协议端 sl / napcat 指令被屏蔽', () => {
  assert.equal(isBlockedMessage('sl'), true)
  assert.equal(isBlockedMessage('#sl'), true)
  assert.equal(isBlockedMessage('SL'), true)
  assert.equal(isBlockedMessage('napcat 状态'), true)
})

test('普通查询不误伤', () => {
  assert.equal(isBlockedMessage('胡桃'), false)
  assert.equal(isBlockedMessage('#护摩之杖'), false)
  assert.equal(isBlockedMessage('slime'), false)
  assert.equal(isBlockedMessage(''), false)
  assert.equal(isBlockedMessage(null), false)
})
