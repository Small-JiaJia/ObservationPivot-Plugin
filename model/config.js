import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import YAML from 'yaml'

export const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// 运行标识和数据目录固定为发行名，旧插件文件夹在迁移期间也能使用新标识。
export const pluginName = 'ObservationPivot-Plugin'
export const dataRoot = path.join(process.cwd(), 'data', pluginName)

/** 插件文件夹改名后，迁移旧版缓存目录，避免重建详情与图片缓存 */
const LEGACY_DATA_DIRS = ['Tomato-Plugin', 'obc-plugin']
if (!fs.existsSync(dataRoot)) {
  for (const name of LEGACY_DATA_DIRS) {
    const legacyData = path.join(process.cwd(), 'data', name)
    if (legacyData === dataRoot || !fs.existsSync(legacyData)) continue
    try {
      fs.renameSync(legacyData, dataRoot)
      break
    } catch (err) {
      // 迁移失败不阻断启动（新目录会在首次写入时自动建），但必须留痕：
      // 表现为「旧缓存凭空消失、全部重新拉取」，不记日志的话根本猜不到原因
      // （常见于旧目录被其他进程占用，Windows 下 rename 会直接 EBUSY）
      console.warn(`[ObservationPivot] 旧数据目录迁移失败（跳过，将使用新目录）：${legacyData} → ${dataRoot}：${err.message}`)
    }
  }
}

const DEFAULT_FILE = path.join(pluginRoot, 'config', 'default.yaml')
const USER_FILE = path.join(pluginRoot, 'config', 'config.yaml')

let cached = null
let cachedSig = ''

export function mtime (file) {
  try {
    return fs.statSync(file).mtimeMs
  } catch {
    return 0
  }
}

export function readYaml (file) {
  if (!fs.existsSync(file)) return {}
  try {
    return YAML.parse(fs.readFileSync(file, 'utf8')) || {}
  } catch (err) {
    logger.error(`[${pluginName}] YAML 解析失败：${file}`)
    logger.error(err)
    return {}
  }
}

const isObj = v => v && typeof v === 'object' && !Array.isArray(v)

function merge (base, over) {
  const out = { ...base }
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = isObj(v) && isObj(base[k]) ? merge(base[k], v) : v
  }
  return out
}

/** 读取配置；文件有改动会自动重新加载 */
export function getConfig () {
  const sig = `${mtime(DEFAULT_FILE)}|${mtime(USER_FILE)}`
  if (cached && sig === cachedSig) return cached
  cached = merge(readYaml(DEFAULT_FILE), readYaml(USER_FILE))
  cachedSig = sig
  return cached
}

export function ensureDir (dir) {
  fs.mkdirSync(dir, { recursive: true })
  return dir
}
