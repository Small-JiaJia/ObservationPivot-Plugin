import fs from 'node:fs'
import path from 'node:path'
import { pluginRoot, pluginName, ensureDir, readYaml } from './config.js'

/**
 * genshin-db（MIT License, Copyright (c) 2020 theBowja）的分类目录名 → 版本表里的中文分类名。
 * genshin-db 的 domains 只收录了「炼武秘境」这类挑战关卡（如“炼武秘境：云垢 I”），
 * 名字对不上观测枢秘境条目（如“云叅林”），加了也是白搭，所以没收。
 */
const SOURCES = { weapons: '武器', artifacts: '圣遗物', foods: '食物', enemies: '敌人', materials: '背包' }

/** 两个镜像轮流试，国内直连 GitHub 不稳的话走 jsdelivr */
const MIRRORS = [
  p => `https://raw.githubusercontent.com/theBowja/genshin-db/main/src/data/${p}`,
  p => `https://cdn.jsdelivr.net/gh/theBowja/genshin-db@main/src/data/${p}`
]

async function fetchJson (relPath) {
  let lastErr
  for (const mirror of MIRRORS) {
    try {
      const res = await fetch(mirror(relPath), { signal: AbortSignal.timeout(15000) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return await res.json()
    } catch (err) {
      lastErr = err
    }
  }
  throw lastErr
}

async function loadCategory (dir) {
  const [idx, ver] = await Promise.all([
    fetchJson(`index/ChineseSimplified/${dir}.json`),
    fetchJson(`version/${dir}.json`)
  ])
  const out = {}
  for (const [key, version] of Object.entries(ver)) {
    const name = idx.namemap?.[key]
    if (name && version) out[name] = String(version)
  }
  return out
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
  const blocks = Object.entries(data).map(([label, map]) => block(label, map))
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
  // 5 个分类各要拉 2 个文件，串行就是 10 次往返；它们互不依赖，
  // 并发后总耗时等于最慢的那一个（弱网下能从十几秒降到两三秒）。
  // 这里拉的是 GitHub Raw / jsDelivr，不是米游社官方接口，不涉及账号或 IP 风控；
  // 每天只跑一次、总共 10 个请求，并发量对 CDN 而言可以忽略。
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
  fs.writeFileSync(tmp, next)
  fs.renameSync(tmp, file)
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
