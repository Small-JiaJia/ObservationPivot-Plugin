import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { isolatedPlugin } from './helpers/isolated.mjs'

async function commands (t) {
  const { plugin, load, cfg } = await isolatedPlugin(t)
  cfg.yieldPlugins = []
  const { ObcSource } = await load('model/obc.js')
  const index = [
    ['护摩之杖', '武器'], ['旅行者·风', '角色'], ['旅行者·火', '角色'],
    ['旅行者的笔记', '背包'], ['「一心传」名刀&天目优也', '敌人']
  ].map(([title, kind], i) => ({ id: String(i + 1), path: ['图鉴', kind], title, tags: [] }))
  ObcSource.prototype.getIndex = async function () { return (this.index = index) }
  const original = globalThis.plugin
  globalThis.plugin = class {
    constructor (opts) { Object.assign(this, opts) }
    reply (text) { return text }
  }
  const onExit = process.once.bind(process)
  let cleanup
  const listener = t.mock.method(process, 'once', (event, fn) => {
    if (event !== 'exit') return onExit(event, fn)
    cleanup = fn
    return process
  })
  t.after(() => {
    if (original === undefined) delete globalThis.plugin
    else globalThis.plugin = original
    cleanup?.()
  })
  const { ObcGenshin } = await load('apps/genshin.js')
  listener.mock.restore()
  const app = new ObcGenshin()
  app.sendEntry = entry => entry.title
  const send = async msg => {
    app.e = { msg }
    for (const { reg, fnc } of app.rule) {
      if (!new RegExp(reg).test(msg)) continue
      const result = await app[fnc]()
      if (result !== false) return result
    }
    return false
  }
  assert.equal(await send('#图鉴护摩'), '护摩之杖')
  return { send, plugin }
}

test('斜杠和井号直查结果一致，普通闲聊不接管', async t => {
  const { send } = await commands(t)
  assert.equal(await send('/护摩'), '护摩之杖')
  assert.equal(await send('#护摩'), '护摩之杖')
  assert.equal(await send('在吗'), false)
})

test('别名文件更新后，直接查询跟随新的别名表', async t => {
  const { send, plugin } = await commands(t)
  assert.equal(await send('临时别名'), false)
  const dir = path.join(plugin, 'config', 'alias')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'gs.yaml'), '护摩之杖: [临时别名]')
  assert.equal(await send('#图鉴临时别名'), '护摩之杖')
  assert.equal(await send('临时别名'), '护摩之杖')
})

test('荣誉骑士只列旅行者的角色形态，一心传可直接查询', async t => {
  const { send } = await commands(t)
  const reply = await send('#图鉴荣誉骑士')
  assert.match(reply, /旅行者·风/)
  assert.match(reply, /旅行者·火/)
  assert.doesNotMatch(reply, /笔记/)
  assert.equal(await send('一心传'), '「一心传」名刀&天目优也')
})

test('前后缀未命中，即使有相似名称也返回 false', async t => {
  const { send } = await commands(t)
  for (const msg of ['#图鉴护摩之枝', '#图鉴完全没有', '#护摩之枝图鉴']) assert.equal(await send(msg), false)
})

test('让行缓存区分原始消息及插件名单', async t => {
  const { load, cfg } = await isolatedPlugin(t)
  const { claimedByOthers } = await load('model/dispatch.js')
  const old = globalThis.loader
  globalThis.loader = { priority: [{ key: 'genshin', plugin: { rule: [{ reg: /^#刻晴材料$/ }] } }] }
  t.after(() => {
    if (old === undefined) delete globalThis.loader
    else globalThis.loader = old
  })
  const e = { isGroup: true, group_id: 1, original_msg: '#刻晴材料' }
  assert.equal(await claimedByOthers(e, '#刻晴'), true)
  assert.equal(await claimedByOthers({ ...e, original_msg: '#刻晴' }, '#刻晴'), false)
  cfg.yieldPlugins = ['other']
  assert.equal(await claimedByOthers(e, '#刻晴'), false)
})
