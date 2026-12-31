import test from 'node:test'
import assert from 'node:assert/strict'
import { installFrameworkStubs } from './_helper.mjs'
import { matColumns, formatNum, statPanel, tagRarity, extractNewWeapon } from '../model/weapon.js'
import { materialSeries, inferSeries } from '../model/materials.js'

installFrameworkStubs()

test('武器工具函数：列数 / 数字格式 / 属性面板 / 稀有度', () => {
  assert.equal(matColumns(12), 4)
  assert.equal(matColumns(10), 5)
  assert.equal(matColumns(9), 3)
  assert.equal(matColumns(0), 4)
  assert.equal(formatNum(123456), '12万')
  assert.equal(formatNum(''), '')

  const panel = statPanel([
    { key: '基础攻击力', value: '608' },
    { key: '暴击伤害', value: '66.2%' }
  ], '祈愿')
  assert.equal(panel.atk.value, '608')
  assert.equal(panel.sub.key, '暴击伤害')
  assert.equal(panel.sub.percent, true)
  assert.equal(panel.obtain, '祈愿')

  const em = statPanel([
    { key: '基础攻击力', value: '510' },
    { key: '元素精通', value: '221' }
  ])
  assert.equal(em.sub.percent, false)

  const mats = tagRarity([
    { name: '远海夷地的瑚枝' },
    { name: '远海夷地的玉枝' },
    { name: '远海夷地的琼枝' },
    { name: '摩拉' }
  ])
  assert.deepEqual(mats.map(m => m.rarity), [2, 3, 4, 3])
})

test('材料系列推导秘境开放日', () => {
  const mats = [{ name: '远海夷地的瑚枝' }, { name: '远海夷地的玉枝' }]
  assert.equal(inferSeries(mats), '远海夷地')
  const series = materialSeries(mats)
  assert.equal(series.title, '远海夷地系列')
  assert.equal(series.days, '周一/四/日')
})

test('extractNewWeapon 解析新接口武器页', () => {
  const page = {
    name: '护摩之杖',
    icon_url: 'icon.png',
    modules: [
      {
        name: '基础信息',
        components: [{ data: { category: '长柄武器', star: 5, name: '护摩之杖', image: 'a.png' } }]
      },
      {
        name: '装备描述',
        components: [{ data: { rich_text: '<strong>无羁的朱赤之蝶<br>效果说明</strong><hr><p>背景</p>' } }]
      }
    ]
  }
  const w = extractNewWeapon(page)
  assert.ok(w)
  assert.equal(w.name, '护摩之杖')
  assert.equal(w.type, '长柄武器')
  assert.equal(w.rate, 5)
  assert.equal(w.skillName, '无羁的朱赤之蝶')
})
