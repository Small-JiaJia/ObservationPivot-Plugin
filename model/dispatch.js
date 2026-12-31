/**
 * 让行判断：扫宿主的插件注册表，看看这条消息会不会先被其它插件的业务规则接走
 * （例如 genshin 的「#原石」「#刻晴材料」等），命中就让本插件直接返回 false，把消息交出去。
 *
 * 与硬编码名单相比：
 *  - 不需要跟着别的插件更新维护屏蔽词；
 *  - 自动跳过 `^#.*$` 这类无业务关键字的通配兜底规则，免得整本图鉴被一个兜底规则静默关掉；
 *  - 自动跳过带权限要求的规则（除非当前用户是主人），避免让行后被权限提示拦死；
 *  - 结果按「会话 + 消息」缓存，规则扫描不落在每条消息的热路径上。
 */

import { getConfig } from './config.js'

/**
 * 内建屏蔽：这几类消息不管内容是什么都不该被图鉴接管，写死在代码里而不是只放配置文件，
 * 因为老用户的 config 里没有这些规则，升级后也读不到新加的默认项。
 *  - 面板：miao 的面板 / 面板变换指令（#丝柯克面板 换千织专武），常以 专武 / 套 结尾，会被后缀规则误捕
 *  - sl / napcat：协议端（NapCat / LLOneBot）自己的管理指令
 */
const BUILTIN_BLOCK = [/面板/, /^\s*#?sl\s*$/i, /napcat/i]

/** 消息是否命中内建屏蔽；命中时入口直接返回 false 放行给其它插件 */
export function isBlockedMessage (msg) {
  const text = String(msg ?? '')
  return !!text && BUILTIN_BLOCK.some(re => re.test(text))
}

const TTL = 60000
const MAX = 500
const resultCache = new Map()
const catchAllCache = new WeakMap()
const rulesCache = new WeakMap()
let loaderPromise = null

/** 只识别无业务关键字的通配分发器，如 ^#.*$、^[\s\S]+$ */
function isCatchAll (reg) {
  if (catchAllCache.has(reg)) return catchAllCache.get(reg)
  let source = String(reg.source || '').replace(/^\^/, '').replace(/\$$/, '')
  source = source.replace(/^(?:#|\[#\])(?:[?*+])?/, '')
  const plain = source.replace(/^\((?:\?:)?(.*)\)$/, '$1')
  const all = /^(?:\.|\[\\s\\S\]|\[\\S\\s\]|\[\^\\r\\n\]|\[\^\\n\]|\\S)(?:[+*]|\{[01],\d*\})\??$/.test(plain)
  catchAllCache.set(reg, all)
  return all
}

async function getLoader () {
  if (globalThis.loader?.priority) return globalThis.loader
  if (!loaderPromise) {
    loaderPromise = import('../../../lib/plugins/loader.js')
      .then(m => m?.default || null)
      .catch(() => null)
  }
  return loaderPromise
}

/** 宿主注册表里只有插件类，实例化一次拿到 rule 列表与插件名，并按类缓存 */
function metaOf (entry) {
  if (Array.isArray(entry?.plugin?.rule)) {
    return { rules: entry.plugin.rule, name: entry.plugin.name || '' }
  }
  const cls = entry?.class
  if (typeof cls !== 'function') return { rules: [], name: '' }
  if (!rulesCache.has(cls)) {
    let meta = { rules: [], name: '' }
    try {
      const inst = new cls()
      if (Array.isArray(inst?.rule)) {
        meta = {
          rules: inst.rule.map(r => ({ ...r, event: r.event || inst.event || 'message' })),
          name: String(inst.name || '')
        }
      }
    } catch (err) {
      // 实例化失败（缺少运行环境）时当作没有规则，不影响图鉴本身
    }
    rulesCache.set(cls, meta)
  }
  return rulesCache.get(cls)
}

/** 群配置里被禁用 / 未启用的插件不会处理消息，不该让它把图鉴的消息让走 */
function enabledInGroup (loader, e, name) {
  if (!name || typeof loader?.checkDisable !== 'function') return true
  try {
    return loader.checkDisable({ e, name }) !== false
  } catch {
    return true
  }
}

function matchesEvent (e, event) {
  const ev = String(event || 'message')
  if (ev === 'message' || ev === 'message.*') return true
  const parts = ev.split('.')
  if (parts[0] !== 'message') return false
  if (parts[1] && parts[1] !== '*' && e?.message_type && parts[1] !== e.message_type) return false
  if (parts[2] && parts[2] !== '*' && e?.sub_type && parts[2] !== e.sub_type) return false
  return true
}

function testRule (rule, e, msg) {
  if (!rule?.reg) return false
  if (rule.permission && !e?.isMaster) return false
  if (!matchesEvent(e, rule.event)) return false
  let reg
  try {
    reg = rule.reg instanceof RegExp ? rule.reg : new RegExp(rule.reg)
  } catch {
    return false
  }
  if (isCatchAll(reg)) return false
  // 全局/粘连正则的 lastIndex 会残留，测试前复制一个去掉 g/y 的
  const test = (reg.global || reg.sticky)
    ? new RegExp(reg.source, reg.flags.replace(/[gy]/g, ''))
    : reg
  test.lastIndex = 0
  const original = e?.original_msg ? String(e.original_msg) : ''
  return test.test(msg) || (!!original && original !== msg && test.test(original))
}

/** 当前消息是否被 yieldPlugins 里的其它插件业务规则命中；命中时应 return false 让行 */
export async function claimedByOthers (e, text) {
  const allow = (getConfig().yieldPlugins ?? ['genshin'])
    .map(x => String(x || '').trim().replace(/\\/g, '/'))
    .filter(Boolean)
  if (!allow.length) return false
  const msg = String(text ?? '')
  if (!msg) return false

  const session = e?.isGroup ? `g:${e.group_id}` : `p:${e?.user_id || e?.sender?.user_id || ''}`
  const key = JSON.stringify([session, !!e?.isMaster, msg, String(e?.original_msg ?? ''), e?.message_type, e?.sub_type, allow])
  const hit = resultCache.get(key)
  if (hit && Date.now() - hit.at < TTL) return hit.value

  let value = false
  try {
    const loader = await getLoader()
    const list = loader?.priority
    if (Array.isArray(list)) {
      for (const entry of list) {
        const pluginKey = String(entry?.key || '').replace(/\\/g, '/')
        if (/ObservationPivot|Tomato-Plugin|obc-plugin/i.test(pluginKey)) continue
        if (!allow.some(a => pluginKey === a || pluginKey.startsWith(`${a}/`))) continue
        const meta = metaOf(entry)
        if (!enabledInGroup(loader, e, meta.name)) continue
        for (const rule of meta.rules) {
          if (testRule(rule, e, msg)) {
            value = true
            break
          }
        }
        if (value) break
      }
    }
  } catch (err) {
    // 宿主接口变化时退回“不让行”，功能不中断，日志里留一条线索
    logger?.warn?.(`[ObservationPivot-Plugin] 让行判断失败：${err.message}`)
  }

  resultCache.set(key, { at: Date.now(), value })
  if (resultCache.size > MAX) resultCache.delete(resultCache.keys().next().value)
  return value
}

/** 测试/热重载用：清掉结果缓存 */
export function clearDispatchCache () {
  resultCache.clear()
  loaderPromise = null
}
