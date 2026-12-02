/**
 * HTML 小工具：几个模块各自复制过一份，行为完全一致的才合并到这里。
 *
 * 注意 strip 有两种语义，别混：
 *   - strip()     去标签 + HTML 实体空格转空格 + **折叠连续空白**，适合「拿来做文本展示/匹配」
 *   - stripRaw()  只去标签，保留原始空白，适合「后续还要按换行/缩进解析」（如武器描述分段）
 * 之前 weapon.js 用的就是只去标签那版，直接换成 strip() 会把多行描述压成一行。
 */

/** HTML 转义：& < > " ' */
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

/** 去标签并折叠空白（展示 / 匹配用） */
export const strip = s => String(s ?? '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim()

/** 只去标签，保留原有空白与换行（还要继续解析的正文用） */
export const stripRaw = s => String(s ?? '').replace(/<[^>]+>/g, '')

/** 是否 http(s) 绝对地址 */
export const isUrl = s => typeof s === 'string' && /^https?:\/\//i.test(s.trim())
