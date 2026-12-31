/**
 * 缺前置判定：文件在 → 返回 `false`（node:test 的 `{ skip: false }` = 不跳过）；
 * 文件缺 → 返回跳过原因字符串。**不退出进程**——测试用 `--test-isolation=none`
 * 同进程运行，套件顶层若 `process.exit(0)` 会结束整轮。
 *
 * 用法：`test(name, { skip: prereqSkip("model/match.js") }, fn)`。
 * 注意不要返回 `null`：node:test 把 `{ skip: null }` 也当成跳过。
 */
import fs from 'node:fs'
import { mod } from './env.mjs'

export function prereqSkip (relPath, label = relPath) {
  return fs.existsSync(mod(relPath)) ? false : `缺少 ${label}`
}
