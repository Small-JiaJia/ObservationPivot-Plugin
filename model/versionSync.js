import fs from 'node:fs'
import path from 'node:path'
import { pluginRoot, pluginName, ensureDir, readYaml } from './config.js'

/**
 * genshin-db（MIT License, Copyright (c) 2020 theBowja）的分类目录名 → 版本表里的中文分类名。
 * genshin-db 的 domains 只收录了「炼武秘境」这类挑战关卡（如“炼武秘境：云垢 I”），
 * 名字对不上观测枢秘境条目（如“云叅林”），加了也是白搭，所以没收。
 */
const SOURCES = { weapons: '武器', artifacts: '圣遗物', foods: '食物', enemies: '敌人', materials: '背包' }

/**
 * 镜像轮流试。国内直连 GitHub Raw 常常十几秒甚至超时，jsDelivr 系国内 CDN 快得多；
 * 各镜像单次超时不同：jsDelivr 系 8 秒还不动就换下一个，Raw 慢但偶尔是唯一能通的，给 15 秒。
 */
const MIRRORS = [
  { url: p => `https://cdn.jsdelivr.net/gh/theBowja/genshin-db@main/src/data/${p}`, timeout: 8000 },
  { url: p => `https://testingcf.jsdelivr.net/gh/theBowja/genshin-db@main/src/data/${p}`, timeout: 8000 },
  { url: p => `https://gcore.jsdelivr.net/gh/theBowja/genshin-db@main/src/data/${p}`, timeout: 8000 },
  { url: p => `https://raw.githubusercontent.com/theBowja/genshin-db/main/src/data/${p}`, timeout: 15000 }
]

/** 单个文件尝试全部镜像的总预算：避免最后一个镜像拖到 8×3+15 秒 */
const FETCH_BUDGET = 25000
/** 同时在飞的请求上限：10 个文件一起打会把本来就慢的连接挤到超时，限成 4 个反而更快也更容易成功 */
const MAX_CONCURRENT = 4

let active = 0
const waiting = []
function runLimited (task) {
  return new Promise((resolve, reject) => {
    const start = () => {
      active += 1
      Promise.resolve().then(task).then(resolve, reject).finally(() => {
        active -= 1
        waiting.shift()?.()
      })
    }
    if (active < MAX_CONCURRENT) start()
    else waiting.push(start)
  })
}

async function fetchJson (relPath) {
  const deadline = Date.now() + FETCH_BUDGET
  let lastErr
  for (const mirror of MIRRORS) {
    const left = deadline - Date.now()
    if (left < 500) break
    try {
      return await runLimited(async () => {
        const res = await fetch(mirror.url(relPath), { signal: AbortSignal.timeout(Math.min(mirror.timeout, left)) })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return await res.json()
      })
    } catch (err) {
      lastErr = err
    }
  }
  throw lastErr || new Error('镜像全部尝试超时')
}

async function loadCategoryOnce (dir) {
  const [idx, ver] = await Promise.all([
    fetchJson(`index/ChineseSimplified/${dir}.json`),
    fetchJson(`version/${dir}.json`)
  ])
  const out = {}
  for (const [key, version] of Object.entries(ver)) {
    const name = idx.namemap?.[key]
    if (typeof name !== 'string' || !name.trim()) continue
    if (typeof version !== 'string' && typeof version !== 'number') continue
    if (String(version).trim()) out[name] = String(version)
  }
  if (!Object.keys(out).length) throw new Error('版本表为空或名称索引无法对齐')
  return out
}

/** 一轮镜像全挂后再隔 1.5 秒重试一轮：偶发的网络抖动/连接被重置能自己恢复，不用等到第二天再同步 */
async function loadCategory (dir) {
  try {
    return await loadCategoryOnce(dir)
  } catch (firstErr) {
    await new Promise(resolve => setTimeout(resolve, 1500))
    try {
      return await loadCategoryOnce(dir)
    } catch (err) {
      throw err || firstErr
    }
  }
}

/**
 * 存放同步结果的位置：resources/version/<game>.yaml。这个路径特意加进了 .gitignore，不受 git 管，
 * #更新图鉴/#强制更新图鉴（git pull / reset --hard）不会碰它，也不会因为它本地有改动就更新失败。
 */
export function versionsFile (game) {
  return path.join(pluginRoot, 'resources', 'version', `${game}.yaml`)
}

/** 名称: 版本号 按版本号从小到大排序拼成一段 yaml；名字带引号/冒号/#这类字符的加个引号，避免解析出错 */
function block (label, map) {
  const vkey = v => String(v).split('.').map(Number)
  const lines = Object.entries(map)
    .sort(([, a], [, b]) => vkey(a)[0] - vkey(b)[0] || (vkey(a)[1] || 0) - (vkey(b)[1] || 0))
    .map(([name, ver]) => `  ${/^[「[{]/.test(name) || /[:#]/.test(name) ? JSON.stringify(name) : name}: '${ver}'`)
  return `${label}:\n${lines.join('\n')}`
}

/** data（{ 分类: {名称: 版本号} }）拼成带说明注释的完整 yaml 文本 */
function render (data) {
  const header = [
    '# 条目上线版本：分类列表按版本分组、排序用',
    '# 整理自 genshin-db（https://github.com/theBowja/genshin-db ，MIT License，Copyright (c) 2020 theBowja）',
    '# 这个文件是插件运行时自动生成/同步的（#图鉴更新 / #更新图鉴目录，或者每天自动同步），不要手改，改了也会被覆盖；',
    '# 自己要补充或修正的写到 config/version/gs.yaml，格式一样，不会被这个文件覆盖'
  ].join('\n')
  // 分类顺序必须固定成 SOURCES 的顺序：data 是并发拉取后按完成先后塞进去的，
  // 直接 Object.entries 的话每次完成顺序都可能不同，渲染文本跟着变 ——
  // 哪怕内容一个字没改，也会被当成「有更新」重写文件并误报「修正了版本号」。
  const order = Object.values(SOURCES)
  const labels = [
    ...order.filter(label => label in data),
    ...Object.keys(data).filter(label => !order.includes(label))
  ]
  const blocks = labels.map(label => block(label, data[label]))
  return `${header}\n\n${blocks.join('\n')}\n`
}

/** 同一游戏同时只允许一次同步：并发跑会各自读到旧文件、写出不同结果，后写的覆盖先写的 */
const syncJobs = new Map()

/**
 * 联网检查 genshin-db 有没有更新，有变化才重写本地文件；
 * 拉取失败（离线、被墙）只记日志，不影响插件正常查询——查询时照样能用上一次同步到的数据；一次都没同步成功过的话，
 * 分类列表里的版本分组会先显示成「未收录版本」，不影响条目本身的查询。
 * 返回 { changed, added: { 分类: 新增条数 }, totalAdded }：added 只统计新出现的名称，已有名称改了版本号不算在内。
 */
export function syncVersions (game) {
  const running = syncJobs.get(game)
  if (running) return running
  const job = doSyncVersions(game).finally(() => { if (syncJobs.get(game) === job) syncJobs.delete(game) })
  syncJobs.set(game, job)
  return job
}

async function doSyncVersions (game) {
  const file = versionsFile(game)
  const prev = readYaml(file)

  const data = {}
  const failed = []
  // 5 个分类各要拉 2 个文件，互不依赖；实际并发由 fetchJson 里的全局请求池限制（最多 4 个），
  // 弱网下不再 10 个连接互相挤到超时。镜像和重试策略也都在 fetchJson / loadCategory 里。
  // 这里拉的是 GitHub Raw / jsDelivr，不是米游社官方接口，不涉及账号或 IP 风控；
  // 每天只跑一次、总共 10 个文件，请求量对 CDN 而言可以忽略。
  await Promise.all(Object.entries(SOURCES).map(async ([dir, label]) => {
    try {
      data[label] = await loadCategory(dir)
    } catch (err) {
      // 关键：失败时**沿用上一次的结果**，不能写空表。
      // 以前这里是 data[label] = {}，而下面会把整份 data 序列化写回文件 ——
      // 一次临时断网就能把该分类已有的版本记录整段抹掉，且不可恢复
      // （下次成功同步只会看到「全是新增」）。
      logger.warn(`[${pluginName}] 版本表分类「${label}」拉取失败，本次沿用旧数据：${err.message}`)
      failed.push(label)
      data[label] = prev[label] || {}
    }
  }))

  // 全部失败说明这次根本连不上，连文件都不用碰
  if (failed.length === Object.keys(SOURCES).length) {
    return { changed: false, added: {}, totalAdded: 0, failed }
  }

  const added = {}
  let totalAdded = 0
  for (const [label, map] of Object.entries(data)) {
    if (failed.includes(label)) continue
    const prevNames = prev[label] || {}
    const n = Object.keys(map).filter(name => !(name in prevNames)).length
    if (n) {
      added[label] = n
      totalAdded += n
    }
  }

  const next = render(data)
  const prevRaw = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  if (next === prevRaw) return { changed: false, added: {}, totalAdded: 0, failed }

  // 原子写：先写临时文件再 rename，避免同步中途崩溃/手动同步撞上定时同步时留下半截 yaml
  ensureDir(path.dirname(file))
  const tmp = `${file}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, next)
    fs.renameSync(tmp, file)
  } catch (err) {
    fs.rmSync(tmp, { force: true })
    throw err
  }
  return { changed: true, added, totalAdded, failed }
}

/** 同步结果拼成文字：先总览一行，再每个有新增的分类一行；有分类失败时明确标出来 */
export function formatSyncResult ({ changed, added, totalAdded, failed = [] }) {
  const note = failed.length ? `（「${failed.join('」「')}」本次拉取失败，沿用旧数据）` : ''
  if (!changed) return [failed.length ? `版本表未更新${note}` : '没有从观测枢获取到新内容']
  if (!totalAdded) return [`版本表数据有更新${note}（没有新条目，可能是修正了已有的版本号）`]
  const lines = Object.entries(added).map(([label, n]) => `「${label}」图鉴目录：新增 ${n} 条`)
  return [`版本表已更新，本次新增 ${totalAdded} 条${note}`, ...lines]
}

/**
 * 每天固定时间自动检查一次；启动后先等一会再查一次，不用等到当天零点。
 * 返回 stop()：清掉本函数注册的全部定时器，供进程退出/热重载时释放。
 */
export function scheduleVersionSync (game, hour = 0) {
  const check = () => syncVersions(game)
    .then(r => { if (r.changed) logger.mark(`[${pluginName}] ${formatSyncResult(r).join('\n')}`) })
    .catch(err => logger.warn(`[${pluginName}] 版本表同步失败（不影响正常使用）：${err.message}`))

  const now = new Date()
  const next = new Date(now)
  next.setHours(hour, 0, 0, 0)
  if (next <= now) next.setDate(next.getDate() + 1)

  let daily = null
  // unref：这几个定时器不该单独撑着进程不退出，Yunzai 本身的消息监听会让进程正常常驻
  const first = setTimeout(() => {
    check()
    daily = setInterval(check, 86400000)
    daily.unref?.()
  }, next - now)
  first.unref?.()

  const startup = setTimeout(check, 60000)
  startup.unref?.()

  return () => {
    clearTimeout(first)
    clearTimeout(startup)
    if (daily) clearInterval(daily)
  }
}
