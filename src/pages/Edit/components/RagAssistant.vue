<template>
  <div class="ragAssistant">
    <el-button
      class="ragFab"
      type="primary"
      round
      icon="el-icon-magic-stick"
      @click="drawerVisible = true"
    >
      RAG 导图
    </el-button>

    <el-drawer
      title="RAG 知识导图助手"
      :visible.sync="drawerVisible"
      direction="rtl"
      size="480px"
      :append-to-body="true"
      :wrapper-closable="true"
      @open="onDrawerOpen"
    >
      <div class="ragDrawerBody" :class="{ isDark }">
        <div class="ragHero">
          <div class="ragHeroTitle">RAG + AI Agent 导图助手</div>
          <p class="ragHeroDesc">
            主题生成 → BM25 检索 → sourceRefs 溯源 → 节点追问 → 分支增量扩展
          </p>
          <div v-if="health" class="ragHealth">
            本地知识库 {{ health.documents }} 篇 / {{ health.chunks }} 个章节 · 离线可用
          </div>
          <div v-else class="ragOffline">
            未连接到 RAG 服务，请先在 web 目录运行：npm run ai:serve
          </div>
        </div>

        <el-card shadow="never" class="ragPanel">
          <div slot="header" class="ragPanelHeader">
            <span>1. 主题生成导图</span>
            <el-tag size="mini" type="primary">RAG</el-tag>
          </div>
          <el-input
            v-model="theme"
            placeholder="例如：RAG 与 AI Agent"
            clearable
            @keyup.enter.native="generateByTheme"
          />
          <div class="ragSliderRow">
            <span>一级分支数</span>
            <el-slider
              v-model="maxBranches"
              :min="2"
              :max="6"
              :step="1"
              :show-stops="true"
            />
            <span class="ragSliderValue">{{ maxBranches }}</span>
          </div>
          <el-button
            type="primary"
            icon="el-icon-magic-stick"
            :loading="generating"
            @click="generateByTheme"
          >
            主题生成导图
          </el-button>
          <div class="ragHint">
            会替换当前画布；每个节点附带 sourceRefs，可在下方查看证据。
          </div>
        </el-card>

        <el-card shadow="never" class="ragPanel">
          <div slot="header" class="ragPanelHeader">
            <span>2. 选中节点追问 / 分支扩展</span>
            <el-tag size="mini" type="info">Agent</el-tag>
          </div>
          <div class="ragPickRow">
            <span class="ragPickHint">选择上下文：nodeText + path</span>
            <el-button
              size="mini"
              type="text"
              class="ragChooseNodeBtn"
              icon="el-icon-pointer"
              @click="chooseNode"
            >
              {{ selectedNodeText ? '更换节点' : '去画布选择节点' }}
            </el-button>
          </div>
          <div v-if="selectedNodeText" class="ragSelectedBox">
            <div class="ragSelectedTop">
              <span class="ragSelectedLabel">当前选中</span>
              <span class="ragSelectedHint">nodeText + path</span>
            </div>
            <div class="ragSelectedText">{{ selectedNodeText }}</div>
            <div class="ragSelectedPath">路径：{{ selectedPathLabel }}</div>
          </div>
          <div v-else class="ragEmptyTip">
            在画布上点选一个节点，然后在这里追问或增量扩展其分支。
          </div>
          <el-input
            v-model="question"
            type="textarea"
            :rows="3"
            :disabled="!selectedNodeText"
            placeholder="基于选中节点提问，例如：如何减少引用幻觉？（Ctrl+Enter 发送）"
            @keyup.ctrl.enter.native="askFollowup"
          />
          <div class="ragButtons">
            <el-button
              type="primary"
              size="small"
              :loading="asking"
              :disabled="!selectedNodeText"
              @click="askFollowup"
            >
              追问
            </el-button>
            <el-button
              size="small"
              :loading="expanding"
              :disabled="!selectedNodeText"
              @click="expandSelectedBranch"
            >
              增量扩展分支
            </el-button>
          </div>
          <div v-if="lastExpandMessage" class="ragExpandStatus">
            {{ lastExpandMessage }}
          </div>
          <div class="ragHint">
            追问会携带 nodeText + path；扩展只新增子节点，不重建整张画布。
          </div>
        </el-card>

        <el-card v-if="answer" shadow="never" class="ragPanel">
          <div slot="header" class="ragPanelHeader">
            <span>Agent 回答</span>
            <el-tag size="mini" type="success">有证据</el-tag>
          </div>
          <div class="ragAnswer">{{ answer }}</div>
        </el-card>

        <el-card v-if="sourceRefs.length" shadow="never" class="ragPanel">
          <div slot="header" class="ragPanelHeader">
            <span>sourceRefs 证据溯源</span>
            <el-tag size="mini" type="success">{{ sourceRefs.length }} 条</el-tag>
          </div>
          <div class="ragSourceList">
            <div
              v-for="(ref, index) in sourceRefs"
              :key="ref.id + '-' + index"
              class="ragSourceItem"
            >
              <div class="ragSourceTitle">
                <span class="ragSourceNum">[{{ index + 1 }}]</span>
                {{ ref.title }} · {{ ref.heading }}
              </div>
              <div class="ragSourceMeta">
                {{ ref.file }} · {{ ref.id }} · score {{ ref.score }}
              </div>
              <div class="ragSourceExcerpt">{{ ref.excerpt }}</div>
            </div>
          </div>
        </el-card>

        <el-card v-if="agentTrace.length" shadow="never" class="ragPanel">
          <div slot="header" class="ragPanelHeader">
            <span>Agent 执行轨迹</span>
            <el-tag size="mini" type="warning">{{ agentTrace.length }} 步</el-tag>
          </div>
          <el-timeline class="ragTimeline">
            <el-timeline-item
              v-for="(step, index) in agentTrace"
              :key="step.step + '-' + index"
              :timestamp="step.step"
              placement="top"
            >
              <div class="ragTraceTitle">{{ step.title }}</div>
              <div class="ragTraceDetail">{{ step.detail }}</div>
            </el-timeline-item>
          </el-timeline>
        </el-card>

        <div v-if="error" class="ragError">
          <i class="el-icon-warning-outline"></i>
          {{ error }}
        </div>
      </div>
    </el-drawer>
  </div>
</template>

<script>
import { mapState } from 'vuex'
import { generateMindMap, followupRag, expandBranch, getRagHealth } from '@/api/rag'

export default {
  name: 'RagAssistant',
  props: {
    mindMap: {
      type: Object,
      default: null
    }
  },
  data() {
    return {
      drawerVisible: false,
      theme: 'RAG 与 AI Agent',
      maxBranches: 4,
      generating: false,
      selectedNodeText: '',
      selectedPath: [],
      selectedNodeUid: '',
      question: '',
      asking: false,
      expanding: false,
      waitingForNode: false,
      answer: '',
      sourceRefs: [],
      agentTrace: [],
      lastExpandMessage: '',
      error: '',
      health: null
    }
  },
  computed: {
    ...mapState({
      isDark: state => state.localConfig.isDark
    }),
    selectedPathLabel() {
      return this.selectedPath.length ? this.selectedPath.join(' → ') : '—'
    }
  },
  created() {
    this.$bus.$on('node_active', this.onNodeActive)
  },
  mounted() {
    this.loadHealth()
  },
  beforeDestroy() {
    this.$bus.$off('node_active', this.onNodeActive)
  },
  methods: {
    plainText(value) {
      if (!value) return ''
      if (typeof document === 'undefined') {
        return String(value).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
      }
      const div = document.createElement('div')
      div.innerHTML = String(value)
      return (div.textContent || '').replace(/\s+/g, ' ').trim()
    },

    onNodeActive(node, activeNodes) {
      const list = Array.isArray(activeNodes) ? activeNodes : []
      const selected = list[0]
      if (!selected || !selected.getData) {
        this.clearSelection()
        return
      }
      const uid = selected.getData('uid') || ''
      const text = this.plainText(selected.getData('text'))
      if (!uid || !text) {
        this.clearSelection()
        return
      }
      if (this.selectedNodeUid && this.selectedNodeUid !== uid) {
        this.answer = ''
        this.sourceRefs = []
        this.agentTrace = []
        this.lastExpandMessage = ''
      }
      const ancestors =
        typeof selected.getAncestorNodes === 'function'
          ? selected.getAncestorNodes()
          : []
      this.selectedPath = [...ancestors, selected]
        .map(item => this.plainText(item.getData('text')))
        .filter(Boolean)
      this.selectedNodeText = text
      this.selectedNodeUid = uid
      this.lastExpandMessage = ''
      if (this.waitingForNode) {
        this.waitingForNode = false
        this.drawerVisible = true
      }
    },

    clearSelection() {
      this.selectedNodeText = ''
      this.selectedPath = []
      this.selectedNodeUid = ''
    },

    findNodeByUid(node, uid) {
      if (!node || !uid) return null
      if (node.data && node.data.uid === uid) return node
      const children = node.children || []
      for (const child of children) {
        const found = this.findNodeByUid(child, uid)
        if (found) return found
      }
      return null
    },

    async loadHealth() {
      try {
        const response = await getRagHealth()
        this.health = response.data || null
      } catch (error) {
        this.health = null
      }
    },

    onDrawerOpen() {
      this.loadHealth()
    },

    chooseNode() {
      this.waitingForNode = true
      this.drawerVisible = false
      this.$message.info('请在画布上点选一个节点，选中后会自动回到 RAG 助手')
    },

    async generateByTheme() {
      if (this.generating) return
      const theme = String(this.theme || '').trim()
      if (!theme) {
        this.$message.warning('请输入要生成导图的主题')
        return
      }
      this.generating = true
      this.error = ''
      this.answer = ''
      this.sourceRefs = []
      this.agentTrace = []
      this.lastExpandMessage = ''
      this.clearSelection()
      try {
        const response = await generateMindMap(theme, {
          maxBranches: this.maxBranches
        })
        this.mindMap.setData(response.data)
        if (this.mindMap.renderer && this.mindMap.renderer.setRootNodeCenter) {
          this.mindMap.renderer.setRootNodeCenter()
        }
        this.sourceRefs = response.sourceRefs || []
        this.agentTrace = (response.agent && response.agent.trace) || []
        this.$message.success(
          `已生成 ${response.data.children ? response.data.children.length : 0} 个分支，${this.sourceRefs.length} 条证据可溯源`
        )
      } catch (error) {
        this.error = error && error.message ? error.message : String(error)
        this.$message.error(this.error)
      } finally {
        this.generating = false
      }
    },

    async askFollowup() {
      if (this.asking) return
      if (!this.selectedNodeText) {
        this.$message.warning('请先在画布上选择节点')
        return
      }
      const question = String(this.question || '').trim()
      if (!question) {
        this.$message.warning('请输入追问内容')
        return
      }
      this.asking = true
      this.error = ''
      this.lastExpandMessage = ''
      try {
        const response = await followupRag({
          nodeText: this.selectedNodeText,
          path: this.selectedPath.slice(),
          question
        })
        this.answer = response.data && response.data.answer ? response.data.answer : ''
        this.sourceRefs = response.sourceRefs || []
        this.agentTrace = (response.agent && response.agent.trace) || []
      } catch (error) {
        this.error = error && error.message ? error.message : String(error)
        this.$message.error(this.error)
      } finally {
        this.asking = false
      }
    },

    async expandSelectedBranch() {
      if (this.expanding) return
      if (!this.selectedNodeText) {
        this.$message.warning('请先在画布上选择分支')
        return
      }
      this.expanding = true
      this.error = ''
      this.answer = ''
      this.lastExpandMessage = ''
      try {
        const dataTree = this.mindMap.getData()
        const selectedData = this.findNodeByUid(dataTree, this.selectedNodeUid)
        const existingChildren = (selectedData && selectedData.children ? selectedData.children : [])
          .map(child => this.plainText(child.data && child.data.text))
          .filter(Boolean)
        const response = await expandBranch({
          nodeText: this.selectedNodeText,
          path: this.selectedPath.slice(),
          existingChildren,
          maxChildren: 2
        })
        const children = (response.data && response.data.children) || []
        this.sourceRefs = response.sourceRefs || []
        this.agentTrace = (response.agent && response.agent.trace) || []
        if (!children.length) {
          this.lastExpandMessage = response.data && response.data.hasMore
            ? '还有更多内容可扩展，请继续点击。'
            : '该分支暂无更多可扩展的要点。'
          return
        }
        const currentData = this.mindMap.getData()
        const target = this.findNodeByUid(currentData, this.selectedNodeUid)
        if (!target) {
          throw new Error('未找到当前选中的节点，请重新选中后再试')
        }
        if (!Array.isArray(target.children)) target.children = []
        target.children.push(...children)
        this.mindMap.updateData(currentData)
        this.lastExpandMessage =
          `已新增 ${children.length} 个子节点` +
          (response.data && response.data.hasMore ? '，还有更多可继续扩展' : '，已暂无更多要点')
        this.$message.success(this.lastExpandMessage)
      } catch (error) {
        this.error = error && error.message ? error.message : String(error)
        this.$message.error(this.error)
      } finally {
        this.expanding = false
      }
    }
  }
}
</script>

<style lang="less" scoped>
.ragAssistant {
  .ragFab {
    position: fixed;
    right: 18px;
    bottom: 72px;
    z-index: 3000;
    box-shadow: 0 6px 18px rgba(64, 158, 255, 0.35);
    padding: 11px 18px;
    font-weight: 600;
  }
}

.ragDrawerBody {
  padding: 0 18px 28px;
  box-sizing: border-box;
  color: #303133;

  &.isDark {
    color: #e6e9ee;
    .ragHeroTitle,
    .ragSelectedText,
    .ragTraceTitle {
      color: #e6e9ee;
    }
    .ragHeroDesc,
    .ragSelectedPath,
    .ragEmptyTip,
    .ragHint,
    .ragSourceMeta,
    .ragSourceExcerpt,
    .ragTraceDetail {
      color: #aeb7c2;
    }
  }
}

.ragHero {
  padding: 4px 0 12px;

  .ragHeroTitle {
    font-size: 18px;
    font-weight: 700;
    color: #1f3864;
    margin-bottom: 6px;
  }

  .ragHeroDesc {
    margin: 0;
    color: #68768a;
    font-size: 12px;
    line-height: 1.7;
  }

  .ragHealth,
  .ragOffline {
    margin-top: 8px;
    padding: 6px 9px;
    border-radius: 6px;
    background: #eef7ee;
    color: #137333;
    font-size: 12px;
  }

  .ragOffline {
    background: #fff7e6;
    color: #a46500;
  }
}

.ragPanel {
  margin-top: 14px;
  border-radius: 8px;

  /deep/ .el-card__header {
    padding: 10px 14px;
  }

  /deep/ .el-card__body {
    padding: 14px;
  }
}

.ragPanelHeader {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 13px;
  font-weight: 600;
}

.ragSliderRow {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 10px 0 4px;
  font-size: 12px;
  color: #68768a;

  .el-slider {
    flex: 1;
    margin: 0 6px;
  }

  .ragSliderValue {
    min-width: 16px;
    text-align: right;
    color: #409eff;
    font-weight: 600;
  }
}

.ragHint {
  margin-top: 9px;
  color: #8a93a2;
  font-size: 11px;
  line-height: 1.6;
}

.ragSelectedBox {
  background: #f4f8fd;
  border: 1px solid #dce8f6;
  border-radius: 6px;
  padding: 10px;
  margin-bottom: 10px;
}

.ragPickRow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
  min-height: 24px;
}

.ragPickHint {
  color: #8a93a2;
  font-size: 11px;
}

.ragSelectedTop {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 4px;
}

.ragSelectedLabel {
  color: #2e75b6;
  font-size: 12px;
  font-weight: 600;
}

.ragSelectedHint {
  color: #9aa6b7;
  font-size: 10px;
}

.ragSelectedText {
  color: #23334a;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.5;
  word-break: break-word;
}

.ragSelectedPath {
  margin-top: 4px;
  color: #7a8799;
  font-size: 11px;
  line-height: 1.5;
  word-break: break-word;
}

.ragEmptyTip {
  padding: 12px;
  border: 1px dashed #cddceb;
  border-radius: 6px;
  color: #7a8799;
  font-size: 12px;
  line-height: 1.6;
  margin-bottom: 10px;
}

.ragButtons {
  margin-top: 10px;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.ragExpandStatus {
  margin-top: 8px;
  color: #137333;
  background: #eaf6ed;
  border-radius: 5px;
  padding: 6px 9px;
  font-size: 12px;
  line-height: 1.5;
}

.ragAnswer {
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 13px;
  line-height: 1.75;
  color: #3a4658;
}

.ragSourceList {
  max-height: 330px;
  overflow-y: auto;
  padding-right: 4px;
}

.ragSourceItem {
  padding: 8px 0;
  border-bottom: 1px dashed #e8edf4;

  &:last-child {
    border-bottom: none;
  }
}

.ragSourceTitle {
  color: #23334a;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.5;
}

.ragSourceNum {
  color: #409eff;
  margin-right: 3px;
}

.ragSourceMeta {
  margin-top: 2px;
  color: #8a93a2;
  font-size: 10px;
  line-height: 1.5;
  word-break: break-all;
}

.ragSourceExcerpt {
  margin-top: 3px;
  color: #68768a;
  font-size: 11px;
  line-height: 1.6;
  word-break: break-word;
}

.ragTimeline {
  padding-left: 2px;

  .ragTraceTitle {
    color: #23334a;
    font-size: 12px;
    font-weight: 600;
  }

  .ragTraceDetail {
    margin-top: 2px;
    color: #68768a;
    font-size: 11px;
    line-height: 1.6;
    word-break: break-word;
  }
}

.ragError {
  margin-top: 12px;
  padding: 9px 10px;
  border-radius: 6px;
  background: #fdecea;
  color: #b3261e;
  font-size: 12px;
  line-height: 1.6;
}
</style>
