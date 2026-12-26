'use strict'

/**
 * Local AI companion service for mind-map-vue2.
 *
 * Existing routes:
 *   GET  /ai/test
 *   POST /ai/chat  (streaming proxy to a configured OpenAI-compatible endpoint)
 *
 * RAG routes (offline by default, no API key required):
 *   POST /api/rag/generate  { theme, maxBranches? } -> SimpleMindMap root node JSON
 *   POST /api/rag/followup  { nodeText, path, question } -> cited answer
 *   POST /api/rag/expand    { nodeText, path, existingChildren? } -> incremental children
 *   GET  /api/rag/health
 *
 * Run: npm run ai:serve (port 3456, override with AI_PORT).
 */

const express = require('express')
const axios = require('axios')
const { createRagEngine, RagError, VERSION } = require('./rag-core')

const DEFAULT_PORT = Number(process.env.AI_PORT || process.env.PORT || 3456)

function sendRagError(res, error) {
  if (error instanceof RagError) {
    return res.status(error.code || 400).json({ code: error.code || 400, msg: error.message })
  }
  console.error('[rag] unexpected error:', error)
  return res.status(500).json({ code: 500, msg: 'RAG 服务内部错误' })
}

function createApp(options = {}) {
  const app = express()
  const engine = options.ragEngine || createRagEngine()

  app.use(express.json({ limit: '2mb' }))
  app.use(express.urlencoded({ extended: true }))

  // Allow the Vue dev server (8080) or a file:// page to call the local service.
  app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*')
    res.header('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
    res.header('Access-Control-Allow-Headers', 'Content-Type,Authorization')
    if (req.method === 'OPTIONS') return res.sendStatus(204)
    next()
  })

  // Existing AI proxy routes used by AiCreate.vue / AiChat.vue.
  app.get('/ai/test', (req, res) => {
    res.json({ code: 0, data: null, msg: '连接成功' }).end()
  })

  app.post('/ai/chat', async (req, res, next) => {
    res.setHeader('Content-Type', 'text/event-stream')
    res.setHeader('Cache-Control', 'no-cache')
    res.setHeader('Connection', 'keep-alive')

    const { api, method = 'POST', headers = {}, data } = req.body

    try {
      const response = await axios({
        url: api,
        method,
        headers,
        data,
        responseType: 'stream'
      })
      response.data.pipe(res)
    } catch (error) {
      next(error)
    }
  })

  // RAG service health and corpus stats.
  app.get('/api/rag/health', (req, res) => {
    res.json({
      code: 0,
      msg: 'ok',
      data: {
        version: VERSION,
        documents: engine.documents.length,
        chunks: engine.chunks.length,
        offline: true
      }
    })
  })

  // Theme -> SimpleMindMap root node JSON with per-node sourceRefs.
  app.post('/api/rag/generate', (req, res) => {
    try {
      const body = req.body || {}
      const result = engine.generate(body.theme, {
        maxBranches: body.maxBranches,
        pointsPerBranch: body.pointsPerBranch
      })
      res.json({
        code: 0,
        msg: 'ok',
        data: result.root,
        sourceRefs: result.sourceRefs,
        agent: result.agent,
        meta: result.meta
      })
    } catch (error) {
      sendRagError(res, error)
    }
  })

  // Node-selected follow-up: the client must send the selected text + full path.
  app.post('/api/rag/followup', (req, res) => {
    try {
      const result = engine.followup(req.body || {})
      res.json({
        code: 0,
        msg: 'ok',
        data: result.data,
        sourceRefs: result.sourceRefs,
        agent: result.agent,
        meta: result.meta
      })
    } catch (error) {
      sendRagError(res, error)
    }
  })

  // Selected-branch incremental expansion. Only new children are returned.
  app.post('/api/rag/expand', (req, res) => {
    try {
      const result = engine.expand(req.body || {})
      res.json({
        code: 0,
        msg: 'ok',
        data: result.data,
        sourceRefs: result.sourceRefs,
        agent: result.agent,
        meta: result.meta
      })
    } catch (error) {
      sendRagError(res, error)
    }
  })

  return app
}

if (require.main === module) {
  const app = createApp()
  app.listen(DEFAULT_PORT, () => {
    const engine = createRagEngine()
    console.log(`[mind-map] AI companion service listening on http://localhost:${DEFAULT_PORT}`)
    console.log(`[rag] corpus: ${engine.documents.length} documents / ${engine.chunks.length} sections`)
    console.log(`[rag] try POST http://localhost:${DEFAULT_PORT}/api/rag/generate {"theme":"RAG 与 AI Agent"}`)
  })
}

module.exports = { createApp, DEFAULT_PORT }
