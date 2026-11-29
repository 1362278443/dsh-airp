# 浏览器变量 API

状态栏、消息 HTML、模板 EJS 与 SPreset 脚本（工具定义、请求处理、格式化、输出预处理及编辑器样例）共用同一套原生 `airp.variables`、酒馆助手与 `Mvu` 变量绑定接口。浏览器页面通过消息桥接入 AIRP 统一变量服务，页面启动前加载完整消息历史，普通快照刷新保留页面 JavaScript 状态；宿主模板与 SPreset 脚本在隔离 VM 中对当前执行工作状态与暂存资源写操作求值，并在生成准备或结算事务中落盘，预览与样例保持隔离。

## 定义、初始化与规则

原生角色变量配置位于角色卡 `data.extensions.dsh_airp.state`：`{ formatVersion: 1, schema, initialValues?, rulesSource? }`。开场关联 `data.extensions.dsh_airp.openings` 按 `first_mes` 与 `alternate_greetings` 顺序保存 `{ id, initialOverrides? }`。省略覆盖继承角色初值，显式 `{}` 表示空覆盖；复制、排序、删除开场使用稳定 ID，正文及关联一起保存。导入 MVU 卡不要求补写这套变量定义，直接读取原卡来源。

原生 JSON Schema 采用 2020-12，顶层为封闭对象。基础编辑器支持类型（及 null）、properties、required、additionalProperties、items、enum、数值上下限、字符串／数组／对象数量限制、title、description、readOnly；范围选项按字段类型显示，枚举独立且可选。不支持 `$ref`、条件或组合 schema，遇到不支持关键字会报错。Ajv 不强制转换类型、不补默认值、不删除额外字段；普通无变量角色使用空封闭定义与空值。共存时补入独立 `stat_data` 命名空间；辅助状态不属于业务 schema，不再根据辅助字段名字放宽校验，业务字段即使同名也保留其原生约束。

原生角色初值优先采用明确的 `initialValues`（包括 `{}`），否则从当前绑定来源解析 `[InitialVariables]`。MVU 世界书／开场初值进入 `stat_data`，原生 `initialValues` 保持原来的根层路径；不同作用域的同名字段互不覆盖，不把原生字段整体包装进 `stat_data`。会话创建时校验所有开场并冻结定义、已解析来源、覆盖、开场 ID、规则源码及求值时间／随机 stamp。初始化不受模型只读限制；开场候选只保存最终剧情值。没有候选时用冻结来源重新求值，不读取后来修改的角色或世界书。

变量页只有一棵可搜索、折叠的窄导航树，同时保留未设置初值的原生声明；原生对象行尾加号直接建立唯一 field_N 声明、选中并聚焦右侧字段名。右侧只编辑当前字段初值、定义、适用的范围和可选枚举，不生成第二值树。路径复制复用未变分支；结构、共享数组模板、类型或来源变化会扩大更新范围。完整路径绑定定义；数组/额外字段模板通过详情访问。删除/改名同步更新自有定义和初值，继承值不会复制成卡片覆盖。MVU stat_data 和其他来源字段的定义/初值只读，混合来源父节点不能间接覆盖、移动或删除来源子树。“模型只读”与初值所有权独立。来源入口编辑原世界书，CAS 保存后刷新预览，草稿和冻结会话不变。宽屏左窄右宽，窄屏切换全宽列表/详情；角色保存后留在当前面板并采用确认的新资源身份和绑定。

初始化输入快照缓存在本次角色编辑器内，切换分区或规则页不会卸载变量工作区、取消同输入的加载或重新请求。草稿变化采用保守失效；窗口重新获得焦点时检查世界书／预设／人设资源、设置和全局变量修订，必要时重新解析，也可手动“刷新来源”。关闭编辑器释放快照与请求。缓存不持久化、不代替实际初始化或校验；开场预览和保存校验仍执行真实求值，结果不与初始化输入混用。原生规则页只保留代码编辑器，不提供独立规则测试按钮或测试 RPC；正式保存、初始化及变量更新中的规则执行和校验不变。

内部状态统一为 VariableRuntimeState：`{ values, mvu? }`。values 只包含原生根字段和 stat_data 业务值；MVU 的 schema、display_data、delta_data、initialized_lorebooks 在独立元数据中。初始化、worker、候选、请求检查点和原生接口直接使用新状态，没有平铺 packet 或旧格式回退。真实原卡酒馆/MVU API 与事件回调边界保留其规定的 packet 视图；回调修改再按所有权归入业务或元数据。原生同名字段不再因辅助字段名被隐藏或删除。

统一定义描述按 properties.stat_data.properties 等路径定位 MVU 字段，仅用于展示和来源权限绑定。可确认的 Core type/properties/elementType 转成原生风格字段结构，必填与模板/扩展行为保留原规则含义；未知部分按业务值推导。不提取或执行 Zod 定义来填充界面，不把初始化的 Core 形态数据冒充 Zod 约束。必要的推导或原规则说明只在选中详情出现，转换/推导结果不写回角色卡也不成为新校验器。

原生规则与 MVU 注册规则共用作用域 Zod 执行接口，分别处理完整业务值或 stat_data；真实原卡整份 packet 注册只在其脚本接口边界投影。保留单次原生同步注册、MVU 工厂、宽松对象、模块/事件生命周期、克隆与诊断语义。MVU 和原生规则都执行，会话写入仍经 VariableService 的权限、修订、原规则/校验和统一保存，不因为显示定义转换额外校验。

规则源码必须恰好注册一次同步规则：

```js
registerVariableRules(z.object({ hp: z.number(), maxHp: z.number() })
  .transform(value => ({ ...value, hp: Math.min(value.hp, value.maxHp) })));
// MVU 角色也可以使用 registerMvuSchema(z.object(...))，作用于真实 stat_data。
```

每项操作先检查路径、操作和宿主绑定的权限，再执行同步 Zod `parse` 与整份 JSON Schema 校验。规则变换可以覆盖用户手动值；单项失败回滚该项，前面成功项保留。异步规则不支持；未注册、重复注册、源码异常与校验失败会报告对应阶段与位置。规则 VM 只提供真实 Zod（jitless）、注册函数及 JSON／计算所需 JS 内建能力，没有文件、网络、宿主资源或变量写入句柄。

更新请求按路径提交。编辑器草稿采用路径复制，变量树与定义复用未变节点；Core 在结构未变时复用 schema，结构/类型/模板/回调变化扩大失效范围。任意 Zod 仍处理隔离的完整目标，原生 JSON Schema 完整校验确认结果。差量由实际前后状态生成，包括规则派生值及元数据，不直接转发提交操作。候选独立存储，业务写入只更新目标 state_json；请求静态数据与可变检查点分别保存。角色资源仍在保存时原子重写对应 JSON 文件，不逐字落盘。

模板与规则 VM 在作者代码之前固定 JSON／树运算使用的内建函数、原型、迭代器和相关全局绑定；不支持替换这些内建表面。普通 JSON 数据、模板 `cache` 与运行期 `initial` 对象仍可按其接口修改。EJS／宏使用同一完整校验核心，显示求值不保存变量，正文中的旧 MVU 命令也不走近似写入路径。

## 原卡 MVU 兼容

从原卡的 `tavern_helper` 脚本、世界书 `[InitVar]` 标记或开场 `<initvar>` 块识别 MVU；不要求条目标题等于 `[InitialVariables]`。`[InitVar]` 匹配 comment 中的标记，关闭条目仍作为初始化来源，支持 YAML、JSON5 和修复后的 JSON。同一世界书深层覆盖、数组整体替换；不同世界书保留先载入的已有顶层键。开场 `<initvar>` 替换专属世界书初值，再合入其他来源；不同开场冻结独立候选值，初始化事件收到原开场索引。

启用的原始 schema／变量事件脚本按模块执行，保留顶层 await、异步 import、ready 注册、真实 Zod preprocess/coerce/transform/prefault 与 schema factory。支持 VM 内的 Zod、Lodash 和已适配的 `mvu_zod.js` 模块；其他模块明确报错，不在宿主联网加载。MVU 规则保留原来源，不在角色变量面板展示或搬动；规则页只编辑原生 `rulesSource`。运行仍按 MVU 处理、原生规则、原生 JSON Schema 的既有顺序执行，校验失败会报告而非忽略另一套规则。

助手输出结算扫描 `UpdateVariable` 中的 `_.set/add/insert/delete/assign/move`，以及 `JSONPatch`／`JSON_Patch`。保留两／三参数 set、顺序、转义路径、旧值描述数组及 `$meta` 结构约束。每条命令校验后才进入下一条；失败项回滚，成功前缀保留。流式输出只在最终结算扫描整段，不重复应用分块命令。模型不能直接写 underscore 只读字段；作者规则可生成派生值。

`Mvu.events` 提供 `VARIABLE_INITIALIZED`、`VARIABLE_UPDATE_STARTED`、`COMMAND_PARSED`、`SINGLE_VARIABLE_UPDATED`、`VARIABLE_UPDATE_ENDED`、`BEFORE_MESSAGE_UPDATE` 及相应 Zod 阶段。`Mvu.parseMessage(text, oldData)` 返回独立 packet，不保存；逐条等待可变回调，回调修改参与后续命令。生产助手接受在变量变化后派发可变 `{ variables, message_content }` 提交前事件，正文与变量修正一起保存。提示词阶段增量载入世界书只做载入校验，不再次触发开场初始化。

原卡 packet 只在真实脚本 API 和可变回调边界存在。内部的 stat_data 在 values 中，schema/display/delta/载入标记在 mvu 中；Core 与 Zod 模式由实际注册和执行上下文决定，不以哨兵字符串或 stat_data.$internal 作为内部状态。候选与检查点是唯一剧情来源，没有第二套 Core 存储。隔离 VM 和一次性受监督子进程继续提供固定阶段 microtask drain、Promise 审计、超时及无文件/网络/宿主写入句柄的执行边界。


## 运行与持久化

助手候选保存正文、来源及最终 `stateAfter: { values, mvu? }`，SQLite 中每个候选有独立记录。当前有效值来自最近已选助手候选，末尾用户消息不改变来源。变量更新只写目标候选状态，不序列化兄弟候选或重写其正文；只有末尾助手能切换候选，删除末尾回复会删除其全部候选并保留用户消息。历史编辑只改变指定候选。

普通完成、取消、失败和中断均保存已经接受的正文与成功变量修改；没有成果不创建候选。原生多步骤共享一次 AIRP 请求，工具结果在成功项检查点保存后确认，`finish_turn` 交由 DSH 结束轮次，无工具调用也可自动结束。重启从持久请求检查点与匹配的原生输入／轮次结算，不重新执行已成功规则、宏、变量操作或模型请求。

资源持久化只用资源工作文件；消息、全局变量及请求结算使用同步 SQLite 事务。消息分页默认 50 条，当前变量查询和提示词历史不受浏览器已加载页限制。新格式采用显式一次性旧 AIRP 数据重置；范围及命令见 [README](../README.md)，正常启动保留新会话和全局变量，原生 DSH 日志保留。

## 支持范围

| API／能力 | 支持情况 |
| --- | --- |
| `airp.variables.get/update/replace/subscribe` | 支持全局、当前会话、明确消息候选；读取返回来源和修订，写入返回确认值与成功／失败项 |
| `getVariables`、`getAllVariables` | 同步读取宿主快照的深层副本；保留真实变量树 |
| `replaceVariables` | 异步整份替换；返回 `Promise<void>` |
| `updateVariablesWith` | 等待同步或异步回调，再保存；返回 `Promise<变量对象>`，对象是经过规则／校验的确认值 |
| `insertOrAssignVariables` | 递归合并对象，数组整体替换；返回确认对象的 Promise |
| `insertVariables` | 递归补充缺失字段，保留既有值和数组；返回确认对象的 Promise |
| `deleteVariable` | 删除嵌套路径，数组删除会压紧；返回 `Promise<{ variables, delete_occurred }>`；不存在的路径按酒馆 `unset` 语义也返回 `true` |
| 酒馆 `chat`（及 `local`）、`global`、`message` | 映射至当前有效候选、独立全局、指定消息候选 |
| 酒馆 `preset`、`character` | 对绑定资源的 `extensions.tavern_helper.variables` 字典读写；角色位置为角色卡 `data.extensions.tavern_helper.variables` |
| 酒馆 `script`、`extension` | 明确不支持，调用报错 |
| `Mvu.getMvuData`、`Mvu.replaceMvuData` | 同步副本读取与异步整份替换，默认 `chat`，采用相同目标选项；替换返回 `Promise<void>` |
| `Mvu.getCurrentMvuData`、`Mvu.replaceCurrentMvuData` | 对当前 iframe 消息候选的对应读写别名 |
| 原生规则页 `registerMvuSchema` | 支持：在角色规则源码中注册作用于实际 `stat_data` 的同步 Zod 规则 |
| `Mvu.parseMessage`、自动正文命令解析／结算扫描 | 支持；parseMessage 只返回副本，生产结算通过原生候选保存 |
| MVU 初始化／更新事件、Core schema 元数据及辅助字段 | 支持原始事件阶段、可变回调和 JSON packet 协调 |
| iframe `registerVariableSchema` | 支持 chat/global/message 的显示结构注册；不会替换已冻结的宿主规则或触发显示写回 |

`TavernHelper` 同时提供上述酒馆变量函数。`getAllVariables()` 按全局、角色字典、会话、历史已选助手消息字典的顺序浅层覆盖；预设字典单独读取。MVU 卡自动采用原始 `stat_data` packet；普通原生角色不会自动增加 `stat_data`。

## 原生入口

```js
const target = { type: 'session' };
const read = await airp.variables.get({
  target,
  paths: ['stat_data.角色.好感度', 'stat_data.不存在'],
  includeSchema: true,
});
// paths 缺省时：{ kind: 'all', values, mvu?, source, revision, schema? }
// 提供 paths 时：{ kind: 'paths', entries, source, revision }
// entries 区分 { found: false } 与 { found: true, value: null }。

const saved = await airp.variables.update({
  target,
  expectedRevision: read.revision,
  operations: [{ op: 'add', path: 'stat_data.角色.好感度', value: 1 }],
});
console.log(saved.values, saved.mvu, saved.succeeded, saved.failed, saved.warnings);

const stop = airp.variables.subscribe({ target }, event => {
  if (event.type === 'snapshot') render(event.snapshot.values);
  else if (event.type === 'delta') renderDelta(event.delta); // 按来源、修订和补丁更新页面状态
  else clearDisplay(); // 明确消息候选已删除：{ type: 'unavailable', source }
});
// 离开组件时调用 stop()；iframe 卸载也清理订阅。
```

原生读取、更新、整份替换均返回 Promise；订阅返回取消函数并立即提供完整快照，后续可提供 `type: 'delta'` 的确认差量。差量包含 baseRevision、revision、source 和对 values/mvu 的 token-path set/remove 补丁；前端仅在来源及基准修订一致时应用，不一致重新读快照，不重试写入。消息和状态 iframe 普通变量确认不重新加载全历史。session 跟随有效候选，message 固定候选；删除固定候选通知 unavailable。全局订阅有独立修订。

原生目标只有 `{ type: 'session' }`、`{ type: 'global' }` 和 `{ type: 'message', messageId, candidateId }`。会话由宿主绑定，页面不提供 actor、生成请求 ID 或会话 ID。`includeSchema` 默认为 `false`。未提供 `expectedRevision` 时，简单写入先读取当前修订；不重试冲突。读后编辑应明确传回读取时的修订。

五种业务操作为 replace、数值 add、insert、remove、move，逐项校验并返回成功/失败项。完整 replace 是原子替换；非法对象全不写。原生完整响应的 values 只有业务数据，mvu 单独携带；前端传输可用 responseMode:'delta' 取得无冗余完整状态的确认差量，公开 iframe API 在本地重建后仍返回确认值。变量必须为有限、无环、无空位数组的 JSON；根值必须是对象。任意规则完整校验及成功操作持久检查点不因差量优化而跳过。

## 酒馆与 MVU 示例

```js
const before = getVariables({ type: 'chat' }); // 同步深层副本
const confirmed = await updateVariablesWith(async variables => {
  const delta = await loadUserChoice();
  variables.stat_data.角色.好感度 += delta;
  return variables;
}, { type: 'chat' });

await insertOrAssignVariables({ stat_data: { 背包: ['钥匙'] } });
await deleteVariable('stat_data.角色.临时备注');

const inactive = getVariables({ type: 'message', message_id: 0, swipe_id: 1 });
await Mvu.replaceMvuData(inactive, { type: 'message', message_id: 0, swipe_id: 1 });
await insertOrAssignVariables({ 页面颜色: 'green' }, { type: 'preset' });
```

`message_id` 缺省或为 `'latest'` 时读取最新楼层；非负整数为楼层号，负数为从末尾计数的深度。也可使用消息 UUID。`swipe_id` 指定候选下标，`candidate_id` 可明确指定候选 UUID；缺省选中该楼层的有效候选。不存在的楼层／候选报错。用户消息可读取继承的先前有效快照，不能作为候选写入目标。当前消息 MVU 别名绑定 iframe 所在候选。

回调和合并入口在开始时绑定明确目标和修订，异步回调期间切换候选或修改数据会产生冲突，不把旧结果写到新候选。同步 getter 反映最后一次宿主快照／写入确认；直接修改返回副本不保存。所有写入都应 `await`，与参考插件部分同步写函数的调用方式不同。

## 保存与权限

页面脚本采用用户权限，可编辑模型只读字段，但剧情值仍须通过创建会话时冻结的定义、Zod 和完整 JSON Schema 校验。生成期间冻结该会话所有用户快照写入；没有助手候选时读取冻结初始化值，剧情写入返回 `no-snapshot`。历史编辑只改变明确指定候选，不传播至后续候选，也不切换当前候选。

全局值有独立锁与修订，不套用角色规则或会话生成冻结。资源字典采用资源文件 revision 和内容标识 CAS，保存到原资源位置；不写候选、不重新采用预设、不改变已冻结的剧情定义／初始化来源。与其他资源编辑冲突时要求重新读取。已保存但原生发布失败的 `warnings` 不代表写入失败；完整历史刷新失败也保留写入确认。资源字典确认携带保存后的 revision／内容标识，页面立即采用确认值与下一次写入的 CAS 条件；历史刷新失败单独记录告警。
