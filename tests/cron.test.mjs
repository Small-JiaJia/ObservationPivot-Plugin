import test from 'node:test'
import assert from 'node:assert/strict'
import { installFrameworkStubs } from './_helper.mjs'
import { normalizeCron, pickerCron, yearMatches } from '../model/cron.js'

installFrameworkStubs()

test('Quartz 5 段转 node-schedule：周字段 -1', () => {
  // Quartz 周三 = 4；node-schedule 周三 = 3
  assert.deepEqual(normalizeCron('0 4 ? * 4'), { cron: '0 0 4 * * 3', year: '*' })
})

test('Linux 5 段与锅巴 Quartz 选择器互转', () => {
  // Linux 周三 = 3 → Quartz 周三 = 4；日字段有值时周写 ?
  assert.equal(pickerCron('0 4 * * 3'), '0 4 ? * 4')
  // Linux 5 段（分 时 日 月 周）补秒位后转 6 段
  assert.equal(normalizeCron('0 4 * * *').cron, '0 0 4 * * *')
})

test('年份段匹配', () => {
  assert.equal(yearMatches('*', 2026), true)
  assert.equal(yearMatches('2026', 2026), true)
  assert.equal(yearMatches('2026', 2027), false)
  assert.equal(yearMatches('2026-2030/2', 2028), true)
  assert.equal(yearMatches('2026-2030/2', 2029), false)
})
