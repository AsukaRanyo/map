'use strict'

/**
 * Small reproducible retrieval benchmark over the local corpus.
 * Run: npm run rag:eval
 */
const { createRagEngine } = require('./rag-core')

const DATASET = [
  { query: 'RAG 的典型流程是什么', expected: 'rag-fundamentals#01' },
  { query: '索引与切块需要保留哪些元数据', expected: 'rag-fundamentals#02' },
  { query: 'BM25 和稠密向量如何混合检索', expected: 'rag-fundamentals#03' },
  { query: '生成答案时如何做引用并减少幻觉', expected: 'rag-fundamentals#04' },
  { query: 'RAG 检索侧和生成侧有哪些评估指标', expected: 'rag-fundamentals#05' },
  { query: 'AI Agent 的核心循环是什么', expected: 'ai-agents#01' },
  { query: 'Agent 工具调用为什么需要超时重试', expected: 'ai-agents#03' },
  { query: 'Agent 记忆上下文过长怎么处理', expected: 'ai-agents#04' },
  { query: 'Agent 反思自纠错和成本预算', expected: 'ai-agents#05' },
  { query: 'sourceRefs 溯源要包含哪些字段', expected: 'mindmap-rag-agent#02' },
  { query: '节点追问要携带 nodeText 和 path 吗', expected: 'mindmap-rag-agent#03' },
  { query: '分支增量扩展如何避免重复', expected: 'mindmap-rag-agent#04' },
  { query: 'pytest-cov 覆盖率与回归用例', expected: 'software-testing#04' },
  { query: 'Vue 2 抽屉和 API 封装怎么做', expected: 'vue-element-ui#03' },
  { query: 'UE5 关卡 CSV 如何自动校验', expected: 'ue5-tools#03' },
  { query: '思维导图的渐进式展开方法', expected: 'knowledge-mapping#03' }
]

const engine = createRagEngine()
const rows = []
let hitAt3 = 0
let mrrSum = 0

for (const item of DATASET) {
  const hits = engine.retrieve(item.query, 5)
  const rank = hits.findIndex(hit => hit.chunk.id === item.expected) + 1
  const hit3 = rank > 0 && rank <= 3
  if (hit3) hitAt3++
  if (rank > 0) mrrSum += 1 / rank
  rows.push({ query: item.query, expected: item.expected, rank: rank || null, top: hits.slice(0, 3).map(hit => hit.chunk.id) })
}

console.log('RAG retrieval benchmark — local corpus')
console.log(`documents=${engine.documents.length} sections=${engine.chunks.length} queries=${DATASET.length}`)
console.log('')
rows.forEach((row, index) => {
  console.log(`${String(index + 1).padStart(2, ' ')}. rank=${row.rank || '-'} ${row.query}`)
  if (!row.rank || row.rank > 3) console.log(`    expected=${row.expected} top3=${row.top.join(', ')}`)
})
console.log('')
console.log(`Hit@3=${hitAt3}/${DATASET.length} (${((hitAt3 / DATASET.length) * 100).toFixed(1)}%)`)
console.log(`MRR=${(mrrSum / DATASET.length).toFixed(3)}`)
