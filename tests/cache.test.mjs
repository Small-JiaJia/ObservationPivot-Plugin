import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import schedule from 'node-schedule'
import { isolatedPlugin } from './helpers/isolated.mjs'

const entry = { id: '11', title: '样例', path: ['图鉴', '武器'] }
const args = ['gs', entry, '', entry.title]
const img = Buffer.from([255, 216, 255, 1, 2, 3, 255, 217])

test('缓存目录混入其它文件后不再命中，重绘切到备用目录', async t => {
  const { load, dataRoot } = await isolatedPlugin(t)
  const cache = await load('model/imageCache.js')
  cache.saveImages(...args, [img])
  const notes = path.join(dataRoot, 'gs', 'Atlas', '武器', entry.title, 'notes.txt')
  fs.writeFileSync(notes, 'keep')
  cache.clearImages('gs')
  assert.equal(cache.loadImages(...args), null)
  cache.saveImages(...args, [img, img])
  assert.deepEqual(cache.loadImages(...args), [img, img])
  assert.equal(fs.readFileSync(notes, 'utf8'), 'keep')
})

test('关闭定时清理使尚在等待依赖的旧注册失效', async t => {
  const { load, cfg } = await isolatedPlugin(t)
  const { scheduleImageClear } = await load('model/imageCache.js')
  const scheduleJob = t.mock.method(schedule, 'scheduleJob', () => ({ cancel () {} }))
  cfg.imageCacheCron = '0 4 ? * 4'
  const first = scheduleImageClear('gs')
  cfg.imageCacheCron = ''
  await scheduleImageClear('gs')
  await first
  assert.equal(scheduleJob.mock.callCount(), 0)
})

for (const mode of ['all', 'one', 'prune', 'save']) {
  test(`图片缓存 ${mode} 保留非缓存内容`, async t => {
    const { load, dataRoot } = await isolatedPlugin(t)
    const cache = await load('model/imageCache.js')
    const dir = path.join(dataRoot, 'gs', 'Atlas', '武器')
    const target = mode === 'save' ? path.join(dir, entry.title) : dir
    fs.mkdirSync(target, { recursive: true })
    const notes = path.join(target, 'notes.txt')
    fs.writeFileSync(notes, 'keep')
    cache.saveImages(...args, [img])
    assert.deepEqual(cache.loadImages(...args), [img])
    const epoch = cache.cacheEpoch('gs')
    if (mode === 'prune') cache.pruneImages('gs', new Set())
    if (mode === 'all') cache.clearImages('gs')
    if (mode === 'one') cache.clearImages('gs', entry.id)
    assert.equal(fs.readFileSync(notes, 'utf8'), 'keep')
    if (mode !== 'save') {
      cache.saveImages(...args, [img], { epoch })
      assert.equal(cache.loadImages(...args), null)
    }
  })
}
