'use strict'

/**
 * Offline RAG + agent pipeline for the SimpleMindMap RAG assistant.
 *
 * Retrieval is a deterministic BM25 implementation over Markdown section
 * chunks. Generation is extractive (no external LLM/key required), and every
 * generated node carries sourceRefs so the UI can show its evidence.
 */

const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

const DEFAULT_CORPUS_DIR = path.join(__dirname, 'rag-corpus')
const VERSION = '1.0.0'
const EXCERPT_LIMIT = 180
const MAX_BRANCHES = 6
const DEFAULT_BRANCHES = 4
const DEFAULT_POINTS_PER_BRANCH = 2

const STOP_CHARS = new Set(
  '的了和与及在是对中可也要会能就为把被让给从到后时这那个每些什么吗呢啊之或以及等并而于由以我你他她它们'.split('')
)
const EN_STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'how', 'in', 'is', 'it',
  'of', 'on', 'or', 'that', 'the', 'this', 'to', 'was', 'what', 'when', 'where', 'which', 'with'
])

// Domain aspects used by the query planner. Each aspect is an independent
// retrieval thread; generation merges or round-robins their hits.
const EXPANSIONS = [
  {
    label: 'RAG',
    test: /rag|检索增强|检索|向量|知识库|引用|溯源/i,
    queries: ['RAG 检索增强生成 基本流程 索引 切块 检索策略 生成与引用 评估']
  },
  {
    label: 'AI Agent',
    test: /agent|智能体|代理|规划|工具调用|反思/i,
    queries: ['AI Agent 核心循环 规划与任务分解 工具调用 记忆 反思 多 Agent 评估']
  },
  {
    label: '思维导图',
    test: /思维导图|导图|mind\s*map|知识整理|分支/i,
    queries: ['思维导图 知识整理 从主题到分支 证据与引用 渐进式展开 sourceRefs 追问 增量扩展']
  },
  {
    label: 'Vue/前端',
    test: /vue|前端|element\s*ui|抽屉|axios/i,
    queries: ['Vue 2 Element UI 抽屉 组件与状态 API 封装与错误处理 前端可维护性']
  },
  {
    label: '测试/质量',
    test: /测试|qa|质量|pytest|playwright|覆盖率|性能/i,
    queries: ['测试分层 接口与契约测试 UI 自动化 覆盖率与回归 性能与 CI']
  },
  {
    label: 'UE5/关卡工具',
    test: /ue5|unreal|蓝图|关卡|datatable|编辑器工具/i,
    queries: ['UE5 蓝图玩法原型 数据驱动关卡 关卡编辑器与自动化 工具化思维']
  }
]

class RagError extends Error {
  constructor(message, code = 400) {
    super(message)
    this.name = 'RagError'
    this.code = code
  }
}

function normalizeText(value) {
  return String(value == null ? '' : value)
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function stripMarkup(value) {
  return normalizeText(String(value || '').replace(/<[^>]+>/g, ' '))
}

function tokenize(text) {
  const tokens = []
  const lower = String(text || '').toLowerCase()
  const re = /[a-z0-9]+(?:[._+#-][a-z0-9]+)*|[\u4e00-\u9fff]+/g
  let match
  while ((match = re.exec(lower))) {
    const part = match[0]
    if (/^[a-z0-9]/.test(part)) {
      if (!EN_STOPWORDS.has(part)) tokens.push(part)
      continue
    }
    const chars = [...part]
    for (let i = 0; i < chars.length; i++) {
      if (!STOP_CHARS.has(chars[i])) tokens.push(chars[i])
      if (i < chars.length - 1 && !STOP_CHARS.has(chars[i]) && !STOP_CHARS.has(chars[i + 1])) {
        tokens.push(chars[i] + chars[i + 1])
      }
    }
  }
  return tokens
}

function parseMarkdown(filePath, content) {
  const lines = String(content || '').replace(/\r\n?/g, '\n').split('\n')
  const title = (lines.find(line => /^#\s+/.test(line)) || '').replace(/^#\s+/, '').trim() || path.basename(filePath, '.md')
  const sections = []
  let current = null
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (/^##\s+/.test(line)) {
      if (current) sections.push(current)
      current = { heading: line.replace(/^##\s+/, '').trim(), bullets: [] }
    } else if (current && /^[-*]\s+/.test(line)) {
      current.bullets.push(line.replace(/^[-*]\s+/, '').trim())
    }
  }
  if (current) sections.push(current)
  return { title, sections }
}

function buildUid(parts) {
  const digest = crypto
    .createHash('sha1')
    .update(parts.map(part => String(part == null ? '' : part)).join('\u0001'))
    .digest('hex')
    .slice(0, 12)
  return 'rag_' + digest
}

function loadCorpus(corpusDir = DEFAULT_CORPUS_DIR) {
  const chunks = []
  const docs = []
  if (!fs.existsSync(corpusDir)) return { chunks, docs }
  const files = fs.readdirSync(corpusDir).filter(name => name.endsWith('.md')).sort()
  for (const file of files) {
    const docId = path.basename(file, '.md')
    const fullPath = path.join(corpusDir, file)
    const parsed = parseMarkdown(fullPath, fs.readFileSync(fullPath, 'utf8'))
    const doc = { docId, title: parsed.title, file, chunkCount: 0 }
    parsed.sections.forEach((section, index) => {
      if (!section.heading || !section.bullets.length) return
      const id = `${docId}#${String(index + 1).padStart(2, '0')}`
      const text = [section.heading, section.heading, section.bullets.join('\n'), parsed.title].join('\n')
      chunks.push({
        id,
        docId,
        title: parsed.title,
        file,
        heading: section.heading,
        bullets: section.bullets,
        text
      })
      doc.chunkCount++
    })
    docs.push(doc)
  }
  return { chunks, docs }
}

function createIndex(chunks) {
  const entries = []
  const df = new Map()
  let totalLength = 0
  chunks.forEach((chunk, index) => {
    const tokens = tokenize(chunk.text)
    const tf = new Map()
    tokens.forEach(token => tf.set(token, (tf.get(token) || 0) + 1))
    tf.forEach((_, token) => df.set(token, (df.get(token) || 0) + 1))
    totalLength += tokens.length
    entries.push({ chunk, index, tf, length: tokens.length })
  })
  return {
    entries,
    df,
    avgdl: entries.length ? totalLength / entries.length : 1,
    total: entries.length
  }
}

function createRagEngine(options = {}) {
  const corpusDir = options.corpusDir || DEFAULT_CORPUS_DIR
  const corpus = loadCorpus(corpusDir)
  const chunks = corpus.chunks
  const documents = corpus.docs
  const index = createIndex(chunks)
  const k1 = options.k1 || 1.5
  const b = options.b || 0.75

  function retrieve(query, topK = 8) {
    const queryTokens = tokenize(query)
    if (!queryTokens.length) return []
    const queryCounts = new Map()
    queryTokens.forEach(token => queryCounts.set(token, (queryCounts.get(token) || 0) + 1))
    const scored = []
    for (const entry of index.entries) {
      let score = 0
      for (const [token, qtf] of queryCounts) {
        const tf = entry.tf.get(token) || 0
        if (!tf) continue
        const df = index.df.get(token) || 0
        const idf = Math.log(1 + (index.total - df + 0.5) / (df + 0.5))
        const denom = tf + k1 * (1 - b + (b * entry.length) / index.avgdl)
        score += qtf * idf * (tf * (k1 + 1)) / denom
      }
      if (score > 0) scored.push({ chunk: entry.chunk, score })
    }
    scored.sort((a, b2) => b2.score - a.score || a.chunk.id.localeCompare(b2.chunk.id))
    return scored.slice(0, topK)
  }

  function makeSourceRef(chunk, score = 0) {
    return {
      id: chunk.id,
      docId: chunk.docId,
      title: chunk.title,
      heading: chunk.heading,
      file: chunk.file,
      excerpt: normalizeText(chunk.bullets.join('；')).slice(0, EXCERPT_LIMIT),
      score: Math.round(Number(score || 0) * 1000) / 1000
    }
  }

  function sourceRefsFromChunks(candidates) {
    const seen = new Set()
    const refs = []
    candidates.forEach(item => {
      const chunk = item.chunk || item
      if (!chunk || seen.has(chunk.id)) return
      seen.add(chunk.id)
      refs.push(makeSourceRef(chunk, item.score || 0))
    })
    return refs
  }

  function makeLeaf(text, uidParts, chunk) {
    return {
      data: {
        text: normalizeText(text),
        uid: buildUid(uidParts),
        sourceRefs: [chunk.id]
      }
    }
  }

  function makeBranch(chunk, parentText, pointsPerBranch) {
    const children = chunk.bullets
      .slice(0, pointsPerBranch)
      .map(bullet => makeLeaf(bullet, [parentText, chunk.heading, bullet], chunk))
    return {
      data: {
        text: chunk.heading,
        uid: buildUid([parentText, chunk.heading]),
        sourceRefs: [chunk.id]
      },
      children
    }
  }

  function validateMindMap(root, refs) {
    const refIds = new Set((refs || []).map(ref => ref.id))
    const errors = []
    const stats = { nodes: 0, branches: 0, leaves: 0, maxDepth: 0, refsUsed: new Set() }
    if (!root || !root.data || !normalizeText(root.data.text)) {
      return { ok: false, errors: ['root 缺少 data.text'], stats: { nodes: 0, branches: 0, leaves: 0, maxDepth: 0, refsUsed: [] } }
    }
    const walk = (node, depth, parentPath) => {
      stats.nodes++
      stats.maxDepth = Math.max(stats.maxDepth, depth)
      if (!node.data || !node.data.uid) errors.push(`节点缺少 uid: ${parentPath}`)
      if (!node.data || !node.data.text) errors.push(`节点缺少 text: ${parentPath}`)
      const nodeRefs = (node.data && node.data.sourceRefs) || []
      if (!nodeRefs.length) errors.push(`节点没有 sourceRefs: ${node.data && node.data.text}`)
      nodeRefs.forEach(refId => {
        if (!refIds.has(refId)) errors.push(`sourceRefs 悬空: ${refId}`)
        stats.refsUsed.add(refId)
      })
      const children = node.children || []
      if (children.length) {
        stats.branches++
        const seen = new Set()
        for (const child of children) {
          const text = normalizeText(child.data && child.data.text)
          if (seen.has(text)) errors.push(`同级重复节点: ${text}`)
          seen.add(text)
          walk(child, depth + 1, parentPath + ' / ' + text)
        }
      } else {
        stats.leaves++
      }
    }
    walk(root, 0, normalizeText(root.data.text))
    return { ok: errors.length === 0, errors, stats: { ...stats, refsUsed: Array.from(stats.refsUsed) } }
  }

  function plan(theme) {
    const raw = normalizeText(theme)
    const aspects = EXPANSIONS.filter(item => item.test.test(raw)).map(item => ({
      label: item.label,
      queries: item.queries.slice()
    }))
    if (!aspects.length) aspects.push({ label: '综合主题', queries: [raw] })
    const queries = []
    aspects.forEach(aspect => aspect.queries.forEach(q => { if (!queries.includes(q)) queries.push(q) }))
    return { original: raw, aspects, queries }
  }

  function generate(theme, optionsArg = {}) {
    const startedAt = Date.now()
    const rawTheme = normalizeText(theme)
    if (!rawTheme) throw new RagError('主题不能为空')
    const requested = Number(optionsArg.maxBranches) || DEFAULT_BRANCHES
    const maxBranches = Math.max(2, Math.min(MAX_BRANCHES, requested))
    const pointsPerBranch = Math.max(1, Math.min(4, Number(optionsArg.pointsPerBranch) || DEFAULT_POINTS_PER_BRANCH))
    const agentPlan = plan(rawTheme)
    const byAspect = agentPlan.aspects.map(aspect => {
      const merged = new Map()
      aspect.queries.forEach(query => {
        retrieve(query, 12).forEach(hit => {
          const prev = merged.get(hit.chunk.id)
          if (!prev || hit.score > prev.score) merged.set(hit.chunk.id, { chunk: hit.chunk, score: hit.score })
        })
      })
      return Array.from(merged.values()).sort((a, b2) => b2.score - a.score || a.chunk.id.localeCompare(b2.chunk.id)).slice(0, 5)
    })

    const selected = []
    const selectedIds = new Set()
    for (let round = 0; round < Math.max(1, maxBranches); round++) {
      for (let aspectIndex = 0; aspectIndex < byAspect.length && selected.length < maxBranches; aspectIndex++) {
        const hit = byAspect[aspectIndex][round]
        if (hit && !selectedIds.has(hit.chunk.id)) {
          selectedIds.add(hit.chunk.id)
          selected.push(hit)
        }
      }
      if (selected.length >= maxBranches) break
    }
    if (selected.length < maxBranches) {
      for (const hit of retrieve(rawTheme, 20)) {
        if (selected.length >= maxBranches) break
        if (!selectedIds.has(hit.chunk.id)) {
          selectedIds.add(hit.chunk.id)
          selected.push(hit)
        }
      }
    }

    const root = {
      data: {
        text: rawTheme,
        uid: buildUid(['root', rawTheme]),
        sourceRefs: selected.map(item => item.chunk.id)
      },
      children: selected.map(item => makeBranch(item.chunk, rawTheme, pointsPerBranch))
    }
    const sourceRefs = sourceRefsFromChunks(selected)
    const verification = validateMindMap(root, sourceRefs)
    const trace = [
      {
        step: 'plan',
        title: '规划查询',
        detail: `识别 ${agentPlan.aspects.length} 个检索面向：${agentPlan.aspects.map(item => item.label).join('、')}`,
        data: { aspects: agentPlan.aspects.map(item => item.label), queries: agentPlan.queries }
      },
      {
        step: 'retrieve',
        title: '检索证据',
        detail: `BM25 召回候选章节 ${Array.from(new Set(byAspect.flat().map(item => item.chunk.id))).length} 个，选取得分最高的 ${selected.length} 个分支`,
        data: { hits: selected.map(item => ({ id: item.chunk.id, heading: item.chunk.heading, score: Math.round(item.score * 1000) / 1000 })) }
      },
      {
        step: 'compose',
        title: '组织导图',
        detail: `按证据章节组织 ${selected.length} 个分支，每支保留 ${pointsPerBranch} 个要点，并为所有节点写入 sourceRefs`
      },
      {
        step: 'verify',
        title: '引用校验',
        detail: verification.ok ? `校验通过：${verification.stats.nodes} 个节点，${verification.stats.refsUsed.length} 个来源全部可解析` : '校验未通过：' + verification.errors.join('；'),
        data: verification.stats
      }
    ]
    return {
      root,
      sourceRefs,
      agent: {
        name: 'RAG Map Agent',
        version: VERSION,
        mode: 'generate',
        verified: verification.ok,
        errors: verification.errors,
        stats: verification.stats,
        trace
      },
      meta: {
        theme: rawTheme,
        corpus: { documents: documents.length, chunks: chunks.length },
        elapsedMs: Date.now() - startedAt,
        generatedAt: new Date().toISOString()
      }
    }
  }

  function followup(input = {}) {
    const startedAt = Date.now()
    const nodeText = normalizeText(input.nodeText)
    const question = normalizeText(input.question)
    const nodePath = Array.isArray(input.path) ? input.path.map(normalizeText).filter(Boolean) : []
    if (!nodeText) throw new RagError('缺少 nodeText（请先在画布上选择节点）')
    if (!question) throw new RagError('请输入追问内容')
    const planInput = `${question} ${nodeText} ${nodePath.join(' ')}`
    const agentPlan = plan(planInput)
    // Follow-up retrieval stays close to the question + selected path. Broad
    // aspect expansion is useful for map generation but adds noise to Q&A.
    const queries = [question, `${question} ${nodeText}`, planInput]
    const merged = new Map()
    queries.forEach(query => {
      retrieve(query, 10).forEach(hit => {
        const prev = merged.get(hit.chunk.id)
        if (!prev || hit.score > prev.score) merged.set(hit.chunk.id, hit)
      })
    })
    const hits = Array.from(merged.values()).sort((a, b2) => b2.score - a.score || a.chunk.id.localeCompare(b2.chunk.id))
    const questionTokens = new Set(tokenize(question))
    const contextTokens = new Set(tokenize(`${nodeText} ${nodePath.join(' ')}`))
    const candidates = []
    hits.slice(0, 6).forEach(hit => {
      hit.chunk.bullets.forEach((bullet, index) => {
        const tokens = tokenize(bullet)
        const uniqueTokens = new Set(tokens)
        const questionOverlap = Array.from(uniqueTokens).filter(token => questionTokens.has(token)).length
        const contextOverlap = Array.from(uniqueTokens).filter(token => contextTokens.has(token)).length
        const score = questionOverlap * 3 + contextOverlap * 0.5 + hit.score * 0.15 - index * 0.001
        if (questionOverlap > 0 || contextOverlap > 0) candidates.push({ bullet, chunk: hit.chunk, score, hitScore: hit.score })
      })
    })
    candidates.sort((a, b2) => b2.score - a.score || a.chunk.id.localeCompare(b2.chunk.id) || a.bullet.localeCompare(b2.bullet))
    const picked = []
    const seenBullets = new Set()
    for (const item of candidates) {
      const key = normalizeText(item.bullet)
      if (seenBullets.has(key)) continue
      seenBullets.add(key)
      picked.push(item)
      if (picked.length >= 4) break
    }
    if (!picked.length) {
      return {
        data: {
          answer: '当前知识库没有足够证据回答这个问题。请换一种问法，或补充相关资料后再试。',
          grounded: false,
          nodeText,
          path: nodePath
        },
        sourceRefs: [],
        agent: {
          name: 'RAG Map Agent', version: VERSION, mode: 'followup', verified: true, errors: [], stats: { nodes: 0, refsUsed: [] },
          trace: [
            { step: 'plan', title: '理解问题', detail: `结合节点“${nodeText}”与 ${nodePath.length} 级路径构造检索查询` },
            { step: 'retrieve', title: '检索证据', detail: 'BM25 未找到与问题重叠的证据片段，返回“不知道”以抑制幻觉' },
            { step: 'verify', title: '证据检查', detail: '无引用，不生成无依据回答' }
          ]
        },
        meta: { nodeText, path: nodePath, elapsedMs: Date.now() - startedAt }
      }
    }
    const usedChunks = []
    picked.forEach(item => {
      if (!usedChunks.some(existing => existing.chunk.id === item.chunk.id)) {
        usedChunks.push({ chunk: item.chunk, score: item.hitScore })
      }
    })
    const sourceRefs = sourceRefsFromChunks(usedChunks)
    const answerLines = picked.map((item, index) => `${index + 1}. ${item.bullet} [${item.chunk.id}]`)
    const answer =
      `关于“${nodeText}”，基于本地知识库可参考以下要点：\n` +
      answerLines.join('\n') +
      (nodePath.length ? `\n上下文路径：${nodePath.join(' → ')}` : '')
    const verification = validateAnswer(answer, sourceRefs)
    return {
      data: {
        answer,
        grounded: true,
        nodeText,
        path: nodePath,
        citations: picked.map(item => item.bullet)
      },
      sourceRefs,
      agent: {
        name: 'RAG Map Agent', version: VERSION, mode: 'followup', verified: verification.ok, errors: verification.errors, stats: { refsUsed: verification.refsUsed },
        trace: [
          { step: 'plan', title: '理解问题', detail: `结合节点“${nodeText}”与 ${nodePath.length} 级路径识别 ${agentPlan.aspects.length} 个相关主题，构造 ${queries.length} 路查询` },
          { step: 'retrieve', title: '检索证据', detail: `BM25 从 ${index.total} 个章节中召回 ${hits.length} 个候选章节`, data: { queries: queries.slice(0, 5) } },
          { step: 'answer', title: '组织回答', detail: `按问题词重叠度选出 ${picked.length} 条证据要点，并附引用` },
          { step: 'verify', title: '引用校验', detail: verification.ok ? `${verification.refsUsed.length} 个引用均可解析，回答有证据支撑` : verification.errors.join('；') }
        ]
      },
      meta: { nodeText, path: nodePath, elapsedMs: Date.now() - startedAt }
    }
  }

  function validateAnswer(answer, refs) {
    const refIds = new Set((refs || []).map(ref => ref.id))
    const errors = []
    const matches = [...String(answer || '').matchAll(/\[([^\]]+)\]/g)]
    matches.forEach(match => { if (!refIds.has(match[1])) errors.push(`回答引用悬空: ${match[1]}`) })
    if (refs && refs.length && !matches.length) errors.push('回答包含来源但正文没有引用标记')
    return { ok: errors.length === 0, errors, refsUsed: Array.from(refIds) }
  }

  function expand(input = {}) {
    const startedAt = Date.now()
    const nodeText = normalizeText(input.nodeText)
    const nodePath = Array.isArray(input.path) ? input.path.map(normalizeText).filter(Boolean) : []
    const existingChildren = Array.isArray(input.existingChildren) ? input.existingChildren.map(normalizeText) : []
    if (!nodeText) throw new RagError('缺少 nodeText（请先在画布上选择分支）')
    const requested = Number(input.maxBranches || input.maxChildren) || 2
    const maxChildren = Math.max(1, Math.min(4, requested))
    const normalizeKey = value => normalizeText(value).toLowerCase()
    const existingKeys = new Set(existingChildren.filter(Boolean).map(normalizeKey))
    const query = `${nodeText} ${nodePath.join(' ')} 更多 细节 方法 实践 指标`
    const agentPlan = plan(`${nodeText} ${nodePath.join(' ')}`)
    const merged = new Map()
    retrieve(query, 20).concat(agentPlan.queries.flatMap(q => retrieve(q, 15))).forEach(hit => {
      const prev = merged.get(hit.chunk.id)
      if (!prev || hit.score > prev.score) merged.set(hit.chunk.id, hit)
    })
    const hits = Array.from(merged.values()).sort((a, b2) => b2.score - a.score || a.chunk.id.localeCompare(b2.chunk.id))
    const targetKey = normalizeKey(nodeText)
    const exactChunk = chunks.find(chunk => normalizeKey(chunk.heading) === targetKey)
    let targetChunk = exactChunk || (hits.length ? hits[0].chunk : null)
    const candidates = []
    const seen = new Set()
    const considerChunk = (chunk, fromExact) => {
      if (!chunk) return
      chunk.bullets.forEach((bullet, index) => {
        const key = normalizeKey(bullet)
        if (!key || key === targetKey || existingKeys.has(key) || seen.has(key)) return
        seen.add(key)
        candidates.push({
          chunk,
          bullet,
          score: (fromExact ? 100 : 0) + (merged.get(chunk.id) ? merged.get(chunk.id).score : 0) - index * 0.001
        })
      })
    }
    if (targetChunk) considerChunk(targetChunk, true)
    // An exact branch heading stays strictly inside that section; this keeps
    // incremental expansion coherent instead of spilling into other topics.
    if (!exactChunk) {
      hits.slice(0, 3).forEach(hit => { if (!targetChunk || hit.chunk.id !== targetChunk.id) considerChunk(hit.chunk, false) })
    }
    candidates.sort((a, b2) => b2.score - a.score)
    const added = candidates.slice(0, maxChildren)
    const children = added.map(item => {
      const node = makeLeaf(item.bullet, [nodeText, item.chunk.heading, item.bullet, 'expanded'], item.chunk)
      node.data.rag = { expanded: true, parentPath: nodePath.concat(nodeText) }
      return node
    })
    const refsMap = new Map()
    added.forEach(item => { if (!refsMap.has(item.chunk.id)) refsMap.set(item.chunk.id, { chunk: item.chunk, score: merged.get(item.chunk.id) ? merged.get(item.chunk.id).score : 0 }) })
    const sourceRefs = sourceRefsFromChunks(Array.from(refsMap.values()))
    const hasMore = candidates.length > added.length
    const verification = validateExpandedChildren(children, sourceRefs)
    return {
      data: {
        nodeText,
        path: nodePath,
        children,
        addedCount: children.length,
        hasMore
      },
      sourceRefs,
      agent: {
        name: 'RAG Map Agent', version: VERSION, mode: 'expand', verified: verification.ok, errors: verification.errors, stats: { added: children.length, remaining: Math.max(0, candidates.length - added.length), refsUsed: verification.refsUsed },
        trace: [
          { step: 'plan', title: '锁定分支', detail: `以“${nodeText}”及 ${nodePath.length} 级路径构造扩展查询，过滤已有 ${existingChildren.length} 个子节点` },
          { step: 'retrieve', title: '检索候选', detail: `BM25 召回 ${hits.length} 个相关章节，锁定 ${targetChunk ? '“' + targetChunk.heading + '”' : '无匹配章节'}` },
          { step: 'expand', title: '增量扩展', detail: `只新增 ${children.length} 个子节点，保留原节点与 uid；${hasMore ? '还有更多可继续扩展' : '暂无更多可扩展要点'}` },
          { step: 'verify', title: '校验引用', detail: verification.ok ? '新增节点全部带可解析 sourceRefs，且未与 existingChildren 重复' : verification.errors.join('；') }
        ]
      },
      meta: { nodeText, path: nodePath, elapsedMs: Date.now() - startedAt }
    }
  }

  function validateExpandedChildren(children, refs) {
    const refIds = new Set((refs || []).map(ref => ref.id))
    const errors = []
    const texts = new Set()
    children.forEach(child => {
      const text = normalizeText(child.data && child.data.text)
      if (!text) errors.push('新增节点缺少 text')
      if (texts.has(text)) errors.push(`新增节点重复: ${text}`)
      texts.add(text)
      const childRefs = (child.data && child.data.sourceRefs) || []
      if (!childRefs.length) errors.push(`新增节点缺少 sourceRefs: ${text}`)
      childRefs.forEach(refId => { if (!refIds.has(refId)) errors.push(`sourceRefs 悬空: ${refId}`) })
    })
    return { ok: errors.length === 0, errors, refsUsed: Array.from(new Set(children.flatMap(child => child.data.sourceRefs || []))) }
  }

  return {
    VERSION,
    corpusDir,
    chunks,
    documents,
    index,
    tokenize,
    retrieve,
    plan,
    generate,
    followup,
    expand,
    validateMindMap,
    validateAnswer
  }
}

module.exports = {
  VERSION,
  DEFAULT_CORPUS_DIR,
  RagError,
  normalizeText,
  stripMarkup,
  tokenize,
  parseMarkdown,
  loadCorpus,
  createIndex,
  createRagEngine
}
