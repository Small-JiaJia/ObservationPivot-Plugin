/**
 * 路径与临时目录：所有套件只通过这里定位文件，不写盘符字面量。
 * 临时产物只写 tests/.test-tmp/（.gitignore 已忽略）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const helpersDir = path.dirname(fileURLToPath(import.meta.url))
const testDir = path.resolve(helpersDir, '..')

/** 插件根目录 */
export const pluginRoot = path.resolve(testDir, '..')
/** bot 根目录 */
export const appRoot = path.resolve(pluginRoot, '../..')
/** 临时产物目录 */
export const tmpDir = path.join(testDir, '.test-tmp')

/** 插件内文件绝对路径 */
export function mod (relPath) {
  return path.join(pluginRoot, relPath)
}

/** 动态 import 插件内模块 */
export function importMod (relPath) {
  return import(pathToFileURL(mod(relPath)).href)
}

/** 套件临时文件路径（按需创建目录） */
export function tmpFile (name) {
  fs.mkdirSync(tmpDir, { recursive: true })
  return path.join(tmpDir, name)
}

/** 本次套件专用的临时目录：每次重建，互不干扰 */
export function makeTempDir (name) {
  const dir = path.join(tmpDir, name)
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  return dir
}
