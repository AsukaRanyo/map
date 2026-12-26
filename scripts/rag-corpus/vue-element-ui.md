# Vue 2 与 Element UI 实践

## 组件与状态
- 用 data 保存局部 UI 状态，用 computed 派生只读数据，用 methods 处理交互。
- 父组件通过 props 传 mindMap 实例，子组件不直接修改 prop。
- 需要跨组件通信时可用事件总线，同时记得在 beforeDestroy 中解绑监听。
- 对大型库实例不要深拷贝到响应式 data，保存必要快照与 uid 即可。
- 拆分成抽屉、卡片、来源列表等小组件，减少单文件复杂度。

## 抽屉与交互
- Element UI 的 el-drawer 适合承载辅助工作流，不遮挡主画布编辑。
- 通过 :visible.sync 控制抽屉显示，:append-to-body 避免被父容器裁切。
- 表单输入要有占位提示、禁用态和 loading，避免重复提交。
- 使用 el-card、el-tag、el-timeline 组织信息层级与可读性。
- 对空状态、错误态、无证据状态提供明确文案，而不是静默失败。

## API 封装与错误处理
- src/api/rag.js 统一封装 axios 请求，页面组件不直接拼 URL。
- 基础地址支持 VUE_APP_RAG_BASE_URL 覆盖，默认指向本地 RAG 服务。
- 响应统一解包 code / data / msg，HTTP 错误与业务错误分别处理。
- 对超时、网络失败、后端校验失败给出不同提示，并保留原始错误信息。
- API 层的纯函数便于单元测试，也方便替换为 mock。

## 前端可维护性
- 数据与视图分离：解析、生成、校验放在服务端，组件只负责展示和合并。
- 节点 uid 使用稳定哈希；增量合并时不重建已有节点。
- 新节点数据要保留 sourceRefs，以便后续渲染引用与检查。
- 日志记录请求摘要、耗时与 trace 步骤，便于定位慢请求。
- 构建后用 lint / build / 浏览器验证覆盖主要交互路径。
