import test from 'node:test'
import assert from 'node:assert/strict'
import { installFrameworkStubs } from './_helper.mjs'
import { extractCharacter } from '../model/character.js'

installFrameworkStubs()

test('extractCharacter 解析新接口角色页', () => {
  const content = {
    widgets: [
      {
        id: 'role_base_info',
        data: {
          name: '胡桃',
          star: 5,
          attr: [{ key: '神之眼', value: '火' }, { key: '武器类型', value: '长柄武器' }]
        }
      },
      {
        id: 'role_ascension',
        data: { list: [{ materials: [], attr: [{ key: '生命值上限', value: '15552' }] }] }
      },
      {
        id: 'role_talent',
        data: { list: [{ tab_name: '天赋1（普通攻击）', title: '往生秘传枪法', icon: '', desc: '<p>描述</p>' }] }
      }
    ]
  }
  const c = extractCharacter(content)
  assert.ok(c)
  assert.equal(c.name, '胡桃')
  assert.equal(c.element, '火')
  assert.equal(c.star, 5)
  assert.equal(c.stats[0].key, '生命值上限')
  assert.equal(c.talents[0].tag, '普通攻击')
})
