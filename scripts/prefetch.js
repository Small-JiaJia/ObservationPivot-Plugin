/**
 * 全量预抓：把索引里的某个分类（默认「敌人」）全部详情拉到本地缓存。
 *
 *   node scripts/prefetch.js                  # 刷新敌人（默认）
 *   node scripts/prefetch.js 敌人              # 指定分类
 *   node scripts/prefetch.js 敌人 --force      # 忽略 TTL，全部重抓
 *   node scripts/prefetch.js all --force      # 全部 4715 条（很久，仅首次或大版本更新后跑）
 *
 * 预抓的详情在缓存有效期内本地命中，接口请求失败时也可用旧缓存出图。
 * 中途可以随时 Ctrl+C，已抓的都在磁盘上，下次续跑会自动跳过新鲜的（不加 --force 即可）。
 */

import process from 'node:process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import moment from 'moment'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(scriptDir, '..')
process.chdir(path.resolve(pluginRoot, '..', '..'))

const args = process.argv.slice(2)
const force = args.includes('--force')
const target = args.find(a => !a.startsWith('--')) || '敌人'

// Yunzai 的 logger 在独立跑脚本时不存在，给个最小实现
global.logger = global.logger || {
  info: (...a) => console.log(...a),
  warn: (...a) => console.warn(...a),
  error: (...a) => console.error(...a),
  debug: () => {},
  mark: () => {}
}

const { ObcSource } = await import('../model/obc.js')
const source = new ObcSource('gs')

async function main () {
  console.log('拉取索引...')
  const index = await source.getIndex(force)
  if (!index?.length) throw new Error('索引为空，检查网络或配置')
  const list = target === 'all' ? index : index.filter(e => (e.path || []).includes(target))
  const total = list.length
  if (!total) throw new Error(`索引里没有「${target}」这个分类，可用分类见 #图鉴列表`)
  console.log(`目标：${target}　共 ${total} 条${force ? '（强制刷新）' : ''}\n`)

  let ok = 0
  let skip = 0
  let fail = 0
  const failed = []
  const t0 = Date.now()

  for (const [i, entry] of list.entries()) {
    const started = Date.now()
    try {
      const before = Date.now()
      // 必须带 bulk：走数据源的全局节流（串行排队 + 被限流时自动退避/熔断）。
      // 以前这里不传 opts，等于绕过了整套限速保护，只靠下面那句 120ms 硬等待，
      // 比正常请求的基准间隔还激进 —— 批量抓几百条时很容易把接口打急。
      await source.getDetail(entry.id, force, { bulk: true })
      // getDetail 命中缓存时几乎不耗时，用这个粗略区分「新抓」和「跳过」
      if (!force && Date.now() - before < 50) skip++
      else ok++
    } catch (err) {
      fail++
      failed.push({ id: entry.id, title: entry.title, err: err.message })
      // 熔断说明已经打到风控线上了，继续跑只会刷一屏失败，直接停
      if (/熔断中/.test(err.message)) {
        console.log('\n接口已进入冷却，脚本提前结束。稍后重新运行会从断点继续（已抓的都有缓存）。')
        break
      }
    }
    if ((i + 1) % 20 === 0 || i + 1 === total) {
      const used = (Date.now() - t0) / 1000
      const eta = i + 1 < total ? (used / (i + 1)) * (total - i - 1) : 0
      console.log(`${String(i + 1).padStart(4)}/${total}  ${used.toFixed(0)}s  本次 ${(Date.now() - started)}ms  剩余约 ${moment.duration(eta, 'seconds').humanize()}`)
    }
    // 间隔已经由 getDetail 的 bulk 节流控制，这里不再额外等待 —— 两层叠加只会把全量预抓拖到几小时
  }

  console.log(`\n完成：新抓 ${ok}，缓存命中 ${skip}，失败 ${fail}，用时 ${((Date.now() - t0) / 60000).toFixed(1)} 分钟`)
  if (failed.length) {
    console.log('\n失败清单（多半是网络抖动，重跑一次即可）：')
    failed.slice(0, 30).forEach(f => console.log(`  ${f.id}  ${f.title}  → ${f.err}`))
    if (failed.length > 30) console.log(`  ...另有 ${failed.length - 30} 条`)
  }
}

main().catch(err => {
  console.error('中止：', err.message)
  process.exit(1)
})
