# dsh-airp 剧情生图功能设计方案

本文档记录 `dsh-airp` 原生剧情生图功能的完整架构设计。领域术语见根目录 [`GLOSSARY.md`](../GLOSSARY.md)。

---

## 1. 设计目标与核心原则

1. **正文零污染**：不向 `Candidate.text` 写入任何 `<tag>`、Base64、URL 或元数据，避免干扰主模型提示词、显示正则、EJS、Shadow DOM / iframe 渲染与 MVU 变量检查点。
2. **宿主全托管**：规划 LLM 调用、生图后端请求、并发闸门、限流冷却、WebSocket 步数进度与磁盘落盘全部运行在 Node 宿主（`src/host/images/`），无浏览器 CORS 限制，刷新或关闭页面不中断在途任务。
3. **统一工具契约**：前台模型、后台规划模型、手动触发共用同一套 `generate_image`（以及可选 `update_character_appearance`）工具体系，参数随目标生图渠道能力动态裁剪。
4. **单份存储、极简删除**：图片在 `<dshHome>/airp/generated-images/` 只存一份；聊天与分支仅保存 `imageId` 引用；磁盘文件只在图库手动删除，缺失引用自动隐藏并可随时重绘。
5. **零数据库迁移**：保持 SQLite `SCHEMA_VERSION = 6`，不破坏现有用户聊天库。

---

## 2. 总体架构与数据流

```mermaid
flowchart TB
  subgraph Triggers["触发入口（三选一互斥 + 手动常驻）"]
    FG["前台模式 foreground<br/>主对话挂载 generate_image"]
    BG["后台模式 background（默认）<br/>GenerationSettlement 结算钩子"]
    MAN["手动按钮（可附一次性指令）<br/>/ 卡片重绘 / 单槽 AI 重写"]
  end

  subgraph Host["Node 宿主 src/host/images/"]
    Planner["StreamingPlanner<br/>ctx.llm.stream（隔离 sessionId）<br/>流式边规划边提交"]
    CharLib["三层 Appearance Library<br/>+ 全局 Reference Image 库"]
    ToolSchema["动态 Tool Schema 构造器<br/>按渠道裁剪参数"]
    JobMgr["ImageJobManager<br/>Token 守卫 / NAI 每站闸门冷却<br/>ComfyUI WS 步数与精准取消"]
    Adapters["统一协议适配器层<br/>NAI 4.5/V5 · ComfyUI<br/>OpenAI Images · Gemini · Latent"]
    Creds["CredentialStore<br/>优先 ctx.credentials / 回退 0600 文件"]
    Gallery["GalleryStore<br/>generated-images/ + index.json<br/>缩略图 & ETag"]
  end

  subgraph Persist["持久化（SCHEMA_VERSION = 6）"]
    Extra["Candidate.extra<br/>airpImages[] / airpCharChanges"]
    Sess["SessionData.imageCharTags"]
    Cfg["image-settings.json"]
  end

  subgraph Client["React 客户端 src/client/images/"]
    Proj["NativeProjection.tsx<br/>交错输出 AssistantBlock(text / image)"]
    Slot["装饰 conversation.chat.message.images<br/>渲染增强 ImageSlotCard + Lightbox"]
    Panels["右栏：角色外貌 & 本局画廊<br/>主导航：全局图库 · 设置：剧情生图"]
  end

  FG -->|非阻塞受理| JobMgr
  BG --> Planner
  MAN --> Planner
  CharLib --> Planner
  ToolSchema --> FG
  ToolSchema --> Planner
  Planner -->|每张校验通过立刻挂载 pending| Extra
  Planner -->|逐张派发| JobMgr
  Creds --> Adapters
  JobMgr --> Adapters
  Adapters --> Gallery
  Gallery --> Extra
  Extra -->|HostNativeBridge.sync| Proj
  JobMgr -->|轻量 runtimeStatus 轮询| Slot
  Proj --> Slot
```

---

## 3. 正文绑定、锚点定位与渲染（增强 `ImageBlock`）

### 3.1 数据结构（存于 `Candidate.extra.airpImages`）

每条 `Candidate` 的 `extra.airpImages` 保存该候选的 **Illustration Slot** 数组：

```ts
export interface IllustrationSlot {
  id: string;
  anchorText: string;            // 锚点段落尾部片段（≤ 120 字）
  paragraphIndex: number;        // 0-based 非空段落序号
  prompt: string;                // 当前正面提示词（可编辑）
  negative?: string;             // 当前动态负面词（ComfyUI / OpenAI / Gemini）
  characters?: Array<{           // NAI 4.5/V5 原生多角色提示
    name: string;
    prompt: string;
  }>;
  status: 'pending' | 'ready' | 'error' | 'uncertain';
  error?: string;
  currentRenderId: string | null;
  renders: Array<{               // 最多保留 8 版历史（时间正序）
    renderId: string;            // 指向 GalleryStore 中的唯一 imageId
    promptHash: string;
    seed?: number;
    backend: ImageBackendKind;
    createdAt: number;
    mediaType?: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
    bytes?: number;             // 真实图片的字节数与尺寸，不用槽位占位数据伪造附件
    width?: number;
    height?: number;
  }>;
}
```

> 为控制 `SessionView` 传输体积，候选只携带槽位和真实图片的轻量引用；完整提示词配方只存 `GalleryStore` 索引，查看大图配方时按 `renderId` 懒加载。

### 3.2 段落锚点定位规则

- **后台规划 / 手动整楼配图**：宿主先对目标正文应用主会话的发送正则，再临时给每个非空物理段落末尾附加短编号 `⟦P1⟧`、`⟦P2⟧`…（不写库）。模型调用 `generate_image` 时传 `paragraph: "P2"`，宿主使用同一份处理后的正文映射 `paragraphIndex` 与该段末尾片段 `anchorText`，被正则移除的内容不参与编号。
- **前台模型调用 `generate_image`**：工具调用发生的瞬间，宿主自动取当前流式正文已写到的最新非空段落作为 `paragraphIndex` 与 `anchorText`，模型无需填写位置参数。
- **渲染匹配回退**：显示正文优先用 `anchorText` 匹配段落，支持内联 HTML 的可见文本；匹配不到时回退 `paragraphIndex`，越界才追加到消息末尾。混合 Markdown/HTML 与自定义正文包装仍按段落插图；锚点落在完整 HTML 容器、脚本或交互页内部时，在该完整块之后插图，不强拆 DOM，也不把其他段落的图片统一挪到全文末尾。

### 3.3 复用并增强 DSH `ImageBlock`

- 只有已有真实文件及其字节数、媒体类型、尺寸的结果才能投影为原生 `ImageBlock`。排队、失败和文件缺失是插图槽位的状态，使用 AIRP 的本地展示入口，不伪造 `ImageAttachmentRef`，也不把槽位 ID 冒充已存储附件。
- `dsh-airp` 装饰 DSH 的 `conversation.chat.message.images`（`single`, `scope: 'session'`）插槽：
  - 普通 DSH 附件原样透传给原生渲染器；
  - AIRP 图片经自管同源路由读取；槽位身份单独传给增强交互卡片 `ImageSlotCard`，不改变普通 DSH 附件的存储或读取方式：
    - 排队/采样进度条（ComfyUI 支持百分比）、429 退避提示、`uncertain` 防重扣费提示、取消按钮；
    - 失败或重绘中继续保留上一张可用图片；
    - 正文就绪态采用无边框纯净图片展示，桌面端悬停浮现紧凑图标条（历史版本翻页、重画、修改画面描述、移除），支持显示宽度上限（360 / 540 / 760px / 铺满）与默认收起；横图、竖图和方图均按原图比例完整显示，同时适应聊天宽度与视口高度（最高 75%），不裁剪、不拉伸；
    - 操作区注册为 `isMessageSwipeControl` 豁免区，避免误触消息左右滑动切候选；
    - 点击图片打开全屏暗色灯箱（`ImageLightbox`），支持左右切图、查看生成信息抽屉、下载原图、重画/改描述/移除及移动端手势缩放。

---

## 4. 触发机制与工具契约

### 4.1 自动配图模式（三选一互斥）

| 模式 | 行为 |
| --- | --- |
| `off` | 仅通过楼层「生成配图」按钮手动触发 |
| `background`（默认） | 主回复在 `GenerationSettlement.settleGeneration()` 结算提交后，后台异步启动独立规划模型 |
| `foreground` | 向主对话挂载 `generate_image` 工具（与可选 `update_character_appearance`），由前台剧情模型直接决定何时插图 |

手动楼层按钮在任何模式下均可用，并支持用户输入一句可选的**一次性指令**（如“画她推门那一幕的特写”）。

### 4.2 前台非阻塞受理

前台模型每条回复最多受理 **1 张配图**；该上限独立于后台／手动整楼配图的数量设置。调用 `generate_image` 时，宿主校验参数后**立即**创建 `pending` 槽位、投入后台生图队列并马上返回 `{ ok: true, slotId, status: 'queued' }`，主回复继续流式输出。

### 4.3 后台流式规划与 DSH 隔离

- 宿主通过 `ModelBridge.completeAuxiliary()` 调用 `ctx.llm.stream()`（默认跟随当前会话模型，也可在设置里选用 DSH 已配置的任意模型）。
- **强制隔离 `sessionId`**：传入独立前缀（如 `dsh-airp-image-planner:${sessionId}`），防止被 `src/host/bridge/native-bridge.ts` 注册的全局前置 `ctx.on('llm/stream')` 拦截器误判为前台对话轮次。
- **能力校验**：调用前通过 `ctx.llm.resolveModelInfo(provider, model)` 确认 `reasoningEffort` 受支持，不支持时静默回退默认。
- **前台故障隔离**：原生会话初始化只发布剧情投影，直接跳过配图工具的配置读取；实际剧情轮次按需读取生图设置。设置 JSON 或字段校验失败时，本轮省略配图工具与动态内容，正文继续；配图管理和手动规划仍显示配置错误。工具可用性只读设置，不读取生图凭据。
- **流式逐张受理**：规划模型每产出一个完整的 `generate_image` tool call，宿主验证参数、创建 `pending` 槽位并成功投入生图队列后，才增加 `submittedImageCount`。进度与结果显示已受理／已提交 `X/N` 张，不把仅生成提示词或创建失败的槽位计入配额，也不等待成图。
- **目标配额与多轮规划**：后台自动配图和手动整楼配图使用设置 `targetImageCount` 作为本楼目标。尚未达标时继续请求规划模型；普通文字、只有思考或仅更新角色外貌都不能正常完成规划。每轮请求阶段写入现有事件日志，记录轮次与已受理张数，不新增轮次设置。
- **达标即停**：成功受理第 `N = targetImageCount` 张时立即停止模型流，不再处理后续工具调用；已排队图片继续生成，不因规划达标而取消。
- **终止结果**：只有已受理张数达到目标才正常完成。用户取消、模型接口失败、输出截断及 8 轮耗尽仍未达标均作为非成功终止，保留实际已受理张数；不足目标不能显示“本楼无需配图”等空规划成功。空白目标正文仍不请求规划模型。
- **真实工具反馈**：每轮将工具调用与真实工具结果回传模型上下文，保留 provider 的工具调用签名（包括思考签名）。图片排队成功返回 `{ ok: true, slotId, status: 'queued', submittedImageCount, targetImageCount }`；外貌更新返回 `{ ok: true, applied, name }`，不增加图片计数。JSON 参数错误和 `invalid-request` 可以回传工具失败结果，让模型纠正；存储、网络等运行错误与取消直接终止，不作为参数错误重试。
- 多轮规划仅适用于后台／手动整楼任务；前台主会话、单图重写与参考图提取保持原有调用行为。

### 4.4 动态 `generate_image` Tool 参数（按当前生图渠道裁剪）

画幅尺寸 `size` 全部由用户在渠道/方案配置中指定，**不暴露给模型**。所有渠道的工具都只接收正面提示词，不接收 `negative`；额外负面词由用户通过全局负面前缀或单图提示词编辑提供，AI 重写与整楼重新规划保留已填写的单图负面词。

| 目标渠道 | `generate_image` 暴露参数 | 说明 |
| --- | --- | --- |
| **NovelAI 4.5 / V5** | `prompt`, `characters?: [{ name, prompt }]` | 单条 `prompt` 字符串（由提示词预设决定写 tag 还是混合自然语言）；多角色进原生 `char_captions`；不暴露 `negative` |
| **ComfyUI** | `prompt` | 正面提示词（含 tag/自然语言）；不暴露 `characters` |
| **OpenAI Images / Gemini** | `prompt` | 自然语言画面描述；不暴露 `characters` |
| **Latent 原生生图** | `prompt` | 仅文字生图；最多 2000 字符；不暴露 `characters` |

- **后台 / 手动模式**额外包含 `paragraph`（`"P1"`、`"P2"`…）；**前台模式**省略 `paragraph`。
- 角色外貌自动维护拆分为独立可选工具 **`update_character_appearance`**（`{ op: 'new' | 'set', name, fields }`），可独立建档或记录换装，但不计入图片受理数。外貌更新与配图的先后顺序由用户预设安排，不在工具说明中硬编码。

---

## 5. 提示词预设、角色外貌库与全局参考图库

### 5.1 统一使用 AIRP 预设库

生图提示词直接复用 AIRP 的 `Asset(kind='preset')`，在左侧「预设」中创建、导入、复制和编排，不再单独维护 `promptPresets[]`。角色卡、当前人设、世界书、聊天历史等上下文沿用 AIRP 预设的动态内容能力。
- 仅在开启剧情配图时，「添加提示词 → 剧情配图动态内容」提供「角色形象档案」专用槽位（`imageAppearances`），可自由排序、开关。目标剧情正文、单图重写、补充要求与运行约束改用普通预设条目，直接在条目正文中写变量和条件段；不再分别设置专用动态模板。
- NovelAI 生图方案、ComfyUI 工作流和在线渠道的 `promptPresetId` 保存 AIRP 预设资产 ID；新建配置默认为空，须明确选择生图专用预设，不自动绑定聊天预设。
- 后台、手动整楼配图与单图提示词重写仅加载「生图世界书」中勾选的世界书；不继承主会话全局、角色、人设、预设或当前会话绑定的其他世界书，未勾选时不加载世界书。历史消息、世界书与目标剧情正文使用主会话的发送正则，并沿用主会话预设正则与角色正则开关，不使用生图预设内的正则。前台配图由主会话模型直接调用工具，沿用主会话上下文。
- 「配图预设」页保留画风前后缀预设，并提供「打开预设库」入口；核心预设模块仅接收通用动态标记扩展，不依赖 `images/`。
- 「配图预设 → 生图动态内容模板」只保留角色形象档案的外层包裹模板和单条角色模板，可恢复默认并保存。外层用 `{{items}}` 放置逐角色内容；只有单条角色模板能使用 `{{name}}`、`{{aliases}}`、`{{locked}}`、`{{tags}}` 和 `{{fandom}}`、`{{sex}}`、`{{hair}}`、`{{eyes}}`、`{{skin}}`、`{{body}}`、`{{extra}}`、`{{outfit}}` 等外观字段，这些不是普通条目的全局变量。

#### 5.1.1 普通预设条目的生图变量

从「配图预设」的「打开预设库」进入现有预设编辑器，把正文说明、重写要求、补充要求和运行规则写成普通条目。生图任务按本次运行提供以下变量：

| 变量 | 后台／手动整楼配图 | 单图 AI 重写 | 前台配图 |
| --- | --- | --- | --- |
| `task` | `background-plan` | `rewrite-slot` | `foreground` |
| `backend` | 当前生图后端 | 当前生图后端 | 当前生图后端 |
| `targetImageCount` | 本楼目标张数 | `1` | `1` |
| `story` | 发送正则处理后的目标正文，带 `⟦P1⟧` 等段落编号 | 发送正则处理后的目标正文，不新增编号 | 空 |
| `rawStory` | 同一份发送正则处理后的正文，不含新增段落编号 | 与 `story` 相同 | 空 |
| `instruction` | 本次手动补充要求；未填为空 | 本次重写补充要求；未填为空 | 空 |
| `slot` / `prompt` / `negative` / `characters` | 空 | 当前单图的提示词信息 JSON／正面词／用户单图负面词／角色提示词 JSON | 空 |

`targetImageCount` 在后台／手动整楼任务中表示必须成功受理的目标张数；规划会多轮补齐，成功受理第 N 张即终止模型流，不等成图。前台每条回复仍最多受理 1 张，单图重写固定 1 张，这两类任务的变量值均为 `1`，不改为多轮。

`negative` 是用户已填写的单图负面词，供重写条目引用，不是模型的 `generate_image` 参数。`supportsCharacters`、`supportsNegative` 表示 `generate_image` 是否接受 `characters`、`negative` 参数，不表示用户能否设置负面词。

布尔条件 `isBackgroundPlan`、`isRewrite`、`isForeground` 按上表对应任务成立；`supportsCharacters` 在当前工具接受角色提示词时成立。当前所有后端的工具均不接收 `negative`，因此 `supportsNegative` 为 `false`。使用 `{{#条件}}…{{/条件}}` 在条件为真时保留内容，使用 `{{^条件}}…{{/条件}}` 在条件为假时保留内容；文本变量也可作为是否有内容的条件。

例如，在一个普通系统提示词条目中按任务组织上下文：

```text
当前任务：{{task}}；渠道：{{backend}}。
{{#isBackgroundPlan}}
本楼目标：成功受理 {{targetImageCount}} 张配图。
目标剧情正文（段落编号用于选择配图位置）：
{{story}}
{{/isBackgroundPlan}}
{{#isRewrite}}
目标剧情正文：{{story}}
当前画面描述：{{prompt}}
用户单图负面词：{{negative}}
{{/isRewrite}}
{{#instruction}}
本次补充要求：{{instruction}}
{{/instruction}}
{{^isForeground}}
按上述正文与本次要求组织画面描述。
{{/isForeground}}
```

普通条目未引用的正文、补充要求或运行规则不会自动注入，也不会自动补写缺失条目。角色形象档案仍需在预设中添加专用槽位；未添加、没有生效角色档案或模板留空时不注入。

### 5.2 三层角色外貌库（`Appearance Library`）

每个角色条目包含精简结构化字段（不维护冗余 `nl` 字段）：

```ts
export interface CharacterAppearanceFields {
  fandom?: string;   // 同人作品/角色身份 tag
  sex?: string;      // 1girl / 1boy 等
  hair?: string;     // 发色与发型
  eyes?: string;     // 瞳色
  skin?: string;     // 肤色
  body?: string;     // 体型
  extra?: string;    // 疤痕、眼镜、兽耳等标志特征
  outfit?: string;   // 当前服装（独立字段，换装不污染固定外貌）
}
```

三层真源与重放规则：
1. **全局冻结库**（`image-settings.json`）：跨会话通用（如玩家形象），仅手动维护或一键「提升为全局」。每个档案默认启用，可在全局形象库卡片、会话右侧边栏「配图形象」列表及编辑弹窗中直接通过开关启停；停用只保留档案供编辑，不向生图提示词提供外貌、不选择其参考图，也不锁定同名角色。启用时 AI 永不改写；锁定由宿主维护，默认发送文本以角色名、别名和当前形象资料展示。
2. **本会话基线**（`SessionData.imageCharTags`）：本局手动新建/修改/覆盖全局的条目，不随删楼消失，分支时继承；独立于全局档案开关，停用同名全局形象后仍可生效。会话右侧边栏「全局形象」分区列出全部全局档案（带「生效中 / 已停用 / 本局覆盖 / 本局已移除」状态标签与即时启停开关），并可展开查看详情或直接编辑。
3. **楼层增量**（`Candidate.extra.airpCharChanges`）：AI 通过 `update_character_appearance` 写入的 `new` / `set` 操作，按楼层物理顺序重放（染发前的图用旧发色，染发后的图用新发色），删楼/切候选自然失效，面板支持逐条回滚。

### 5.3 独立全局参考图库（`Reference Image Library`）

- 独立维护于 `<dshHome>/airp/image-references/<refId>.<ext>` + 索引，支持分组、命名与标签，不进设置 JSON。
- 任意角色外貌条目通过 `referenceImageIds: string[]` 自由引用多张参考图（同一角色卡内多角色、多造型均可灵活复用）。
- **出图消费模式**（`auto` / `text` / `reference`，默认 `auto`）：
  - `auto`：目标渠道支持参考图且出场角色绑定了参考图 → 直传给生图模型（OpenAI Images / Gemini / ComfyUI `LoadImage` 节点 / NAI 4.5 Vibe）；不支持或无图 → 自动回退文字外貌。
  - `text`：强制纯文字；`reference`：强制参考图，缺图在提交前明确报错。
- **看图反推文字外貌（可选辅助）**：
  - 用户在参考图库或角色编辑弹窗点击「看图反推」→ 宿主读取本地参考图字节，按需调 `ctx.attachments.saveImage()` 获取 `ImageAttachmentRef` → 通过 `ModelBridge.completeAuxiliary()` 发送 `{ type: 'image', attachment }` 给支持视觉的 DSH 模型 → 返回结构化 `{ fandom, sex, hair, eyes, skin, body, extra, outfit }` 回填进编辑草稿，由用户确认后保存。

---

## 6. 生图渠道矩阵、凭据与付费安全

### 6.1 统一协议适配器层（首批落地）

所有渠道实现统一接口 `ImageBackendAdapter`，提交前自动执行跨后端权重语法转换（`{tag}` / `1.2::tag::` ↔ `(tag:1.2)`）与 `dedupeTags` 语义去重：

1. **NovelAI 4.5 / V5**
   - 方案库（`plans[]`）：接入点引用 + 模型 + 采样参数 + 勾选 Vibe + 固定尺寸 + 绑定提示词预设。
   - 多接入点库（`endpoints[]`）：内置只读官方入口 + 第三方兼容站，每接入点独立并发上限（1–4）与独立闸门冷却。
   - 全局提示词前后缀预设（`promptPrefixPresets[]` + `activePromptPrefixPresetId`）：与全部后端共享，正向拼装顺序 `正面前缀 → 画面 prompt → 正面后缀（NAI 留空用模型默认 Quality Tags）`，负面拼装顺序 `用户负面前缀 → 模型默认负面词 → 用户手动填写的单图负面词`；V5 Full Medium 遵循官方锁参；4.5/V5 支持原生 `v4_prompt.char_captions`；V5 跳过 Vibe 但保留勾选。
   - 模型、采样方式与噪声调度采用官方选项下拉框，尺寸、步数与描述贴合程度保留数值输入。
2. **ComfyUI**
   - 工作流库（`workflows[]`）：每套独立 `mode: 'simple' | 'custom'`、固定尺寸与绑定提示词预设。
   - 简易模式直连 `GET /object_info` 拉取模型/LoRA/VAE/CLIP/采样器；自定义模式支持 `%prompt%` / `%negative_prompt%` / `%seed%` / `%width%` / `%height%` 占位符及 `LoadImage` 参考图节点。
   - 进度与取消：通过 `/ws?clientId=` 订阅实时采样步数百分比（代理不支持时自动降级 `/queue` + `/history` 轮询）；取消按状态分流——排队中发 `POST /queue { delete: [id] }`，运行中才发 `POST /interrupt { prompt_id }`。
3. **OpenAI Images / Gemini（含兼容中转与自定义 API 渠道）**
   - 支持 OpenAI Images（含 `quality` 档位）、Google Gemini 原生 `generateContent`、Gemini Chat 兼容中转；自定义渠道可自选上述任一协议 + Base URL / 模型 / 鉴权方式。
4. **Latent 原生生图**
   - 使用固定官方地址与手动创建的 designer API Key，独立配置画幅、8–12 步、采样器、调度器及提示词预设；`auto` 使用文字外貌，强制参考图模式明确报错。
   - 同一账号的多张图跨会话串行排队；提交前检查在线工作节点，远端任务每两秒续查进度。收到明确未受理的 `409 too_many_active` 时等待当前任务结束再提交；断网、超时或结果不明确时仍不自动重发。取消只操作对应任务；宿主关闭保留任务号，重启只读续查，不重复提交。
   - 生成作品保持私有；宿主使用相同密钥下载文档约定的 preview 图片，保存实际尺寸和采样配方，不把远端私有地址或密钥交给浏览器。

### 6.2 凭据与付费安全纪律

- **凭据存储**：优先写入 DSH 原生 `ctx.credentials`（`DSH_AIRP_IMAGE_*`），配置 JSON 仅存 `credentialRefs`；宿主无凭据服务时回退 `<dshHome>/airp/image-secrets.json`（`0600` 权限）。前端永不回显密钥，留空保存保留原值。
- **限流与防重复扣费**：
  - 仅明确 `429 / 503` 触发每接入点闸门冷却（默认 15s）+ 最小间隔（1500ms）+ 指数退避重试（最多 4 次，带抖动与 `Retry-After` 下界）；
  - **网络断开 / 请求超时**绝不自动重发付费请求，槽位标为 `uncertain`（若后端有平台任务号则支持只读续查，否则交由用户手动重试）；
  - `400 / 401 / 402` 立即报错不重试。
- **出站与错误安全**：所有错误经 `redact()` 剥离密钥（含 URL 编码/Base64 变体）、签名 URL 与本地路径；下载远程返回的图片 URL 时剥离认证头、设置 `redirect: 'error'`、校验 PNG/JPEG/WebP/GIF 魔数。生成图片的下载、解压与落盘不设文件体积上限；非成功 HTTP 响应仅读取前 64 KiB，保留状态码与脱敏错误详情。

---

## 7. 文件存储、HTTP 路由与模块边界

### 7.1 磁盘目录布局（`<dshHome>/airp/`）

```text
<dshHome>/airp/
  airp.sqlite                           # 保持 SCHEMA_VERSION = 6（零迁移）
  image-settings.json                   # 全局生图设置、渠道方案、提示词预设、全局角色库（原子写 + CAS）
  image-secrets.json                    # 0600，仅 ctx.credentials 不可用时的回退密钥文件
  image-tasks.json                       # 只读续查所需的远端任务号与本次配置快照，不保存密钥
  generated-images/
    index.json                          # 图库索引（renderId/characterId/meta/bytes/width/height/createdAt）
    <characterId>/<renderId>.<ext>      # 单份图片文件（0600）
  image-references/
    index.json                          # 全局参考图库索引（分组/标签/尺寸）
    <refId>.<ext>                       # 参考图文件
  image-vibes/
    <vibeId>.json / <vibeId>.thumb.jpg  # NAI Vibe 编码与缩略图
```

### 7.2 HTTP 与 RPC 接口

- **RPC（复用 `POST api/airp/rpc`）**：`image.getSettings`、`image.saveSettings`、`image.listAvailableModels`、`image.planMessage`、`image.generateSlot`、`image.rewriteSlotPrompt`、`image.cancelJob`、`image.runtimeStatus`（轻量轮询，页面隐藏自动暂停）、`image.getRenderMeta`、`image.listGallery`、`image.deleteGalleryRenders`、`image.listAppearances`、`image.saveAppearance`、`image.rollbackAppearance`、`image.listReferences`、`image.deleteReference`、`image.extractAppearanceFromReference`。
- **二进制端点（`src/host/bridge/routes.ts`）**：
  - `GET api/airp/generated-image?id=<renderId>[&thumbnail=256|384|512|768]`：PNG/JPEG/WebP/GIF 均支持缩略图，保持原始比例，不像角色封面一样裁成正方形；使用 `ETag` / 304 和缩略图 LRU。
  - `GET api/airp/image-asset?kind=reference|vibe-thumb&id=<id>`
  - `POST api/airp/image-upload`：流式上传参考图和预览图，32 MiB 限制，接受 PNG/JPEG/WebP/GIF。`.naiv4vibe` 文件互通属于第 4 阶段的可选扩展，不由此图片上传接口冒充支持。

### 7.3 模块划分（严格遵守 `scripts/check-boundaries.mjs`）

| 模块路径 | 职责 | 边界约束 |
| --- | --- | --- |
| `src/shared/images/` | DTO、校验器、权重转换、`dedupeTags`、角色三层重放纯函数、动态 Tool Schema 构造 | 零外部依赖，仅 import `src/shared/**` |
| `src/host/images/` | `service.ts`、`settings-store.ts`、`credential-store.ts`、`gallery-store.ts`、`reference-store.ts`、`job-manager.ts`、`planner.ts`、`backends/{nai,nai-rate-limit,comfyui,comfy-progress,comfy-templates,openai-images,gemini}.ts` | 不直接 import `node:sqlite` 或 `model-bridge.ts`（LLM 调用经 `src/index.ts` 回调注入） |
| `src/host/storage/storage.ts` | 新增 `updateCandidateImageExtra`、`updateSessionCharTags` | 唯一接触 `node:sqlite` 的文件 |
| `src/host/generation/model-bridge.ts` | 新增 `completeAuxiliary` 与 `listAvailableModels` | 唯一调用 `ctx.llm` 的新入口 |
| `src/host/generation/generation-settlement.ts` | 结算后触发非阻塞 `onCandidateSettled` 钩子 | 不阻塞主聊天结算 |
| `src/client/images/` | `image-controller.ts`、`ImageStudioPage.tsx`、`ImageSlotCard.tsx`、`ImageLightbox.tsx`、`PromptEditorModal.tsx`、`ImageSettingsPanel.tsx`、`ArtistPresetEditor.tsx`、`AppearancePanel.tsx`、`ReferenceLibraryPanel.tsx`、`ImageGalleryPage.tsx` | 插件设置仅保留模块总开关；生图配置复用 AIRP 预设库，「配图预设」页管理画风前后缀和角色形象模板并链接预设库；`src/client/index.tsx` 按模块开关注入角色形象档案动态槽位，`client/resources/` 不依赖 `images/`；遵循 React 18 + DSH primitives + `airp-` 样式规范 |

---

## 8. 分阶段实施路线

| 阶段 | 交付范围 | 核心验收 |
| --- | --- | --- |
| **Phase 1：底座 + 增强 `ImageBlock` + 全首批渠道** | `shared/images` 契约与纯函数；`settings/credential/gallery` 存储与二进制路由；`ImageJobManager` + NAI 4.5/V5 + ComfyUI（含 WS 进度与精准取消）+ OpenAI Images / Gemini 适配器；`NativeProjection.tsx` 交错块投影 + `conversation.chat.message.images` 装饰器 + `ImageSlotCard` / `ImageLightbox` / `PromptEditorModal` | 手动创建/触发槽位能流式显示进度、出图落盘、按段落锚点原位显示、最多 8 版历史翻页、缺失图优雅降级可重绘、切候选与分支互不串图、429 自动冷却且超时标 `uncertain` |
| **Phase 2：统一 `generate_image` 工具 + 流式规划 + 提示词预设** | `ModelBridge.completeAuxiliary`（隔离 `sessionId`）；`off / background / foreground` 三选一互斥；后台流式逐张提交规划器 + 前台非阻塞 `generate_image` 挂载 + 楼层手动按钮（含一次性指令）+ 单槽 AI 重写；多套可编辑「生图提示词预设」 | 前台调用不阻塞剧情流；后台首张图在规划未结束前即开画；按渠道动态裁剪工具参数；预设支持开关与拖拽排序 |
| **Phase 3：三层角色外貌库 + 全局参考图库 + 图库主视图** | `update_character_appearance` 工具与三层外貌库面板（全局冻结/会话基线/楼层增量回滚）；独立全局参考图库（分组/绑定/`auto|text|reference` 透传）+ 看图反推外貌；右栏「角色外貌 & 本局画廊」+ 主导航「全局图库」（手动删磁盘文件） | 同角色跨楼外貌稳定、换装不污染外貌；参考图按出场角色直传支持渠道；图库真删文件且不破聊天 |
| **Phase 4：进阶打磨（按需）** | NAI `.naiv4vibe` 导入导出与 Vibe 库；画师串预览图与内置画师串库；可选 PNG→JPEG 压缩落盘；`MessageFrame` iframe 公开生图桥接 | 大体积 Vibe 不进设置 JSON；iframe 脚本可安全调生图且不泄漏密钥 |
