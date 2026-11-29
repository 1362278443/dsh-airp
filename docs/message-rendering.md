# 通用消息渲染

AIRP 的开场、历史消息、用户正文和助手正文共用消息渲染入口。实现参考 Luker/SillyTavern、DSH Tavern、DSH SoulMojito、酒馆助手和提示词模板；不按角色卡名称或特有标签启用。

| 内容 | 渲染行为 |
| --- | --- |
| 普通 Markdown | 原生 DSH Markdown，保留代码复制等能力 |
| HTML/CSS 片段、折叠面板和混排正文 | DOMPurify 清理后进入消息独立 Shadow DOM，样式不会影响聊天界面；CSS 的 `html`、`body`、`:root` 映射到消息宿主 |
| 完整 HTML 文档及包含脚本的原始 HTML | 独立 sandbox iframe，支持页面脚本、外部资源、自动高度与宿主主题 |
| 完整 HTML 文档代码围栏 | 支持 `html`、`htm` 和无语言标记；三条以上反引号及波浪线围栏按 Markdown 语法识别 |
| 普通代码示例和未闭合流式页面 | 保持文字显示，完成后再运行页面 |

会话中的 iframe 默认透明，显示消息所在位置的 DSH 主题背景（包括渐变和玻璃效果），并同步该位置的文字颜色、字体及深浅模式。主题切换不会重载页面；角色卡显式设置的背景和文字样式仍然生效，宿主主题的 CSS 不会直接进入 iframe。

历史消息读取期间，只在被识别为交互页面的 HTML 块原位显示占位，不交给 DSH 的代码块渲染器；同一条消息中已取得的普通 Markdown 和独立代码块由 DSH 直接显示，无需等待 HTML。

正文页面绑定会话、消息、候选和片段。首次加载完整历史，卡片首段脚本即可同步读取。若文档已带当前快照，连接消息通道时不再重复发送；窗口尺寸、主题变化也不传整段历史。普通变量确认按实际结果差量更新当前绑定和历史缓存，不重启页面 JavaScript。修订不连续时重新读取快照，正文/元数据变化仍同步真实历史；切换候选会换用新页面。原生思维链、附件和消息操作继续使用 DSH 组件。

没有适用显示正则、正文或推理 EJS、世界书显示加载器的会话页，直接返回保存的正文和推理，不为显示启动兼容 worker，也不读取整段变量历史。规则配置无法解析时保留原有诊断。首屏响应之后才在空闲时启动或复用 worker 预热分词器，不发送模型请求，也不执行提示词预览。立即发送时，尚未开始的预热给正式作业让位，已开始的初始化会被复用。DSH 接受首句后，AIRP 显示“已发送，正在准备回复”；保留已展开的开场，直到对应正文出现。用户自己的输入只由 DSH 回显。

生成时按历史行的角色和深度判断提示词正则，只有适用规则才需要该行的独立变量环境。预算选择、最终校验和统计共用本次编译中相同分词输入的计数；不跨请求缓存提示词、模板结果或变量。多个交互页拿到同一份历史快照时，父页面只序列化一次；各页仍有独立的脚本、完整初始历史和同步 API。

重新生成会替换末尾助手候选，并隐藏这次回复关联的旧原生执行轮次，包括中断思考、工具调用与结果、运行提示和错误。新轮次开始时清空上一轮提示详情；结算、失败或刷新不会恢复已失效的旧执行节点，新轮次的内容和失败信息继续显示。用户输入、更早的对话和底层原生审计记录保留。

会话与全局变量的修订单独发布；尾部变动不再仅因总条数或修订变化重发未变的正文。成功结算已给出同一次生成、同一修订的完整视图时直接使用；断线、取消、失败或观察到更新的修订时仍会补读。

## 酒馆助手 HTML 渲染

运行消息 HTML 页面及显式配置的状态栏 HTML 页面内部的 JavaScript。原卡中启用的 MVU schema／变量事件脚本在宿主隔离 VM 中执行；不把整个 MVU 加载器或菜单脚本加载到聊天页面，不提供独立脚本按钮栏。其他酒馆助手独立脚本仅保留和导出。SPreset 请求处理、工具定义、工具参数格式化和输出处理由原生生成流程执行。

iframe 预装 jQuery、Lodash 和 Zod，并提供 `TavernHelper`、`SillyTavern.getContext()` 和常用全局函数：

- 楼层和原文：`getCurrentMessageId`、`getChatMessages`、`setChatMessages`。查询读取原始消息，而不是显示正则替换后的 HTML。
- 页面身份：保留 `getScriptId` 和兼容别名 `getCurrentScriptId`，返回页面绑定的消息 ID。Zod 暴露完整模块命名空间，支持 `z.object` 和 `z.z.ZodObject`。
- 变量：`getVariables`、`getAllVariables`、`replaceVariables`、`insertVariables`、`insertOrAssignVariables`、`updateVariablesWith`、`deleteVariable`。支持 chat、global、message、preset、character 作用域；message 读取对应候选检查点。写入返回 Promise，详见 [变量 API](variable-api.md)。
- 事件：`eventOn`、`eventOnce`、`eventEmit`、`eventRemoveListener`；消息发送、接收、编辑和候选切换按稳定消息身份分类。
- 资源：`getWorldbookNames`、`getWorldbook`、`getCharWorldbookNames`。
- 输入与生成：`getInputText`、`setInputText`、`generate({user_input})`，省略输入时读取当前输入草稿；生成使用 AIRP 的原生请求、消息结算和保存流程。`/send 文本` 填写输入框，`/trigger` 提交输入框。
- 原生变量：`airp.variables.get/update/replace/subscribe` 经统一服务查询、保存和订阅，业务 values 与可选 mvu 辅助状态分开；前端确认及订阅支持实际结果差量和修订恢复。
- MVU：原版 packet 读写和可变事件只在真实脚本接口边界投影；初始化、处理器、候选及检查点使用分层状态。原生规则和 MVU 规则仍按原顺序都执行。详情见 [变量 API](variable-api.md)。

读取同步使用数据副本，写入通过宿主 RPC 校验 revision。过期页面或已切换候选的请求会被拒绝；异步请求结束不会切回旧聊天。页面错误显示在正文错误详情中。

## 角色卡独立状态栏

角色卡编辑器的“状态栏”分区可编辑标题与 HTML。非空 HTML 启用状态栏，清空后关闭；配置随角色卡 JSON / PNG 导入导出保留。

角色卡作者也可在 V2 / V3 卡片的 `data.extensions` 中显式配置：

```json
{
  "dsh_airp": {
    "statusBar": {
      "title": "角色状态",
      "html": "<main><h2>角色状态</h2><p>当前位置：候机厅</p></main>"
    }
  }
}
```

从会话视图栏的「更多」或右栏指南打开「角色状态」。状态栏内容在右栏内滚动，首次打开时运行；隐藏后保留页面 JavaScript 状态，切换角色或会话时按新绑定展示。

HTML 支持完整文档、CSS / JavaScript 片段和外部资源，直接进入与消息共用的 sandbox iframe，不经过显示正则或 EJS。未指定字体的状态栏内容跟随 DSH 的界面字体，角色卡指定的字体不受影响。状态栏只读取此显式字段，不自动提取正文、正则或世界书中的面板，也不改写聊天正文。

有消息时状态栏绑定最新消息及其候选，消息或候选变化会重新加载页面，同一绑定的快照刷新保留页面状态。无消息时仍可渲染状态栏，同步读取聊天变量；需要消息身份的宿主 RPC 等待聊天中有消息后使用。

## EJS 和变量结算

EJS 在生成准备、消息接受和显示阶段进入兼容 worker。角色字段、预设提示词和被激活世界书采用同一模板环境，支持 `getvar`、`setvar`、`incvar`、`decvar`、`getwi`/`getWorldInfo` 等数据函数。显示先执行显示正则，再执行 EJS，并使用该候选的变量。

已选中世界书中的 `[RENDER:BEFORE]`、`[RENDER:AFTER]`、`@@render_before`、`@@render_after` 条目组成正文前后模板，按 order 和 UID 排序，不进入模型提示词。关闭条目不参与。显示模板只读，反复打开历史消息不会再次提交变量写入。

原生角色创建会话时采用明确初值或绑定来源的 `[InitialVariables]`；共存的 MVU 初值读取世界书 `[InitVar]` 和开场 `<initvar>`，只进入 `stat_data`，不移动原生根层字段。原始 MVU 脚本继续在原来源执行，角色规则面板只编辑原生规则。EJS／宏及变量工具经过统一权限、Zod 和完整 JSON Schema 校验。更新命令在最终结算应用一次，提交前事件修正随候选保存；已有冻结会话不因修改卡片而重新初始化。详见 [变量说明](variable-api.md)。

## 当前兼容边界

EJS 正文采用同步、纯数据环境，不支持模板 `await`、文件 include 或酒馆 DOM；`getwi` 返回原始条目内容，不递归执行条目模板。原生附加规则保持同步；原卡 MVU 模块支持异步 import、顶层 await 和 ready 注册，模块在每次隔离求值中重新加载。页面 `registerVariableSchema` 只注册显示结构，不替换宿主冻结的验证规则。

页面在独立 origin 的 sandbox 中运行，无法直接访问酒馆父页面 DOM、宿主 storage 或插件内部对象；远程模块需满足浏览器 CORS 要求。`generate` 使用用户输入生成并保存消息，`generateRaw` 会明确拒绝尚未接入的独立 raw prompt 请求；未提供任意生成注入、完整斜杠命令系统和世界书编辑 API。引用这些额外接口的扩展仍需单独适配。

## 验证

```sh
npm test
npm run test:compat
npm run test:rendering
npm run test:status-bar
```

浏览器测试需要 Playwright Chromium，可通过 `npx playwright install chromium` 安装。验收覆盖真实 iframe 脚本、原文查询、候选变量、CSS 隔离、自动高度、刷新保留页面状态和候选替换。原生正文组合另有组件测试及安装版 DSH 工厂契约检查；这些检查不等同于已安装插件后的在线会话验收。

右侧栏角色状态另有手机浏览器验收，覆盖显式启用、无消息渲染、字体继承、CSS 隔离、内容滚动、隐藏后保留状态、快照更新、会话 / 角色切换和配置编辑。
