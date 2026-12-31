/**
 * 回归套件公共设施（门面）。实现按职责拆分在 tests/helpers/：
 *
 * - env.mjs       路径与临时目录（pluginRoot / tmpDir / mod / importMod / makeTempDir）
 * - framework.mjs 框架全局桩（logger 等）
 * - prereq.mjs    缺前置判定（返回原因字符串，配合 test(..., { skip })；不退出进程）
 * - fixtures.mjs  共享样例数据（索引条目、别名表）
 */
export {
  pluginRoot,
  appRoot,
  tmpDir,
  mod,
  importMod,
  tmpFile,
  makeTempDir
} from './helpers/env.mjs'
export { installFrameworkStubs } from './helpers/framework.mjs'
export { prereqSkip } from './helpers/prereq.mjs'
export {
  sampleIndex,
  sampleWeaponIndex
} from './helpers/fixtures.mjs'
