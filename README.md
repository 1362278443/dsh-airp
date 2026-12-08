# dsh-airp

原生 DSH 单角色 AIRP 插件，支持便携角色卡、世界书、酒馆/SPreset 预设、正则、消息 HTML/EJS 渲染与统一变量系统（含原卡 MVU 兼容）。

## 参考项目

兼容层的上游参考与本地 checkout 说明见 `references/README.md`（本地目录，不随仓库发布）。

## 文档索引

- [预设与 SPreset 兼容说明](docs/spreset-compat.md)
- [消息渲染与独立状态栏说明](docs/message-rendering.md)
- [统一变量系统与 MVU API 说明](docs/variable-api.md)
- [剧情生图设计与工具约定](docs/image-generation-design.md)
- [项目授权与第三方许可说明](LICENSE)

## 会话快捷操作

点击聊天标题旁的「变量」，可直接编辑当前聊天、全局或历史回复的变量。在「对话／轨迹」一排打开「更多」，可分别打开「世界书记录」「发送记录」，或打开右栏的「预设」「世界书」「角色状态」。宿主没有显示视图栏时，使用标题右边的「AIRP 会话操作」。

在 DSH「设置 → AIRP → 全局人设」切换人设，所有新旧聊天的后续生成都会采用当前选择。

在任意已保存的用户消息、助手回复或开场白上点击「从这里分支」，会打开一个独立会话。主聊天区立即显示截至这条消息为止的历史，不必先发新消息，原会话不变。分支继承角色、会话世界书、回复候选和局部变量快照；全局变量仍共享，原生工具轨迹留在原会话。从用户消息分支后，可点击「继续回复」直接生成下一条助手回复。

发送和预览的警告分别收在「发送记录」的对应模式中，去重后按需展开，不在其他面板重复提示。

预设侧栏可切换全局预设、开关和拖动当前顺序方案中的可见提示词，隐藏条目可在完整编辑器中查看。世界书侧栏可管理本局挂载和书内条目开关；这里与完整管理页共用同一套显示排序。切换排序不会改动优先级或触发行为。编排与条目开关保存在共享资源草稿中，点击「保存」才会写入资源。

## 剧情配图

在「设置 → AIRP」打开「剧情配图」模块开关后，左侧导航会出现「剧情配图」管理中心，集中管理生图设置、配图预设、全局角色形象、参考图库与作品图库。支持 NovelAI、ComfyUI、OpenAI 兼容接口、Gemini 与 Latent 原生生图，模型不选择画面尺寸。前台模式每条回复最多受理 1 张配图，受理后继续输出正文，不等待出图；后台和手动整楼配图使用各自设置的数量上限。

NovelAI 生图方案的绘图模型、采样方式与噪声调度通过下拉框选择[官方选项](https://novelai.net/image)，SMEA 模式也可下拉选择；尺寸、步数等数值仍可自行填写。V5 Full 可选择 Medium / High 精力档位，Medium 固定采样方式与步数，V5 不显示噪声调度选项。「配图预设」中的提示词前后缀预设全局共享、适用于全部生图服务，可保存正面前缀、正面后缀（Quality Tags）与负面提示词并在「生图设置」中快捷切换；NovelAI 留空后缀时使用模型默认 Quality Tags，负面词会追加在模型默认负面词前（V5 Medium 锁定官方默认）。接口密钥不回显，留空保存保留原密钥，填写新密钥并保存即可替换。

Latent 在「生图设置 → 当前生图服务」选择，使用[手动创建的 API Key](https://latent.moe/dashboard/keys)及生图提示词预设。支持方图、竖图、横图、8–12 步、原生采样器与调度器；仅支持文字生图，提示词与负面词各最多 2000 字符。任务异步排队，可查看进度、取消及重启后续查；没有在线工作节点时不提交。作品在 Latent 保持私有，宿主携带密钥下载文档约定的 preview 图片，图库记录实际图片尺寸；密钥不回显，留空保存保留原值。

OpenAI 与 Gemini 共用「在线渠道」入口；添加渠道后，在「接口协议」中选择 OpenAI 生图、Gemini 原生或 Gemini 对话兼容接口，再配置地址、模型与密钥。切换协议或生图服务不会另建渠道库，已有渠道与密钥保持不变。

聊天正文中的配图默认以纯净无边框图片展示，聚焦画面本身；桌面端悬停显示快捷重画、修改描述与版本切换，点击图片可进入全屏暗色灯箱查看生成信息、下载原图或操作配图。对话右侧栏提供「配图形象」查看当前对话用于生图的换装与外观变化。

图片只保存一份，位于 DSH 数据目录下的 `airp/generated-images/`。会话和分支只引用图片；删除会话或从回复移除配图不会删除原图文件，只有在「作品图库」执行永久删除才回收磁盘空间。已清理的原图会自动收起并可重新生成；网络中断未确认结果时不会自动重发可能扣费的请求。

## 构建、测试与部署

```sh
# 边界检查 + TypeScript 声明校验 + 打包产物（lib/）
npm run build

# 全量单元测试与兼容层测试（npm test 会自动先执行 npm run build）
npm test
npm run test:compat

# 浏览器验收测试（需要 Playwright Chromium）
npm run test:rendering
npm run test:status-bar
npm run test:layout
node --import tsx tests/browser-message-history.mjs
node tests/browser-variable-manager.mjs
node tests/browser-character-variables.mjs
```

单独运行某个源码测试前需先 `npm run build`（worker 与变量 VM 依赖构建产物）：

```sh
npm run build
node --import tsx --test tests/variable-initialization.test.ts tests/sessions.test.ts
```

### 部署到本地 Web Profile

```sh
npm run deploy:web
```

自动构建、打包，用 `dsh plugin add` 装进 Web profile（并把包登记到 `dsh.profile.bundles`），校验安装文件后重启 DSH。端口就绪后直接请求 AIRP 的 `bootstrap` 接口，不需要登录 DSH Pocket；如果目标实例拒绝无凭据请求，仅在这次启动有一次性令牌时重试，否则报告「接口未校验」。适用于当前 Linux 环境（需要 Python 3、npm、pnpm 与已运行的 `dsh web`），默认使用 `~/.dsh`，地址取自 `DSH_WEB_URL` 或该进程的 `--port`（都缺省时为 `http://127.0.0.1:3080`），日志写入 `~/.dsh/logs/deploy-web.log`。`--offline` 让 pnpm 只走本地镜像，`--reset-airp-data` 在停机安装阶段一并重置 AIRP 数据。
部署命令应在普通终端中运行。会随任务结束而失去文件写入授权的执行沙箱不适合后台运行 DSH；从这种沙箱启动的宿主可能在后续创建资源库锁时返回 `ENOSYS`。

单独运行部署回归测试：`node --import tsx tests/deploy-web.test.ts`。测试使用临时目录、进程和本机回环 HTTP 服务，不需要启动或登录真实的 DSH，也不会修改实际的 Web profile。

### 重置旧 AIRP 数据

当前版本只读取 SQLite schema 6，不迁移旧数据库。Web 部署时若不保留旧聊天，执行 `npm run deploy:web -- --reset-airp-db`，会在停机后清除旧聊天数据库及其 SQLite 附属文件，启动时建立空库。这样不会带入旧聊天、候选、变量或请求记录，现有的 `settings.json` 和 `resources/` 不变。其他部署方式也可在关闭宿主后，对 AIRP 数据目录运行下方脚本并加 `--database-only`。

如果还需要清空全局设置和资源，停机后显式执行：

```sh
node scripts/reset-airp-test-data.mjs "$HOME/.dsh/airp"
```

仅删除指定目录下的 `settings.json`、`resources/`、`airp.sqlite*` 及 AIRP 锁文件，不触碰宿主日志、工作区与原生 DSH 记录。也可使用 `npm run deploy:web -- --reset-airp-data` 在停机安装阶段一并重置。
