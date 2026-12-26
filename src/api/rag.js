import axios from 'axios'

// The local companion service runs on 3456 by default. Override with
// VUE_APP_RAG_BASE_URL when the service is hosted elsewhere.
const RAG_BASE_URL = (
  process.env.VUE_APP_RAG_BASE_URL || 'http://localhost:3456'
).replace(/\/$/, '')

const client = axios.create({
  baseURL: RAG_BASE_URL,
  timeout: 30000,
  headers: {
    'Content-Type': 'application/json'
  }
})

const unwrap = promise => {
  return promise
    .then(response => {
      const body = response.data
      if (!body || body.code !== 0) {
        throw new Error((body && body.msg) || 'RAG 服务返回异常')
      }
      return body
    })
    .catch(error => {
      if (error && error.response && error.response.data) {
        const body = error.response.data
        throw new Error(body.msg || body.message || 'RAG 请求失败')
      }
      if (error && error.code === 'ECONNABORTED') {
        throw new Error('RAG 请求超时，请稍后重试')
      }
      throw error instanceof Error
        ? error
        : new Error(String(error && error.message ? error.message : error))
    })
}

/**
 * Generate a SimpleMindMap root node from a theme.
 * Response: { data: rootNode, sourceRefs, agent, meta }
 */
export function generateMindMap(theme, options = {}) {
  const text = String(theme || '').trim()
  if (!text) {
    return Promise.reject(new Error('请输入要生成导图的主题'))
  }
  return unwrap(
    client.post('/api/rag/generate', {
      theme: text,
      maxBranches: options.maxBranches || 4,
      pointsPerBranch: options.pointsPerBranch
    })
  )
}

/**
 * Ask a follow-up question about the selected node.
 * Always sends nodeText + path so retrieval keeps the branch context.
 */
export function followupRag({ nodeText, path = [], question }) {
  const text = String(nodeText || '').trim()
  const q = String(question || '').trim()
  if (!text) {
    return Promise.reject(new Error('请先在画布上选择节点'))
  }
  if (!q) {
    return Promise.reject(new Error('请输入追问内容'))
  }
  return unwrap(
    client.post('/api/rag/followup', {
      nodeText: text,
      path: Array.isArray(path) ? path : [],
      question: q
    })
  )
}

/**
 * Expand the selected branch incrementally.
 * existingChildren is used by the server to avoid duplicate children.
 */
export function expandBranch({ nodeText, path = [], existingChildren = [], maxChildren = 2 }) {
  const text = String(nodeText || '').trim()
  if (!text) {
    return Promise.reject(new Error('请先在画布上选择分支'))
  }
  return unwrap(
    client.post('/api/rag/expand', {
      nodeText: text,
      path: Array.isArray(path) ? path : [],
      existingChildren: Array.isArray(existingChildren) ? existingChildren : [],
      maxChildren
    })
  )
}

export function getRagHealth() {
  return unwrap(client.get('/api/rag/health'))
}

export { RAG_BASE_URL }
