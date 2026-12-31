import fs from 'node:fs'
import path from 'node:path'
import { getConfig, dataRoot, ensureDir, pluginName } from './config.js'
import { modulesToContents } from './wiki.js'
import { pruneImages } from './imageCache.js'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/**
 * ── 接口风控保护 ──────────────────────────────────────────────
 * 这个是米游社的公开接口，不是无限量的。插件里有两处会"批量"打它：
 *   1. prefetchDishes 首次抓上百条特色料理；
 *   2. 用户连发查询时的详情拉取。
 * 一旦被判定为爬虫，轻则 retcode 报错、重则 IP 进小黑屋（几小时到几天），
 * 而观测枢本身没给公开配额说明，所以这里按"宁可慢，不要被封"设计：
 *
 *   · throttleGate：批量请求每次发送前排队，相邻两次之间至少间隔 minGap
 *   · noteRateLimited：见到 429 / 限流 retcode 就翻倍拉大 minGap（自适应退避），
 *     并开启熔断窗口，期间所有请求直接失败，不再继续打
 *   · noteSuccess：连续成功后慢慢把 minGap 降回去，但不低于初始值
 *
 * 这些状态是进程级的（多个 ObcSource 共用），因为风控是按 IP 算的。
 */
const RATE_LIMIT_CODES = new Set([-4100, -5003, -5006, -110, 10101])
const BASE_GAP = 400          // 正常情况下的最小请求间隔（ms）
let minGap = BASE_GAP
let nextSlot = 0              // 下一个请求最早可以发出的时间戳
let okStreak = 0
let breakUntil = 0            // 熔断截止时间戳
let lastHit = 0               // 最近一次被限流的时间戳

/** 距熔断结束还有多久（ms），0 表示没在熔断 */
function breakerRemain () {
  const left = breakUntil - Date.now()
  return left > 0 ? left : 0
}

/** 是否刚刚被限流过（本次请求内判断，避免重试继续打） */
function rateLimitViolated () {
  return Date.now() - lastHit < 1200
}

/** 排队取下一个发送时隙：保证任意两次请求之间不小于 minGap */
async function throttleGate () {
  const now = Date.now()
  const at = Math.max(now, nextSlot)
  nextSlot = at + minGap
  const wait = at - now
  if (wait > 0) await sleep(wait)
}

/** 被限流：间隔翻倍 + 熔断冷却。连续触发会叠乘，最多翻到 8 倍；429 带 Retry-After 时尊重服务端给出的时间 */
function noteRateLimited (signal, message, retryAfterMs = 0) {
  const now = Date.now()
  lastHit = now
  minGap = Math.min(minGap * 2, BASE_GAP * 8)
  // 熔断时长也随触发次数拉长：第一次 1 分钟，之后 2 / 4 / 8 分钟封顶
  const prev = breakUntil > now ? breakUntil - now : 0
  const cool = Math.min(Math.max(60_000, prev * 2, Number(retryAfterMs) || 0), 10 * 60_000)
  breakUntil = now + cool
  okStreak = 0
  logger?.warn?.(`[${pluginName}] 观测枢接口触发限流（${signal}${message ? ' ' + message : ''}），` +
    `请求间隔调到 ${minGap}ms，暂停请求 ${Math.round(cool / 1000)} 秒。` +
    (retryAfterMs ? `（Retry-After ${Math.round(retryAfterMs / 1000)}s）` : '') +
    '如果是首次启动批量补全特色料理，过一会会自动继续')
}

/** 解析 Retry-After：秒数或 HTTP 日期，返回毫秒；解析不了返回 0 */
function parseRetryAfter (value) {
  if (!value) return 0
  const s = String(value).trim()
  if (/^\d+$/.test(s)) return Number(s) * 1000
  const t = Date.parse(s)
  return Number.isFinite(t) ? Math.max(0, t - Date.now()) : 0
}

/** 失败冷却时长（秒），目录/详情远程拉取失败后在这段时间内直接用上次成功的数据，不再反复打接口 */
function failCooldownMs () {
  const n = Number(getConfig().api?.failCooldown)
  return (Number.isFinite(n) && n >= 0 ? n : 60) * 1000
}

/** 一次成功：连续成功 20 次才把间隔降一档，慢慢回到基准值 */
function noteSuccess () {
  okStreak++
  if (okStreak >= 20 && minGap > BASE_GAP) {
    minGap = Math.max(BASE_GAP, Math.round(minGap / 2))
    okStreak = 0
  }
}
/** 详情缓存结构版本，解析结果的结构变了就加一，旧缓存会自动重新拉取 */
const DETAIL_VERSION = 4

/**
 * 目录条目的 ext 里带筛选标签，形如
 * {"c_25":{"filter":{"text":"[\"星级/五星\",\"元素/火\"]"}}}
 * 解析成 [{ k: '星级', v: '五星' }, ...]；格式不对就返回空数组，不影响查询
 */
function parseTags (ext) {
  let obj = ext
  if (typeof ext === 'string') {
    try { obj = JSON.parse(ext) } catch { return [] }
  }
  const out = []
  const seen = new Set()
  for (const val of Object.values(obj && typeof obj === 'object' ? obj : {})) {
    let list = val?.filter?.text
    if (typeof list === 'string') {
      try { list = JSON.parse(list) } catch { continue }
    }
    if (!Array.isArray(list)) continue
    for (const raw of list) {
      const [k, ...rest] = String(raw).split('/')
      const v = rest.join('/').trim()
      if (!v || seen.has(`${k}/${v}`)) continue
      seen.add(`${k}/${v}`)
      out.push({ k: k.trim(), v })
    }
  }
  return out
}

/** 条目所属的顶层分类（目录路径里「图鉴」下面那一级） */
const topCategory = trail => trail.filter(p => p !== '图鉴')[0]

/** 配置里屏蔽的分类（excludeCategories） */
const excludedSet = () => new Set((getConfig().excludeCategories || []).map(String))

/** 把目录树摊平成 [{ id, title, path, icon, tags }]；exclude 里的分类整棵子树直接跳过，不进目录 */
function buildIndex (roots, exclude = new Set()) {
  const out = []
  const seen = new Set()
  const walk = (nodes, trail) => {
    if (!Array.isArray(nodes)) return
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue
      const here = node.name ? [...trail, String(node.name)] : trail
      if (exclude.has(topCategory(here))) continue
      for (const item of Array.isArray(node.list) ? node.list : []) {
        const id = item?.content_id
        const title = typeof item?.title === 'string' ? item.title.trim() : ''
        if (!id || !title || seen.has(String(id))) continue
        seen.add(String(id))
        out.push({
          id: String(id),
          title,
          path: here,
          icon: typeof item.icon === 'string' ? item.icon : '',
          tags: parseTags(item.ext)
        })
      }
      walk(node.children, here)
    }
  }
  walk(roots, [])
  return out
}

/** 一个游戏的观测枢数据源（原神 = gs，后面加星铁只需要再 new 一个） */
export class ObcSource {
  constructor (key) {
    this.key = key
    this.dir = path.join(dataRoot, key)
    this.index = null
    this.indexAt = 0
    this.indexJob = null
    this.indexForceJob = null
    this.indexFail = null
    /** 进行中的详情请求：清理时移除任务，旧任务失去落盘资格。 */
    this.detailJobs = new Map()
    /** 详情拉取失败后的冷却：id → { at, err }，期间直接用旧缓存或快速报错，不反复打接口 */
    this.detailFail = new Map()
    this.onRefresh = null
    this.dishes = null
    this.dishJob = null
    this.filtered = null
  }

  get game () {
    const game = getConfig().games?.[this.key]
    if (!game) throw new Error(`配置里没有游戏 ${this.key}`)
    return game
  }

  /**
   * @param {string} url
   * @param {{bulk?: boolean}} [opts] bulk=批量抓取（后台预取），走严格节流；
   *   用户主动查询不带 bulk，只受熔断保护、不额外排队，免得查一次卡半天
   */
  async request (url, opts = {}) {
    const timeout = getConfig().api?.timeout || 15000
    const apiCfg = getConfig().api || {}
    const extraHeaders = apiCfg.headers && typeof apiCfg.headers === 'object' ? apiCfg.headers : {}
    const credKeys = Object.keys(extraHeaders).filter(k => /^(cookie|authorization)$/i.test(k))
    // 官方前端请求 /hoyowiki/ 时会带这个头，目前不带也放行，先照着带上防以后校验
    const baseHeaders = {
      'User-Agent': UA,
      Referer: 'https://baike.mihoyo.com/',
      Accept: 'application/json',
      ...Object.fromEntries(Object.entries(extraHeaders).filter(([k]) => !credKeys.includes(k))),
      ...(/\/hoyowiki\//.test(url) ? { 'x-rpc-wiki_app': 'genshin' } : {})
    }
    // 可选的登录凭据（api.cookie 或 headers 里的 Cookie/Authorization）；401/403 时自动去掉凭据降级为匿名重试一次
    const authHeaders = {
      ...(apiCfg.cookie ? { Cookie: String(apiCfg.cookie) } : {}),
      ...Object.fromEntries(credKeys.map(k => [k, extraHeaders[k]]))
    }
    const hasCredential = Object.keys(authHeaders).length > 0
    const headersWithAuth = () => ({ ...baseHeaders, ...authHeaders })
    // 熔断期内直接失败，不再往米游社打请求（宁可这一条查不到，也不把 IP 打死）。
    // 熔断对两类请求都生效 —— 已经被限流了，用户查询也不该继续打。
    const checkBreaker = () => {
      const wait = breakerRemain()
      if (wait > 0) throw new Error(`接口熔断中，${Math.ceil(wait / 1000)} 秒后再试`)
    }

    let lastErr
    let anonymous = !hasCredential
    for (let i = 0; i < 2; i++) {
      // 重试和匿名降级也是实际请求，等待时隙期间可能有其它请求触发熔断。
      checkBreaker()
      if (opts.bulk) {
        await throttleGate()
        checkBreaker()
      }
      try {
        const headers = anonymous ? baseHeaders : headersWithAuth()
        const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeout) })
        // 带凭据被拒（过期/失效/风控）时去掉凭据匿名再试一次，避免用户配了 cookie 后整条链路直接失效
        if ((res.status === 401 || res.status === 403) && !anonymous) {
          logger?.warn?.(`[${pluginName}] 观测枢接口返回 HTTP ${res.status}，去掉登录凭据后以匿名身份重试`)
          anonymous = true
          try { await res.body?.cancel?.() } catch { /* 忽略 */ }
          continue
        }
        // 429 是明确的"请求过多"；503 也可能是风控挡板，一并当限流处理，并尊重 Retry-After
        if (res.status === 429 || res.status === 503) {
          const retryAfter = parseRetryAfter(res.headers?.get?.('retry-after'))
          noteRateLimited(res.status, '', retryAfter)
          throw new Error(`HTTP ${res.status}（已触发接口限流）`)
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const json = await res.json()
        if (json?.retcode !== 0) {
          const err = Object.assign(new Error(`retcode=${json?.retcode} ${json?.message || ''}`.trim()), { retcode: json?.retcode })
          // -4100 / -5003 等是米游社常见的"访问频繁/被限制"，同样按限流对待
          if (RATE_LIMIT_CODES.has(json?.retcode)) noteRateLimited(json.retcode, json?.message)
          throw err
        }
        noteSuccess()
        return json.data
      } catch (err) {
        if (err.retcode !== undefined) throw err   // 业务错误（条目不存在等）不重试
        lastErr = err
        // 被限流时不要再补刀：退避后直接放弃本次，交给熔断器冷却
        if (rateLimitViolated()) break
        if (i === 0) await sleep(1000)
      }
    }
    throw lastErr
  }

  readCache (file, ttlSec) {
    try {
      const age = Date.now() - fs.statSync(file).mtimeMs
      return { data: JSON.parse(fs.readFileSync(file, 'utf8')), fresh: age < ttlSec * 1000 }
    } catch (err) {
      if (err.code !== 'ENOENT') logger.warn(`[${pluginName}] 读取缓存失败 ${file}：${err.message}`)
      return null
    }
  }

  writeCache (file, data) {
    ensureDir(path.dirname(file))
    const tmp = `${file}.tmp-${process.pid}`
    try {
      fs.writeFileSync(tmp, JSON.stringify(data))
      fs.renameSync(tmp, file)
    } catch (err) {
      // Windows 下目标文件被占用时 rename 可能失败：退回直接写，至少不丢这次更新
      try { fs.rmSync(tmp, { force: true }) } catch { /* 忽略 */ }
      try { fs.writeFileSync(file, JSON.stringify(data)) } catch { throw err }
    }
  }

  /**
   * 目录，完全不含 excludeCategories 里的分类：拉目录时整棵子树跳过，不写进目录缓存，也不拉详情、不出图，
   * #图鉴分类 里也不显示；新屏蔽某个分类时，它已有的详情缓存和图片缓存一并删掉。
   * 运行中（比如锅巴里）新加的屏蔽分类在内存里先过滤掉，立即生效；从列表里删掉的分类要发 #图鉴更新 重新拉目录才回来
   */
  async getIndex (force = false) {
    return this.withoutExcluded(await this.getRawIndex(force))
  }

  withoutExcluded (entries) {
    const set = excludedSet()
    const key = [...set].join('|')
    if (this.filtered?.src === entries && this.filtered.key === key) return this.filtered.out
    const out = set.size ? entries.filter(e => !set.has(topCategory(e.path || []))) : entries
    this.filtered = { src: entries, key, out }
    return out
  }

  /** 删掉目录里已经没有的条目的详情缓存和图片缓存（被屏蔽的分类、观测枢下架的条目） */
  prune (entries) {
    const keep = new Set(entries.map(e => String(e.id)))
    this.invalidateDetails(id => !keep.has(id))
    let n = 0
    const dir = path.join(this.dir, 'detail')
    try {
      for (const f of fs.readdirSync(dir)) {
        if (!/^\d+\.json$/.test(f) || keep.has(f.slice(0, -5))) continue
        fs.rmSync(path.join(dir, f), { force: true })
        n++
      }
    } catch (err) {
      // detail 目录还不存在是正常情况（从没查过任何词条）；其余错误（权限、占用）
      // 会让过期详情悄悄留着，占空间但不影响正确性，记一笔方便日后排查
      if (err.code !== 'ENOENT') logger?.warn?.(`[${pluginName}] 清理过期详情缓存失败：${err.message}`)
    }
    n += pruneImages(this.key, keep)
    if (n) logger.mark(`[${pluginName}] 已删除 ${n} 份不在目录里的详情/图片缓存（屏蔽的分类或已下架的条目）`)
  }

  /** 目录：内存 → 磁盘缓存 → 接口；接口挂了就用旧缓存/上次成功快照顶上，失败后冷却一段时间不再重试 */
  async getRawIndex (force = false) {
    const ttl = getConfig().api?.indexTTL ?? 21600
    if (!force && !this.indexFail && this.index && Date.now() - this.indexAt < ttl * 1000) return this.index
    // 刚失败过：冷却期内直接用内存里上次成功的目录，不再反复打接口
    if (!force && this.index && this.indexFail && Date.now() - this.indexFail.at < failCooldownMs()) return this.index
    if (!force && !this.index && this.indexFail && Date.now() - this.indexFail.at < failCooldownMs()) throw this.indexFail.err
    if (!this.indexJob) {
      this.indexJob = this.loadIndex(force, ttl).finally(() => { this.indexJob = null })
      return this.indexJob
    }
    // 已经有一个目录任务在跑。普通请求直接搭车没问题（要的就是同一份结果），
    // 但 force=true 必须真正重新拉一次 —— 以前这里不管 force 都返回同一个任务，
    // 于是「强制刷新」在并发场景下可能只是复用了别人发起的普通缓存读取，
    // 用户以为刷新了、其实拿到的是旧目录。
    if (!force) return this.indexJob
    // 多个并发的强制刷新共用一个后续任务，别各自再拉一遍
    if (this.indexForceJob) return this.indexForceJob
    const running = this.indexJob
    const forced = running.catch(() => {}).then(() => {
      if (this.indexForceJob) return this.indexForceJob
      const job = this.loadIndex(true, ttl).finally(() => { if (this.indexForceJob === job) this.indexForceJob = null })
      this.indexForceJob = job
      return job
    })
    return forced
  }

  async loadIndex (force, ttl) {
    const file = path.join(this.dir, 'index.json')
    const cache = this.readCache(file, ttl)
    if (cache?.data?.length) {
      // 旧的目录缓存里如果还有被屏蔽的分类（老版本存的，或者刚在配置里加了屏蔽），去掉后写回，并清掉它们的缓存
      const kept = this.withoutExcluded(cache.data)
      if (kept.length !== cache.data.length) {
        this.writeCache(file, kept)
        this.prune(kept)
        cache.data = kept
      }
    }
    if (!force && !this.indexFail && cache?.fresh && cache.data?.length) return this.setIndex(cache.data)
    try {
      const { base, appSn, channelId, name } = this.game
      const data = await this.request(`${base}/home/content/list?app_sn=${appSn}&channel_id=${channelId}`)
      const entries = buildIndex(data?.list, excludedSet())
      if (!entries.length) throw new Error('目录为空，接口结构可能变了')
      this.writeCache(file, entries)
      this.prune(entries)
      logger.mark(`[${pluginName}] ${name}目录已更新，共 ${entries.length} 条`)
      this.indexFail = null
      this.setIndex(entries)
      this.onRefresh?.(entries)
      return entries
    } catch (err) {
      // 兜底顺序：磁盘里上次成功的目录 → 内存里上次成功的目录；都没有才把错误抛给用户
      const fallback = cache?.data?.length ? cache.data : (this.index?.length ? this.index : null)
      this.indexFail = { at: Date.now(), err }
      if (!fallback) {
        logger?.warn?.(`[${pluginName}] ${this.game?.name || this.key}目录拉取失败且没有可用缓存：${err.message}`)
        throw err
      }
      logger.warn(`[${pluginName}] 目录拉取失败，先用上次成功的目录：${err.message}`)
      this.index = fallback
      // 手动强制刷新（#图鉴更新）要把失败明确报出来，不能假装更新成功
      if (force) throw err
      return this.index
    }
  }

  setIndex (entries) {
    this.index = entries
    this.indexAt = Date.now()
    return entries
  }

  /** 详情：磁盘缓存 → 接口（旧/新接口自动分流）；接口挂了就用旧缓存顶上，失败后冷却一段时间不重试 */
  async getDetail (id, force = false, opts = {}) {
    const ttl = getConfig().api?.detailTTL ?? 43200
    const file = path.join(this.dir, 'detail', `${id}.json`)
    const cache = this.readCache(file, ttl)
    if (!force && cache?.fresh && cache.data?.ver === DETAIL_VERSION) {
      opts.onCacheHit?.()
      return cache.data
    }

    // 刚拉取失败过：冷却期内有旧缓存发旧缓存，没有就直接报同一个错，避免每条查询都卡一次网络超时
    const failed = this.detailFail.get(String(id))
    if (!force && failed && Date.now() - failed.at < failCooldownMs()) {
      if (!opts.bulk && cache?.data) return cache.data
      throw failed.err
    }

    // 同一条目并发请求合并：多个群同时查神里绫华时，以前会各自打一次接口。
    // 常规查询不走 bulk 节流，几个并发就是几个瞬时请求，很容易在热门条目上形成尖峰。
    // 键里带上 force 和 bulk —— 强制刷新要拿新数据，不能搭普通请求的车。
    const key = `${id}:${force ? 1 : 0}:${opts.bulk ? 1 : 0}`
    const running = this.detailJobs.get(key)
    if (running) return running.promise

    const job = { id: String(id) }
    this.detailJobs.set(key, job)
    const current = () => this.detailJobs.get(key) === job
    job.promise = (async () => {
      try {
        const content = { ...await this.fetchDetail(id, opts), ver: DETAIL_VERSION }
        if (!current()) return content
        this.writeCache(file, content)
        this.detailFail.delete(String(id))
        return content
      } catch (err) {
        if (!current()) throw err
        this.detailFail.set(String(id), { at: Date.now(), err })
        if (this.detailFail.size > 1000) this.detailFail.delete(this.detailFail.keys().next().value)
        // 批量任务必须看见失败和熔断，不能把旧数据计作新抓成功。
        if (opts.bulk || !cache?.data) throw err
        logger.warn(`[${pluginName}] 详情 ${id} 拉取失败，先用本地缓存：${err.message}`)
        return cache.data
      }
    })().finally(() => { if (current()) this.detailJobs.delete(key) })
    return job.promise
  }

  /**
   * 观测枢内容有两套接口：hoyowiki 的 entry_page（新）和 blackboard 的 content/info（旧）。
   * id 大于等于 detailIdSplit 的条目先走新接口（默认 0，即全部先走新接口）；
   * 新接口报「内容不存在」或没有组件数据时换旧接口，旧接口报「内容不存在」时换新接口。
   */
  async fetchDetail (id, opts = {}) {
    const split = getConfig().api?.detailIdSplit ?? 0
    const missing = err => String(err?.message).includes('-2010')
    if (Number(id) < split) {
      try {
        return await this.getObsDetail(id, opts)
      } catch (err) {
        if (missing(err)) return this.getWikiDetail(id, opts)
        throw err
      }
    }
    let fresh
    try {
      fresh = await this.getWikiDetail(id, opts)
      if (fresh.widgets?.length) return fresh
    } catch (err) {
      if (!missing(err)) throw err
    }
    try {
      return await this.getObsDetail(id, opts)
    } catch (err) {
      if (fresh) return fresh
      throw err
    }
  }

  /** 接口原始返回（调试用，不做解析和缓存）：api 为 'new'（hoyowiki）或 'old'（blackboard） */
  async getRawDetail (id, api = 'new') {
    const { base, appSn } = this.game
    const newBase = this.game.newBase || 'https://act-api-takumi.mihoyo.com/hoyowiki/genshin/wapi'
    return api === 'new'
      ? this.request(`${newBase}/entry_page?app_sn=${appSn}&lang=zh-cn&entry_page_id=${encodeURIComponent(id)}`)
      : this.request(`${base}/content/info?app_sn=${appSn}&content_id=${encodeURIComponent(id)}`)
  }

  /** 旧版（blackboard）详情，返回的 data.content 已经是规范结构 */
  async getObsDetail (id, opts = {}) {
    const { base, appSn } = this.game
    const data = await this.request(`${base}/content/info?app_sn=${appSn}&content_id=${encodeURIComponent(id)}`, opts)
    if (!data?.content) throw new Error('详情为空')
    return data.content
  }

  /** 新版（hoyowiki）详情，解析后转成和旧版一样的规范结构 */
  async getWikiDetail (id, opts = {}) {
    const { appSn } = this.game
    const base = getConfig().games?.[this.key]?.newBase || 'https://act-api-takumi.mihoyo.com/hoyowiki/genshin/wapi'
    const data = await this.request(`${base}/entry_page?app_sn=${appSn}&lang=zh-cn&entry_page_id=${encodeURIComponent(id)}`, opts)
    if (!data?.page) throw new Error('词条为空')
    return modulesToContents(data.page)
  }

  /** 特色料理索引：料理名 → 所属食物条目 id，done 记录已经抓过的食物；持久化在 dishes.json */
  loadDishes () {
    if (!this.dishes) {
      const data = this.readCache(path.join(this.dir, 'dishes.json'), Infinity)?.data
      this.dishes = { done: new Set(data?.done || []), names: data?.names || {} }
    }
    return this.dishes
  }

  recordDishes (id, names) {
    const d = this.loadDishes()
    const done = new Set(d.done).add(String(id))
    const next = { ...d.names }
    for (const n of names) next[n] = String(id)
    this.writeCache(path.join(this.dir, 'dishes.json'), { done: [...done], names: next })
    this.dishes = { done, names: next }
  }

  /** 后台逐条抓取「会产出特色料理」且还没记录过的食物，补全特色料理索引 */
  prefetchDishes (index, namesOf) {
    if (this.dishJob) return this.dishJob
    const d = this.loadDishes()
    const todo = index.filter(e => e.path.includes('食物') && !d.done.has(e.id) &&
      e.tags.some(t => t.k === '是否产出特殊料理' && t.v === '是'))
    if (!todo.length) return Promise.resolve()
    logger.mark(`[${pluginName}] 开始补全特色料理索引，共 ${todo.length} 条`)
    this.dishJob = (async () => {
      let ok = 0
      // 这里打的是米游社官方接口，**没有实测过限流阈值**，所以宁可保守。
      // 真正的限速交给 request() 的 throttleGate（全局限速，bulk 请求串行排队，
      // 基准间隔 400ms ≈ 2.5 请求/秒，被限流后自动翻倍退避 + 熔断）。
      // 内层不再叠加 sleep —— 两层限流会互相累加，白白把首次补全拖回几分钟。
      // 并发 2 路只是让「等网络」和「等时隙」重叠，实际发送速率仍由 throttleGate 决定。
      const CONCURRENCY = 2
      let cursor = 0
      let halted = false
      const worker = async () => {
        while (cursor < todo.length && !halted) {
          const e = todo[cursor++]
          try {
            this.recordDishes(e.id, namesOf(await this.getDetail(e.id, false, { bulk: true })).filter(n => n !== e.title))
            ok++
          } catch (err) {
            // 熔断期间会连续失败，此时没必要每条都刷屏，降为 debug
            const quiet = isRateLimited(err)
            if (!quiet) logger.warn(`[${pluginName}] 特色料理索引跳过 ${e.title}：${err.message}`)
            // 熔断说明已经打到风控线上了，整轮预取直接停，等下次刷新索引再来
            if (quiet) { halted = true; return }
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length) }, worker))
      logger.mark(`[${pluginName}] 特色料理索引补全${halted ? '中断（接口限流，下次刷新索引时继续）' : '完成'}，成功 ${ok} 条`)
    })().finally(() => { this.dishJob = null })
    return this.dishJob
  }

  invalidateDetails (matches) {
    for (const [key, job] of this.detailJobs) if (matches(job.id)) this.detailJobs.delete(key)
    for (const id of this.detailFail.keys()) if (matches(id)) this.detailFail.delete(id)
  }

  /** 清除详情缓存：传 id 只清该条目，否则全部清空 */
  clearDetails (id) {
    this.invalidateDetails(key => id === undefined || key === String(id))
    const dir = path.join(this.dir, 'detail')
    try {
      const files = id === undefined ? fs.readdirSync(dir) : [`${id}.json`]
      for (const file of files) {
        if (/^\d+\.json$/.test(file)) fs.rmSync(path.join(dir, file), { force: true })
      }
    } catch (err) {
      if (err.code !== 'ENOENT') throw err
    }
  }
}

export function isRateLimited (err) {
  return breakerRemain() > 0 || /熔断中/.test(err?.message)
}
