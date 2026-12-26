# RAG 知识导图助手（mind-map-vue2）

在原有 SimpleMindMap Vue 2 编辑器上扩展的 **离线 RAG + AI Agent 助手**：输入主题即可生成带证据溯源的思维导图，选中节点可继续追问或只增量扩展该分支，所有生成节点都保留 `sourceRefs`。

## 快速开始

在 `web` 目录打开两个 CMD：

```bat
:: 终端 1：启动 AI / RAG 服务（需要 Express / axios，项目依赖已安装）
npm run ai:serve

:: 终端 2：启动 Vue 2 开发服务器（若 8080 被占用会使用下一个端口）
npm run serve
```

打开开发服务器地址（通常为 `http://localhost:8080/`；本机有其他服务占用 8080 时以终端输出为准）。

也可以直接在仓库根目录 `D:\VScode\filebook\mind-map-vue2` 运行同样命令：根目录的 `package.json` 会把 `ai:serve`、`serve`、`rag:test`、`rag:eval` 转发到 `web/`。

左下角点击 **“RAG 导图”** 抽屉：

1. 输入主题（默认：`RAG 与 AI Agent`），点击 **主题生成导图**
2. 查看 `sourceRefs 证据溯源` 与 `Agent 执行轨迹`
3. 点 **去画布选择节点**，在画布点选分支，抽屉会自动返回
4. 输入问题点击 **追问**；或点击 **增量扩展分支** 仅向该节点添加新子节点

已在 `web\.env.library` 之外不需要额外配置；如 RAG 服务不在 localhost:3456，可在 `web/.env.local` 设置 `VUE_APP_RAG_BASE_URL=http://host:port`。

## 功能

- **主题生成导图**：`POST /api/rag/generate`
  - 请求：`{ "theme": "RAG 与 AI Agent", "maxBranches": 4 }`
  - 响应：`{ code, msg, data: <SimpleMindMap root node JSON>, sourceRefs, agent, meta }`
  - `data` 可直接传给 `mindMap.setData(data)`，包含 `data.text / data.uid / children`
- **节点追问**：`POST /api/rag/followup`
  - 请求：`{ "nodeText": "RAG 的基本流程", "path": ["RAG 与 AI Agent", "RAG 的基本流程"], "question": "如何减少引用幻觉？" }`
  - 响应：`data.answer`（带 `[sourceId]` 引用）、`sourceRefs`、`agent.trace`
- **分支增量扩展**：`POST /api/rag/expand`
  - 请求：`{ "nodeText": "RAG 的基本流程", "path": [...], "existingChildren": ["..."] }`
  - 响应：`data.children`（仅新增节点，不重建整棵树）、`data.hasMore`
- **sourceRefs 溯源**
  - 每个节点：`node.data.sourceRefs = ["rag-fundamentals#01", ...]`
  - 响应顶层：`sourceRefs[]` 含 `id / docId / title / heading / file / excerpt / score`
  - UI 展示证据标题、文件、sourceId、摘录与 score
- **Agent 执行轨迹**：规划（plan）→ 检索（retrieve）→ 组织（compose/answer/expand）→ 引用校验（verify）
- **引用校验**：检查无证据节点、悬空引用、同级重复节点；校验结果在 `agent.verified`

## 实现

```text
scripts/ai.js           Express 服务：原有 /ai/test、/ai/chat 兼容 + RAG 路由
scripts/rag-core.js     BM25 检索、查询规划、抽取式生成、追问、增量扩展、校验器
scripts/rag-corpus/     7 篇 Markdown 知识文档，共 35 个章节 chunk（H2 切块）
scripts/rag-selftest.js 服务 + 引擎自测
scripts/rag-eval.js     16 条自建检索评测集
src/api/rag.js          封装 generate / followup / expand / health
src/pages/Edit/components/RagAssistant.vue  Element UI 抽屉与画布节点交互
```

### 检索与生成

- **切块**：Markdown 以 `##` 标题切为一个 chunk，保留文档标题/文件/章节元数据。
- **BM25**：中英混合 token（英文词 + 中文单字/二元组），k1=1.5、b=0.75；无需外部 embedding 服务即可离线运行。
- **查询规划**：识别 RAG、AI Agent、思维导图、Vue/前端、测试/质量、UE5/关卡工具等主题面向，多路召回后按面向均衡选取一级分支。
- **抽取式生成**：每个一级分支取一个检索章节，其前 2 个要点作为子节点；避免编造无证据内容。
- **追问**：使用 question + nodeText + path 构造三路查询，按问题词重叠度选证据句并输出带 `[sourceId]` 的回答；证据不足返回“不知道”。
- **增量扩展**：按 nodeText 精确匹配章节，只取尚未出现的 remaining bullets；`existingChildren` 归一化过滤；没有更多内容时返回空并 `hasMore=false`。
- **离线**：默认完全本地、可重复，不需要 API Key；原 `/ai/chat` 代理仍保留，可单独接大模型。

## 验证

```bat
cd /d "D:\VScode\filebook\mind-map-vue2\web"
npm run rag:test
npm run rag:eval
npm run build
```

已验证结果（2026-12-25，Node 16.20.2）：

- `npm run rag:test`：**99 项断言通过**；7 篇文档 / 35 个 sections；覆盖生成/追问/扩展、引用完整性与增量去重
- `npm run rag:eval`：16 条自建查询 **Hit@3=16/16 (100%)，MRR=0.969**
- `npm run build`：Vue CLI 生产构建通过（仅有原有 chunk 体积 warning）
- 真实浏览器 UI 冒烟（Vue dev server + RAG 服务 + Chrome）：主题生成 → sourceRefs → 去画布选节点 → 自动返回 → 追问 → 增量扩展，全链路通过

> 说明：该结果来自 7 篇本地知识文档和 16 条自建查询的小型评测集，不代表开放域效果；本项目是离线可复现的 RAG Agent demo，不是接入了在线大模型的生产系统。

## 可写入简历的表述（按实际实现）

**项目：RAG 知识导图助手（SimpleMindMap 扩展，个人项目）**

- 在 Vue 2 + Element UI 思维导图编辑器中落地 RAG + Agent 助手，支持主题生成导图、节点选中追问与分支增量扩展，所有生成节点通过 `sourceRefs` 可回溯到文档章节。
- 实现基于中英混合分词与 BM25 的本地检索、查询规划、抽取式生成与引用校验 Agent 流水线（plan → retrieve → compose → verify），离线可运行、无需外部 API Key。
- 设计节点级 `sourceRefs`（id / 文档 / 章节 / 摘录 / score）与增量扩展协议（nodeText + path + existingChildren），实现不重建整张画布的分支补齐。
- 自建 7 篇文档 / 35 个章节 / 16 条查询的评测集：**Hit@3=100%，MRR=0.969**；Node 自测 **99 项断言通过**，Vue 生产构建与真实浏览器端到端流程验证通过。
