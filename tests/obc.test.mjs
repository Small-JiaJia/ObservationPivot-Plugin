import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { isolatedPlugin } from './helpers/isolated.mjs'

async function setup (t) {
  const { load } = await isolatedPlugin(t)
  const { ObcSource } = await load('model/obc.js')
  return new ObcSource('gs')
}

test('目录失败冷却结束后重试，不为旧缓存续六小时', async t => {
  const s = await setup(t)
  const old = [{ id: '1', path: ['武器'], title: '旧' }]
  s.readCache = () => ({ data: old, fresh: false })
  let attempts = 0
  s.request = async () => {
    if (++attempts === 1) throw Error('offline')
    return { list: [{ name: '武器', list: [{ content_id: 1, title: '新' }] }] }
  }
  assert.deepEqual(await s.getIndex(), old)
  assert.deepEqual(await s.getIndex(), old)
  assert.equal(attempts, 1)
  s.indexFail.at -= 61000
  assert.equal((await s.getIndex())[0].title, '新')
  assert.equal(attempts, 2)
})

test('等待重试期间其它请求触发熔断，不再发出请求', async t => {
  const s = await setup(t)
  const calls = []
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url)
    if (calls.length === 1) throw Error('offline')
    if (url === 'B') return new Response(null, { status: 429 })
    return Response.json({ retcode: 0, data: {} })
  })
  const a = s.request('A', { bulk: true })
  await new Promise(resolve => setImmediate(resolve))
  await assert.rejects(s.request('B'), /429/)
  await assert.rejects(a, /熔断/)
  assert.deepEqual(calls, ['A', 'B'])
})

for (const mode of ['one', 'all', 'prune']) {
  test(`详情 ${mode} 后不复用旧任务，晚到的结果不能覆盖新值`, async t => {
    const s = await setup(t)
    const pending = Promise.withResolvers()
    let calls = 0
    s.fetchDetail = async () => ++calls === 1 ? pending.promise : { title: '新' }
    const old = s.getDetail('1')
    if (mode === 'prune') s.prune([])
    else s.clearDetails(mode === 'one' ? '1' : undefined)
    const fresh = s.getDetail('1')
    pending.resolve({ title: '旧' })
    await old
    assert.equal((await fresh).title, '新')
    assert.equal((await s.getDetail('1')).title, '新')
    assert.equal(calls, 2)
    assert.equal(s.detailJobs.size, 0)
  })
}

test('预抓遇熔断且存在旧缓存时仍要中止；用户查询仍可回退', async t => {
  const s = await setup(t)
  s.readCache = () => ({ fresh: false, data: { title: '旧' } })
  s.fetchDetail = async () => { throw Error('接口熔断中') }
  await assert.rejects(s.getDetail('1', true, { bulk: true }), /熔断/)
  assert.equal((await s.getDetail('1')).title, '旧')
  await assert.rejects(s.getDetail('1', false, { bulk: true }), /熔断/)
})

test('预抓脚本按实际来源统计，不根据耗时猜测', async t => {
  const { load } = await isolatedPlugin(t)
  const { ObcSource } = await load('model/obc.js')
  const proto = ObcSource.prototype
  proto.getIndex = async () => ['1', '2', '3', '4'].map(id => ({ id, title: id, path: ['敌人'] }))
  proto.fetchDetail = async (id, opts) => {
    assert.equal(opts.bulk, true)
    if (id === '3') throw Error('接口熔断中')
    return { title: id }
  }
  const s = new ObcSource('gs')
  await s.getDetail('1', true, { bulk: true })
  s.writeCache(path.join(s.dir, 'detail', '3.json'), { title: '旧' })
  const log = t.mock.method(console, 'log', () => {})
  const args = process.argv
  const cwd = process.cwd()
  try {
    process.argv = ['node', 'prefetch.js', '敌人']
    await load('scripts/prefetch.js')
  } finally {
    process.chdir(cwd)
    process.argv = args
  }
  const out = log.mock.calls.map(c => c.arguments[0]).join('\n')
  assert.match(out, /新抓 1，缓存命中 1，失败 1/)
  assert.match(out, /提前结束/)
  assert.ok(!fs.existsSync(path.join(s.dir, 'detail', '4.json')))
})
