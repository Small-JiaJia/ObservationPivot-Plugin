import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { isolatedPlugin } from './helpers/isolated.mjs'

test('远端空表或名称无法对齐时保留上次版本，全部失败不写盘', async t => {
  const { load } = await isolatedPlugin(t)
  const { syncVersions, versionsFile } = await load('model/versionSync.js')
  const file = versionsFile('gs')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const original = "武器:\n  护摩之杖: '1.3'\n"
  fs.writeFileSync(file, original)
  t.mock.method(globalThis, 'fetch', async url => Response.json(url.includes('weapons') ? {} : { unknown: '2.0' }))
  const result = await syncVersions('gs')
  assert.equal(result.failed.length, 5)
  assert.equal(result.changed, false)
  assert.equal(fs.readFileSync(file, 'utf8'), original)
})
