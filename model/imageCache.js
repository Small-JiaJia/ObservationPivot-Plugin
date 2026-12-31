import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { getConfig, dataRoot, pluginRoot, pluginName } from './config.js'
import { itemTab } from './match.js'
import { normalizeCron, yearMatches } from './cron.js'

/**
 * 图片缓存：渲染好的图存在 data/<插件名>/<game>/Atlas/<分类>/<图鉴名>/1.jpg、2.jpg…，旁边一个 meta.json。
 * 分类用观测枢的分类名（角色、武器、圣遗物、食物、敌人…），背包道具按游戏背包页签（养成道具、材料、小道具…）；
 * 特色料理跟着所属的食物放在「食物」下。
 * 下次查同一个条目直接发本地图，不再拉详情、不再渲染。
 * 缓存失效：手动清理、渲染精度/图片质量改了、插件更新后模板或解析代码有变化、
 * 或者对应详情数据变了（详情缓存文件的指纹进入 meta.sig，资料更新后旧图自动作废）。
 */

const META = 'meta.json'
const IMAGE_RE = /^\d+\.jpg$/
const TEMP_RE = /^\.(?:tmp|old)-\d+-[a-z0-9]+-[0-9a-f]{6}$/
const SAFE_ID_RE = /^[A-Za-z0-9_-]+$/

const cacheRoot = game => path.join(dataRoot, game, 'Atlas')

const cacheEnabled = () => getConfig().imageCache !== false

/** 文件夹名：去掉文件系统不允许的字符 */
const safeName = s => String(s ?? '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '_').trim().slice(0, 80) || '_'

/** 目录名白名单：不允许分隔符/控制字符/相对路径，临时目录由内部逻辑管理 */
const isSafeDirName = name => typeof name === 'string' && name.length > 0 && name.length <= 96 &&
  !/[\\/:*?"<>|\x00-\x1f]/.test(name) && name !== '.' && name !== '..' && !name.startsWith('.')

/** 目录必须在缓存根目录之下且是合法目录名 */
function isOwnedDir (root, dir) {
  const abs = path.resolve(dir)
  const base = path.resolve(root)
  if (!abs.startsWith(base + path.sep)) return false
  const rel = abs.slice(base.length + 1).split(path.sep)
  return rel.length > 0 && rel.length <= 2 && rel.every(isSafeDirName)
}

function ownedFiles (dir, meta = readMeta(dir)) {
  if (!SAFE_ID_RE.test(String(meta?.id ?? '')) || !Number.isSafeInteger(meta.count) || meta.count < 1 || !meta.sig) return null
  let entries
  try {
    if (!fs.lstatSync(dir).isDirectory()) return null
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch (err) {
    if (err.code !== 'ENOENT') logger.warn(`[${pluginName}] 读取缓存目录失败：${err.message}`)
    return null
  }
  if (!entries.every(e => e.isFile() && (e.name === META || (IMAGE_RE.test(e.name) && Number.parseInt(e.name, 10) <= meta.count)))) return null
  return entries.filter(e => e.name !== META).map(e => e.name).concat(META)
}

function removeEntry (dir) {
  const files = ownedFiles(dir)
  if (!files) return false
  for (const file of files) fs.unlinkSync(path.join(dir, file))
  removeEmptyDir(dir)
  return true
}

const IMAGE_MAGIC = {
  jpeg: buf => buf.length > 4 && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF &&
    buf[buf.length - 2] === 0xFF && buf[buf.length - 1] === 0xD9,
  png: buf => buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])),
  webp: buf => buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP',
  gif: buf => buf.length > 6 && /^GIF8[79]a$/.test(buf.toString('ascii', 0, 6))
}

/** 校验图片文件头尾，避免把半截图 / 错误页 / 坏文件当成缓存图发出去 */
export function validImage (buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) return false
  return Object.values(IMAGE_MAGIC).some(fn => fn(buf))
}

let codeSig = ''
/** 模板和解析代码的指纹：插件更新改了排版或数据解析，旧图自动作废；进程内只算一次（改代码本来就要重启） */
function codeVersion () {
  if (codeSig) return codeSig
  const hash = crypto.createHash('sha1')
  for (const dir of ['resources/html', 'model']) {
    const abs = path.join(pluginRoot, dir)
    let files = []
    try {
      files = fs.readdirSync(abs).filter(f => /\.(html|js)$/.test(f)).sort()
    } catch (err) {
      // 目录不存在或没权限：指纹少算一部分文件，最坏结果是缓存该失效时没失效
      // （多跑一次渲染而已，不会画错图），但要留痕，否则「改模板不生效」查不出原因
      logger?.warn?.(`[${pluginName}] 计算代码指纹时读不到目录 ${abs}：${err.message}`)
    }
    for (const f of files) {
      hash.update(f)
      try {
        hash.update(fs.readFileSync(path.join(abs, f)))
      } catch (err) {
        // 单个文件读失败时哈希里只留了文件名：该文件的改动不会触发缓存失效
        logger?.warn?.(`[${pluginName}] 计算代码指纹时读不到 ${f}：${err.message}`)
      }
    }
  }
  codeSig = hash.digest('hex').slice(0, 12)
  return codeSig
}

const detailVerMemo = new Map()
/** 详情数据版本：对应详情缓存文件内容的 sha1 前缀；详情刷新后自动变化，图片缓存跟着失效 */
function detailVersion (game, id) {
  if (id === undefined || id === null) return ''
  const sid = String(id)
  if (!SAFE_ID_RE.test(sid)) return ''
  const file = path.join(dataRoot, game, 'detail', `${sid}.json`)
  try {
    const st = fs.statSync(file)
    const memo = detailVerMemo.get(file)
    if (memo && memo.mtimeMs === st.mtimeMs && memo.size === st.size) return memo.hash
    const hash = crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex').slice(0, 12)
    if (detailVerMemo.size > 2000) detailVerMemo.clear()
    detailVerMemo.set(file, { mtimeMs: st.mtimeMs, size: st.size, hash })
    return hash
  } catch (err) {
    if (err.code !== 'ENOENT') logger.warn(`[${pluginName}] 读取详情指纹失败：${err.message}`)
    return ''
  }
}

/** 缓存签名：代码指纹 + 影响出图效果的配置 + 详情数据版本 */
function signature (game, entry) {
  const cfg = getConfig()
  const r = cfg.render || {}
  return [
    codeVersion(),
    cfg.renderScale ?? 100,
    r.quality ?? 90,
    r.imageProcess ?? '',
    `dv=${detailVersion(game, entry?.id)}`
  ].join('|')
}

function readMeta (dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, META), 'utf8'))
  } catch (err) {
    if (err.code !== 'ENOENT') logger.warn(`[${pluginName}] 读取图片缓存元数据失败：${err.message}`)
    return null
  }
}

const sameKey = (meta, entry, dish) => meta && String(meta.id) === String(entry.id) && (meta.dish || '') === (dish || '')

/** 分类文件夹：背包道具用背包页签，其余用观测枢分类名 */
function category (entry) {
  const top = (entry.path || []).filter(p => p !== '图鉴')[0] || '其他'
  return safeName(top === '背包' ? itemTab(entry) || top : top)
}

/** 同一分类里重名的条目，后来的放到「名字_id」文件夹 */
function candidates (game, entry, label) {
  cleanLegacy(game)
  const root = cacheRoot(game)
  const dir = path.join(root, category(entry))
  const name = safeName(label)
  const list = [path.join(dir, name), path.join(dir, `${name}_${entry.id}`)]
  return list.filter(p => isOwnedDir(root, p))
}

function subDirs (dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter(d => d.isDirectory() && !d.name.startsWith('.'))
      .map(d => path.join(dir, d.name))
  } catch (err) {
    if (err.code !== 'ENOENT') logger.warn(`[${pluginName}] 枚举图片缓存失败：${err.message}`)
    return []
  }
}

function sweepTemps (dir) {
  let entries = []
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch (err) {
    if (err.code !== 'ENOENT') logger.warn(`[${pluginName}] 枚举临时缓存失败：${err.message}`)
    return
  }
  for (const e of entries) {
    if (!e.isDirectory() || !TEMP_RE.test(e.name)) continue
    const p = path.join(dir, e.name)
    try {
      if (Date.now() - fs.statSync(p).mtimeMs > 10 * 60_000) removeEntry(p)
    } catch (err) {
      if (err.code !== 'ENOENT') logger.warn(`[${pluginName}] 清理临时缓存失败：${err.message}`)
    }
  }
}

const legacyDone = new Set()
/** 最早一版没有分类层，图直接放在 Atlas/<图鉴名>/ 下；这种旧文件夹直接删掉，下次查询按新结构重新生成 */
function cleanLegacy (game) {
  if (legacyDone.has(game)) return
  legacyDone.add(game)
  const root = cacheRoot(game)
  for (const d of subDirs(root)) {
    if (!isOwnedDir(root, d)) continue
    if (fs.existsSync(path.join(d, META))) removeEntry(d)
  }
}

/** 清理与写入之间的互斥纪元：清理后让正在写入的旧内容放弃提交，避免清完又被回填 */
const epochs = new Map()
const epochOf = game => epochs.get(game) || 0
const bumpEpoch = game => epochs.set(game, epochOf(game) + 1)

/** 读缓存：命中返回 Buffer 数组，没有 / 已失效 / 文件损坏返回 null */
export function loadImages (game, entry, dish, label) {
  if (!cacheEnabled()) return null
  const sig = signature(game, entry)
  for (const dir of candidates(game, entry, label)) {
    const meta = readMeta(dir)
    if (!sameKey(meta, entry, dish) || meta.sig !== sig || !ownedFiles(dir, meta)) continue
    try {
      const bufs = []
      for (let i = 1; i <= meta.count; i++) {
        const buf = fs.readFileSync(path.join(dir, `${i}.jpg`))
        if (!validImage(buf)) throw new Error(`图片 ${i}.jpg 校验失败`)
        bufs.push(buf)
      }
      return bufs
    } catch (err) {
      // 保留归属标记，重绘时只允许替换同一条目的缓存。
      logger?.warn?.(`[${pluginName}] 图片缓存无效「${label}」：${err.message}`)
      continue
    }
  }
  return null
}

/** 当前清理纪元：调用方在开始拉详情/渲染前取一次，写缓存时传回来校验 */
export function cacheEpoch (game) {
  return epochOf(game)
}

/** 写缓存：先写临时目录，写完再整体换入；清理期间开始的写入不会回填旧内容 */
export function saveImages (game, entry, dish, label, bufs, opts = {}) {
  if (!cacheEnabled() || !bufs?.length) return
  if (!bufs.every(validImage)) {
    logger?.warn?.(`[${pluginName}] 渲染结果不是有效图片，跳过写入缓存「${label}」`)
    return
  }
  const startEpoch = opts.epoch ?? epochOf(game)
  if (startEpoch !== epochOf(game)) return
  let tmpDir = ''
  try {
    const dirs = candidates(game, entry, label)
    const dir = dirs.find(d => sameKey(readMeta(d), entry, dish) && ownedFiles(d)) ||
      dirs.find(d => !fs.existsSync(d))
    if (!dir) throw new Error('缓存目录已被占用，保留原文件')
    const parent = path.dirname(dir)
    fs.mkdirSync(parent, { recursive: true })
    sweepTemps(parent)

    tmpDir = path.join(parent, `.tmp-${process.pid}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`)
    fs.mkdirSync(tmpDir, { recursive: true })
    bufs.forEach((buf, i) => fs.writeFileSync(path.join(tmpDir, `${i + 1}.jpg`), buf))
    fs.writeFileSync(path.join(tmpDir, META), JSON.stringify({
      id: entry.id,
      title: entry.title,
      dish: dish || '',
      count: bufs.length,
      sig: signature(game, entry),
      time: new Date().toISOString()
    }, null, 2))

    // 清理或裁剪发生在写入期间：放弃提交，删掉临时目录即可
    if (epochOf(game) !== startEpoch) {
      fs.rmSync(tmpDir, { recursive: true, force: true })
      tmpDir = ''
      return
    }

    if (fs.existsSync(dir)) {
      if (!ownedFiles(dir) || !sameKey(readMeta(dir), entry, dish)) throw new Error('目录内容已变化，放弃覆盖')
      const backup = path.join(parent, `.old-${process.pid}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`)
      fs.renameSync(dir, backup)
      try {
        fs.renameSync(tmpDir, dir)
      } catch (err) {
        try { fs.renameSync(backup, dir) } catch { /* 还原失败最多丢缓存 */ }
        throw err
      }
      tmpDir = ''
      removeEntry(backup)
    } else {
      fs.renameSync(tmpDir, dir)
      tmpDir = ''
    }
  } catch (err) {
    if (tmpDir) { try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* 忽略 */ } }
    logger.warn(`[${pluginName}] 图片缓存写入失败「${label}」：${err.message}`)
  }
}

let clearJob = null
/**
 * 按配置 imageCacheCron 定时清空图片缓存；留空不定时清理。启动时和锅巴保存配置后各调用一次，重复调用会先取消旧的定时任务。
 * 用 Yunzai 自带的 node-schedule；锅巴 Cron 选择器生成的 Quartz 表达式先转换（见 cron.js），
 * 手写的 Linux 风格 5 段（分 时 日 月 周）/ 6 段（秒 分 时 日 月 周）也照样能用
 */
export async function scheduleImageClear (game) {
  const gen = ++scheduleImageClear.gen
  const raw = String(getConfig().imageCacheCron ?? '').trim()
  const parsed = normalizeCron(raw)
  if (!parsed) {
    clearJob?.cancel()
    clearJob = null
    return
  }
  // 先把依赖 import 好、配置解析好，再去取消旧 job；
  // 否则「启动调用」和「锅巴保存配置」并发时，两个调用可能在 import 前先后 cancel，
  // 却各自 schedule 出新 job，最后留下两个定时任务。generation 令牌保证只有最后一次生效。
  let schedule
  try {
    schedule = (await import('node-schedule')).default
  } catch (err) {
    logger.warn(`[${pluginName}] 找不到 node-schedule，图片缓存定时清理不生效：${err.message}`)
    return
  }
  if (gen !== scheduleImageClear.gen) return
  clearJob?.cancel()
  clearJob = null
  const job = schedule.scheduleJob(parsed.cron, () => {
    if (gen !== scheduleImageClear.gen) return // 已被后来的一次调用取代（防御性，cancel 正常已挡住）
    if (!yearMatches(parsed.year, new Date().getFullYear())) return
    const n = clearImages(game)
    logger.mark(`[${pluginName}] 定时清理图片缓存：清掉 ${n} 条，下次查询时重新生成`)
  })
  if (!job) {
    logger.warn(`[${pluginName}] 图片缓存定时清理的 cron 表达式无效：${raw}（转换后 ${parsed.cron}）`)
    return
  }
  clearJob = job
}
scheduleImageClear.gen = 0

/** 删掉不在目录里的条目的图片（excludeCategories 新屏蔽的分类、观测枢下架的条目）；返回删掉的文件夹数 */
export function pruneImages (game, keepIds) {
  return removeImages(game, id => !keepIds.has(id))
}

function removeEmptyDir (dir) {
  try {
    fs.rmdirSync(dir)
  } catch (err) {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(err.code)) logger.warn(`[${pluginName}] 清理空目录失败：${err.message}`)
  }
}

function removeImages (game, matches) {
  cleanLegacy(game)
  bumpEpoch(game)
  const root = cacheRoot(game)
  let n = 0
  for (const c of subDirs(root)) {
    if (!isOwnedDir(root, c)) continue
    sweepTemps(c)
    for (const d of subDirs(c)) {
      if (!isOwnedDir(root, d)) continue
      const id = readMeta(d)?.id
      if (id == null || !matches(String(id))) continue
      if (removeEntry(d)) n++
    }
    removeEmptyDir(c)
  }
  removeEmptyDir(root)
  return n
}

/** 清图片缓存：传 id 只清这个条目（食物连同它名下的特色料理），否则全部清空；返回清掉的文件夹数 */
export function clearImages (game, id) {
  return removeImages(game, key => id === undefined || key === String(id))
}
