# ObservationPivot-Plugin

Yunzai-Bot 原神图鉴插件。读取米游社观测枢数据，生成角色、武器、圣遗物、食物、敌人等图鉴卡片。

项目仅供学习交流使用，严禁用于任何商业用途和非法行为。

## 先看这里：
> 本插件由 AI 辅助编写，不保证所有 Yunzai 版本 100% 能用，遇到问题自己喂 AI 帮你解决。

## 注意

部分图源需要“[miao-plugin插件](https://github.com/yoimiya-kokomi/miao-plugin)”本地支持，如果没有那就从观测枢获取。

## 安装

推荐使用 Git 安装，方便后续升级。在 BOT 根目录打开终端，运行以下命令：

    git clone --depth=1 https://github.com/Small-JiaJia/ObservationPivot-Plugin.git plugins/ObservationPivot-Plugin

需要 Node.js 18 或更高版本。无需额外安装依赖。喵喵插件为可选项，安装后可补充部分角色、武器、圣遗物和材料图片。

## 常用指令

| 指令 | 用途 |
| --- | --- |
| `#绫华图鉴` / `#图鉴雾切` | 查询角色、武器等条目，支持别名和模糊匹配 |
| `护摩` / `#护摩` / `/护摩` | 直接查询允许的分类，未命中时交给其它插件 |
| `#火神专武` / `#胡桃专武` | 角色名或角色别名加「专武」，查询已知专武 |
| `#图鉴分类` | 查看当前收录的分类 |
| `#图鉴帮助` | 查看完整指令和配置状态 |
| `#图鉴更新` | 刷新观测枢目录和版本数据（主人） |
| `#更新图鉴` | 从 Git 远程更新插件并重启（主人） |
| `#图鉴清除缓存[名称]` | 清除全部或指定条目的详情与图片缓存（主人） |
| `#图鉴清除图片缓存[名称]` | 只清除全部或指定条目的图片缓存（主人） |

`#图鉴更新` 刷新游戏资料，`#更新图鉴` 更新插件代码。

## 配置与迁移

默认配置在 `config/default.yaml`。复制为 `config/config.yaml` 后，只填写需要覆盖的项；也可以使用锅巴面板修改。秘境默认不收录。

迁移时请手动复制自己的 `config/config.yaml`、`config/alias/` 和 `config/version/`。旧缓存目录 `data/Tomato-Plugin` 或 `data/obc-plugin` 会在首次启动时自动迁移。

## 本地测试

在已安装宿主依赖的 Yunzai 环境中，进入插件目录执行 `npm test`。测试使用 Node.js 24 的测试运行器，接口和截图由本地模拟，临时数据写入 `tests/.test-tmp/`。

## 致谢

- **原项目**
  - 本项目以 [Tomato-Plugin](https://github.com/Tomato-0914/Tomato-Plugin) 为基础进行二次修改，感谢原作者 [Tomato-0914](https://github.com/Tomato-0914) 提供项目基础。
- **图鉴模块**
  - 图鉴功能从个人维护的 [xiaoyao-cvs-plugin](https://github.com/Small-JiaJia/xiaoyao-cvs-plugin) 拆分并改造，因上游图鉴更新较慢而独立维护。
  - 该项目基于 [Ctrlcvs 的 xiaoyao-cvs-plugin](https://github.com/Ctrlcvs/xiaoyao-cvs-plugin)，并致谢二改作者 [qsyhh](https://gitee.com/qsyhh/xiaoyao-cvs-plugin)。
- **素材与数据**
  - 别名和本地素材参考 [miao-plugin](https://github.com/yoimiya-kokomi/miao-plugin)。版本数据来自 [genshin-db](https://github.com/theBowja/genshin-db)，游戏资料版权归米哈游所有。

### Ciallo～(∠・ω< )⌒☆
* 如果你觉得本插件还行，不妨请留下一个免费的star吧，你的支持是我们前进的最大动力
* 有新的想法可以在issue中提出来改进这个插件
* 严禁用于任何商业用途和非法行为
