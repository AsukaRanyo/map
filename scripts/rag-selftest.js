'use strict'

/**
 * Run with: npm run rag:test
 * Verifies the offline engine, all RAG HTTP endpoints, sourceRefs integrity,
 * follow-up context (nodeText + path), and non-duplicating branch expansion.
 */

const assert = require('assert')
const axios = require('axios')
const { createApp } = require('./ai')
const { createRagEngine } = require('./rag-core')

let passed = 0
function check(condition, message) {
  assert.ok(condition, message)
  passed++
}

function walk(node, visitor, path = []) {
  visitor(node, path)
  ;(node.children || []).forEach(child => walk(child, visitor, path.concat(node.data.text)))
}

async function main() {
  const engine = createRagEngine()
  check(engine.documents.length >= 7, 'corpus should have at least 7 documents')
  check(engine.chunks.length >= 30, 'corpus should have at least 30 section chunks')

  const app = createApp({ ragEngine: engine })
  const server = await new Promise(resolve => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
  })
  const port = server.address().port
  const client = axios.create({ baseURL: `http://127.0.0.1:${port}`, timeout: 10000 })

  try {
    const health = await client.get('/api/rag/health')
    check(health.data.code === 0 && health.data.data.chunks === engine.chunks.length, 'health returns corpus stats')

    const legacy = await client.get('/ai/test')
    check(legacy.data.code === 0 && legacy.data.msg === '连接成功', 'legacy /ai/test still works')

    const theme = 'RAG 与 AI Agent'
    const generation = await client.post('/api/rag/generate', { theme, maxBranches: 4 })
    const body = generation.data
    check(body.code === 0 && body.msg === 'ok', 'generate envelope')
    check(body.data && body.data.data && body.data.data.text === theme, 'generate.data is SimpleMindMap root node JSON')
    check(Array.isArray(body.data.children) && body.data.children.length === 4, 'generate returns 4 root branches')
    check(body.agent && body.agent.verified === true, 'generate agent validation passes')
    check(Array.isArray(body.agent.trace) && body.agent.trace.map(item => item.step).join(',') === 'plan,retrieve,compose,verify', 'generate trace has plan/retrieve/compose/verify')
    check(body.sourceRefs.length === 4, 'four sourceRefs are returned for four branches')
    const refIds = new Set(body.sourceRefs.map(ref => ref.id))
    body.sourceRefs.forEach(ref => {
      check(ref.id && ref.title && ref.heading && ref.file && ref.excerpt, 'sourceRef has complete metadata')
    })

    let nodeCount = 0
    walk(body.data, (node, path) => {
      nodeCount++
      check(node.data.uid && node.data.text, 'every node has uid/text')
      check(Array.isArray(node.data.sourceRefs) && node.data.sourceRefs.length > 0, 'every generated node carries sourceRefs')
      node.data.sourceRefs.forEach(id => check(refIds.has(id), `sourceRef ${id} resolves`))
      if (path.length) check(node.data.text !== path[path.length - 1], 'parent/child text are not identical')
    })
    check(nodeCount === 13, 'generated map has 13 nodes (root + 4 branches + 8 points)')

    // Validation checks on a mutated tree: a dangling sourceRef must fail.
    const broken = JSON.parse(JSON.stringify(body.data))
    broken.children[0].data.sourceRefs = ['missing#99']
    check(engine.validateMindMap(broken, body.sourceRefs).ok === false, 'validator detects dangling sourceRefs')

    // Empty theme -> HTTP 400 envelope.
    let emptyStatus = 0
    try {
      await client.post('/api/rag/generate', { theme: '   ' })
    } catch (error) {
      emptyStatus = error.response && error.response.status
    }
    check(emptyStatus === 400, 'empty theme returns HTTP 400')

    const branch = body.data.children.find(item => item.data.text === 'RAG 的基本流程') || body.data.children[0]
    const branchText = branch.data.text
    const path = [theme, branchText]
    const existingChildren = branch.children.map(child => child.data.text)

    const followup = await client.post('/api/rag/followup', {
      nodeText: branchText,
      path,
      question: '如何减少引用幻觉？'
    })
    check(followup.data.code === 0, 'followup envelope')
    check(followup.data.data.answer.includes('引用幻觉'), 'followup answer contains the matching evidence')
    check(followup.data.data.answer.includes(branchText) && followup.data.data.answer.includes(theme), 'followup answer echoes nodeText/path context')
    check(followup.data.sourceRefs.length > 0, 'followup returns sourceRefs')
    check(followup.data.agent.verified === true, 'followup citation validation passes')
    check(followup.data.agent.trace.some(item => item.step === 'plan'), 'followup trace has a plan step')

    let missingContextStatus = 0
    try {
      await client.post('/api/rag/followup', { question: '缺少选中节点' })
    } catch (error) {
      missingContextStatus = error.response && error.response.status
    }
    check(missingContextStatus === 400, 'followup without nodeText is rejected')

    const expand1 = await client.post('/api/rag/expand', {
      nodeText: branchText,
      path,
      existingChildren
    })
    const added1 = expand1.data.data.children
    check(expand1.data.code === 0 && added1.length === 2, 'first expansion returns two new children')
    check(added1.every(child => !existingChildren.includes(child.data.text)), 'first expansion skips existing children')
    check(added1.every(child => child.data.uid && child.data.sourceRefs.length > 0), 'expanded children have uid and sourceRefs')
    check(expand1.data.data.hasMore === true, 'first expansion reports hasMore')
    check(expand1.data.agent.verified === true, 'expand validation passes')
    const expandRefs = new Set(expand1.data.sourceRefs.map(ref => ref.id))
    added1.forEach(child => child.data.sourceRefs.forEach(id => check(expandRefs.has(id), 'expanded sourceRef resolves')))
    check(new Set(added1.map(child => child.data.uid)).size === added1.length, 'expanded uids are unique')

    const expand2 = await client.post('/api/rag/expand', {
      nodeText: branchText,
      path,
      existingChildren: existingChildren.concat(added1.map(child => child.data.text))
    })
    const added2 = expand2.data.data.children
    check(added2.length === 1, 'second expansion adds the remaining one point')
    const known = existingChildren.concat(added1.map(child => child.data.text))
    check(added2.every(child => !known.includes(child.data.text)), 'second expansion skips all known children')
    check(expand2.data.data.hasMore === false, 'second expansion reports no more')
    check(new Set(existingChildren.concat(added1.map(child => child.data.text), added2.map(child => child.data.text))).size === existingChildren.length + 3, 'incremental children never duplicate')

    const expand3 = await client.post('/api/rag/expand', {
      nodeText: branchText,
      path,
      existingChildren: known.concat(added2.map(child => child.data.text))
    })
    check(expand3.data.data.children.length === 0 && expand3.data.data.hasMore === false, 'exhausted branch returns empty children')

    // Other corpus domains are routed by the query planner.
    for (const otherTheme of ['AI Agent 的规划与反思', '软件测试与质量工程', 'Vue 2 与 Element UI', 'UE5 关卡工具链']) {
      const round = await client.post('/api/rag/generate', { theme: otherTheme, maxBranches: 3 })
      check(round.data.code === 0 && round.data.agent.verified === true, `planner/generator handles: ${otherTheme}`)
      check(round.data.data.children.length === 3, `theme gets three branches: ${otherTheme}`)
    }

    console.log(`RAG selftest passed: ${passed} checks; ${engine.documents.length} documents, ${engine.chunks.length} chunks`)
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
