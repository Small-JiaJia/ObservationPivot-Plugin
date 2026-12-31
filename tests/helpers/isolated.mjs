import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { mod, tmpDir } from './env.mjs'
import { installFrameworkStubs } from './framework.mjs'

// 独立模块实例和默认配置，避免碰到宿主缓存、用户覆盖项或其它套件的进程级状态。
export async function isolatedPlugin (t) {
  installFrameworkStubs()
  fs.mkdirSync(tmpDir, { recursive: true })
  const root = fs.mkdtempSync(path.join(tmpDir, 'bot-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const plugin = path.join(root, 'plugins', 'ObservationPivot-Plugin')
  for (const rel of ['model', 'apps', 'config/default.yaml', 'resources/alias', 'resources/html', 'scripts']) {
    fs.cpSync(mod(rel), path.join(plugin, rel), { recursive: true })
  }
  const load = rel => import(pathToFileURL(path.join(plugin, rel)).href)
  const cwd = process.cwd()
  try {
    process.chdir(root)
    const { getConfig, dataRoot } = await load('model/config.js')
    const cfg = getConfig()
    cfg.imageCacheCron = ''
    return { root, plugin, load, dataRoot, cfg }
  } finally {
    process.chdir(cwd)
  }
}
