import template from 'art-template'

// 只替换宿主的量高和截图，实际模板和分页逻辑照常执行。
export const calls = []
export default {
  dealTpl: (_, data) => data.tplFile,
  browser: {
    newPage: async () => ({
      isClosed: () => false,
      setViewport: async () => {},
      setContent: async () => {},
      evaluate: async () => 1200
    })
  },
  render (_, data) {
    calls.push(data.saveId)
    return Buffer.from(template(data.tplFile, data))
  }
}
