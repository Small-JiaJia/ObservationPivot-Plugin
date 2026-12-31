import test from 'node:test'
import assert from 'node:assert/strict'
import { installFrameworkStubs, sampleWeaponIndex as index } from './_helper.mjs'
import { signatureWeapon } from '../model/signature.js'
import { norm } from '../model/match.js'

installFrameworkStubs()

const aliases = new Map([
  [norm('堂主'), '胡桃'],
  [norm('胡桃专武'), '护摩之杖'],
  [norm('火神'), '玛薇卡'],
  [norm('玛薇卡专武'), '焚曜千阳']
])

test('解析角色与别名专武', () => {
  assert.equal(signatureWeapon('胡桃专武', index, aliases), '护摩之杖')
  assert.equal(signatureWeapon('#火神专武', index, aliases), '焚曜千阳')
  assert.equal(signatureWeapon('胡桃', index, aliases), '')
})

test('未登记的专武返回空字符串', () => {
  assert.equal(signatureWeapon('七七专武', index, aliases), '')
})
