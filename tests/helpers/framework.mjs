/**
 * 框架全局桩：模型里直接使用全局 `logger`（如 `logger?.info` / `logger.warn`），
 * 脱离 Yunzai 运行时需要先补一个最小实现。只补不覆盖（宿主已有 logger 时保留）。
 */
export function installFrameworkStubs () {
  globalThis.logger ??= {
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    mark: () => {}
  }
  globalThis.segment ??= {
    image: (file) => ({ type: 'image', file })
  }
}
