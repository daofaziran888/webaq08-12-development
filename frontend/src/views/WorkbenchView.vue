<template>
  <section class="page" :data-module="meta.key">
    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <button class="btn primary" data-testid="open-create" type="button" @click="openCreate">
          登记{{ meta.entity }}
        </button>
        <button class="btn" data-testid="export" type="button" @click="exportRows">
          导出{{ meta.name }}清单
        </button>
      </div>
    </header>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
    </div>

    <!-- Cross-module interaction panel -->
    <details class="cross-module-panel" open>
      <summary class="cm-header">跨模块数据流 · 安全审计 {{ crossState.length > 0 ? `(${crossState.length}项)` : '' }}</summary>
      <div class="cm-body">
        <div v-for="item in crossState" :key="item.key" class="cm-item" :class="item.severity">
          <span class="cm-label">{{ item.label }}</span>
          <span class="cm-value">{{ item.value }}</span>
          <span v-if="item.action" class="cm-action">
            <button class="link" type="button" @click="runCrossAction(item)">{{ item.action }}</button>
          </span>
        </div>
        <div v-if="!crossState.length" class="cm-empty">当前模块暂无跨模块数据流提示</div>
      </div>
    </details>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">
        {{ item.status }}：{{ item.count }}
      </span>
    </p>

    <form class="filter-bar" @submit.prevent="reload">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
    </form>

    <!-- 补送复核专用入口：点击才动态加载复核资源，普通分发列表冷开不下载 -->
    <section v-if="showReviewEntry" class="review-entry" data-testid="redelivery-entry">
      <button class="btn primary" data-testid="open-redelivery" type="button" @click="openRedeliveryPanel">
        打开补送复核
      </button>
      <p class="page-desc">签收争议、签收更正、补送移交与实办接办在复核面板内办理，资源首次打开时才加载。</p>
      <component
        :is="redeliveryPanel"
        v-if="reviewLoaded"
        :module-key="(meta.key as 'distribution' | 'archive')"
        @refresh="reload"
      />
    </section>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-for="column in meta.fields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="String(row.id)" :data-testid="`row-${row.id}`" :data-status="String(row.status)">
          <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '—' }}</td>
          <td>{{ row.status }}</td>
          <td class="row-actions">
            <button
              v-for="action in meta.actions"
              :key="action"
              class="link"
              type="button"
              :data-testid="`action-${row.id}-${action}`"
              @click="runAction(action, row)"
            >
              {{ action }}
            </button>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="meta.fields.length + 2" class="empty-state">
            暂无{{ meta.name }}数据，可先登记{{ meta.entity }}
          </td>
        </tr>
      </tbody>
    </table></div>

    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记{{ meta.entity }}</h3>
        <label v-for="field in meta.fields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="createValues[field]" :data-testid="`create-${field}`" :required="meta.fields.slice(0, 3).includes(field)" />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="creating">
            {{ creating ? '提交中…' : '确认登记' }}
          </button>
        </div>
      </form>
    </div>

    <div v-if="reviewForm" class="modal-backdrop" data-testid="review-form">
      <form class="modal" @submit.prevent="submitReviewAction">
        <h3>{{ reviewForm.title }}</h3>
        <p v-if="reviewForm.hint" class="page-desc">{{ reviewForm.hint }}</p>
        <label v-for="field in reviewForm.fields" :key="field.key" class="create-field">
          <span>{{ field.label }}</span>
          <input
            v-model="field.value"
            :data-testid="`review-form-${field.key}`"
            :type="field.type ?? 'text'"
            :required="field.required"
          />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="reviewForm = null">取消</button>
          <button class="btn primary" data-testid="review-form-submit" type="submit">确认办理</button>
        </div>
      </form>
    </div>

    <footer class="page-foot">
      <span>共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="crossMessage" class="cross-info">{{ crossMessage }}</span>
      <span v-if="errorMessage" class="error-text">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref } from 'vue'

import {
  createEntry,
  downloadEntries,
  listEntries,
  moduleMeta,
  runAction as applyAction,
} from '@/api/local-service'
import type { EntryRow } from '@/data/types'
import { registerNormalReceipt } from '@/domain/distribution'
import {
  canPublishAfterApproval,
  checkProofingBeforeApproval,
  triggerArchiveAfterPublish,
  checkReferencedRetractions,
  updatePublishAfterRetract,
  verifyApprovalChain,
  getCrossModuleDashboard,
  syncArchiveCopiesFromDistribution,
  monthlyStatistics,
} from '@/domain/cross-module'

const props = defineProps<{ moduleKey: string }>()
const meta = moduleMeta(props.moduleKey)
const rows = ref<EntryRow[]>([])
const total = ref(0)
const errorMessage = ref('')
const crossMessage = ref('')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const showCreate = ref(false)
const creating = ref(false)
const createValues = ref<Record<string, string>>({})

// 补送复核专用资源：只在点击「打开补送复核」时才动态 import，生产构建切成独立 chunk。
const reviewLoaded = ref(false)
const redeliveryPanel = defineAsyncComponent(() => import('./RedeliveryPanel.vue'))
const showReviewEntry = computed(() => meta.key === 'distribution' || meta.key === 'archive')

async function openRedeliveryPanel() {
  reviewLoaded.value = true
}

interface ReviewFormField { key: string; label: string; value: string; type?: string; required?: boolean }
interface ReviewFormState {
  title: string
  hint?: string
  fields: ReviewFormField[]
  run: (values: Record<string, string>) => Promise<{ ok: boolean; message: string }> | { ok: boolean; message: string }
}
const reviewForm = ref<ReviewFormState | null>(null)

function openDisputeForm(row: EntryRow) {
  reviewForm.value = {
    title: `登记签收争议（分发 #${row.id} · ${String(row['接收单位'] ?? '')}）`,
    hint: '只有该分发行登记的接收单位本单位才能登记争议；名称接近但不相等的单位（如档案室）不能替代签收。',
    fields: [
      { key: 'actingUnit', label: '签收归属单位', value: String(row['接收单位'] ?? ''), required: true },
      { key: 'operator', label: '经手分发员', value: String(row['经手编辑'] ?? ''), required: true },
      { key: 'reason', label: '争议说明', value: '接收单位报告实际未收到', required: true },
    ],
    run: (values) => {
      // 动态加载复核专用模块：仅在真正办理争议时才下载该资源。
      return registerDisputeLazy(Number(row.id), values.operator, values.reason, values.actingUnit)
    },
  }
}

function openReviewForm(row: EntryRow) {
  reviewForm.value = {
    title: `打开补送复核（分发 #${row.id} · ${String(row['接收单位'] ?? '')}）`,
    hint: '需先登记签收争议；打开后生成「待复核」补送任务，差异留在归档复核等待档案员核准。',
    fields: [
      { key: 'operator', label: '经手分发员', value: String(row['经手编辑'] ?? ''), required: true },
    ],
    run: (values) => openReviewLazy(Number(row.id), values.operator),
  }
}

// 同步包装的懒加载入口：保证普通台账操作不静态引用复核模块（chunk 独立、按需下载）。
async function registerDisputeLazy(id: number, operator: string, reason: string, actingUnit: string) {
  const mod = await import('@/domain/redelivery')
  return mod.registerSignDispute(id, operator, reason, actingUnit)
}

async function openReviewLazy(id: number, operator: string) {
  const mod = await import('@/domain/redelivery')
  const disputes = mod.listDisputes().filter((d) => d.rowId === id && d.status === '争议中')
  if (!disputes.length) {
    return { ok: false, message: `分发 #${id} 还没有签收争议，请先登记签收争议` }
  }
  return mod.openRedeliveryReview(disputes[0].id, operator)
}
const stats = computed(() => [
  { label: meta.metrics[0], value: total.value },
  { label: meta.metrics[1], value: rows.value.filter((row) => row.status === meta.statuses[1]).length },
  {
    label: meta.metrics[2],
    value: rows.value.filter((row) => row.status === (meta.statuses.includes('已确认') ? '已确认' : meta.statuses[meta.statuses.length - 1])).length,
  },
])

interface CrossItem { key: string; label: string; value: string; severity: 'info' | 'warn' | 'error'; action?: string; actionArgs?: Record<string, unknown> }

const crossState = computed<CrossItem[]>(() => {
  const items: CrossItem[] = []
  const key = meta.key

  if (key === 'approval') {
    for (const row of rows.value) {
      const code = String(row['文稿编号'] ?? '')
      if (code) {
        const pf = checkProofingBeforeApproval(code)
        items.push({
          key: `proofing-${code}`,
          label: `校对→审签 (${code})`,
          value: pf.message,
          severity: pf.canApprove ? 'info' : 'warn',
          action: !pf.canApprove && pf.failed.length > 0 ? '查看校对失败详情' : undefined,
        })
      }
    }
  }

  if (key === 'publish') {
    for (const row of rows.value) {
      const code = String(row['公报编号'] ?? '')
      if (code) {
        const ap = canPublishAfterApproval(code)
        items.push({
          key: `approval-${code}`,
          label: `审签→发布 (${code})`,
          value: ap.reason,
          severity: ap.allowed ? 'info' : 'warn',
        })
      }
    }
  }

  if (key === 'retract') {
    for (const row of rows.value) {
      if (row.status === '已核准') {
        const pid = Number(row.id)
        items.push({
          key: `retract-publish-${pid}`,
          label: `撤回→发布 (ID:${pid})`,
          value: '撤回完成后将更新发布登记状态',
          severity: 'warn',
          action: '执行关联发布更新',
          actionArgs: { fn: 'updatePublishAfterRetract', id: pid },
        })
      }
    }
    if (rows.value.length === 0) {
      for (const row of rows.value) {
        items.push({
          key: `ref-check`,
          label: '引用撤回检查',
          value: '检查被引用公报是否已撤回',
          severity: 'info',
        })
        break
      }
    }
  }

  if (key === 'archive') {
    for (const row of rows.value) {
      const code = String(row['档案标识'] ?? '') || String(row['备注'] ?? '')
      items.push({
        key: `dist-archive-${row.id}`,
        label: `分发→归档`,
        value: '分发完成后关联归档保存份数',
        severity: 'info',
        action: '同步分发份数',
        actionArgs: { fn: 'syncArchiveCopiesFromDistribution' },
      })
      items.push({
        key: `receipt-archive-${row.id}`,
        label: `签收→归档`,
        value: '按签收归属同步实收份数，含签收争议更正（按需加载补送复核资源）',
        severity: 'warn',
        action: '同步实收',
        actionArgs: { fn: 'syncArchiveReceipts' },
      })
      break
    }
  }

  if (key === 'format') {
    items.push({
      key: 'format-approval-link',
      label: '格式审查→审签',
      value: '格式审查不合格则禁止签发',
      severity: 'info',
    })
  }

  if (key === 'schedule') {
    for (const row of rows.value.filter(r => r.status === '已核准')) {
      items.push({
        key: `deadline-${row.id}`,
        label: `截稿日期`,
        value: `截稿日：${String(row['截稿日期'] ?? '-')}，检查文稿提交时限`,
        severity: 'info',
      })
      break
    }
  }

  if (key === 'handover') {
    items.push({
      key: 'handover-summary',
      label: '待处理汇总',
      value: '汇总所有待处理文稿、审签、校对与发布登记',
      severity: 'info',
    })
  }

  if (key === 'monthly') {
    for (const row of rows.value.filter(r => r.status === '已核准')) {
      const month = String(row['统计月份'] ?? '')
      if (month) {
        const stats = monthlyStatistics(month)
        items.push({
          key: `stats-${month}`,
          label: `统计：${month}`,
          value: `刊发${stats.publishCount}篇，退稿率${stats.rejectRate}%`,
          severity: 'info',
        })
      }
      break
    }
  }

  if (key === 'audit') {
    items.push({
      key: 'audit-format-link',
      label: '质量检查→格式审查',
      value: '质量检查结论影响格式审查规则的严格程度',
      severity: 'info',
    })
  }

  // Security audit for article
  if (key === 'article') {
    for (const row of rows.value.filter(r => r.status === '已核准')) {
      const code = String(row['公报编号'] ?? row['文稿标识'] ?? '')
      if (code) {
        const chain = verifyApprovalChain(code)
        items.push({
          key: `security-${code}`,
          label: `安全审核 (${code})`,
          value: chain.verified ? '审核链完整' : chain.missing.join('；'),
          severity: chain.verified ? 'info' : 'error',
        })
      }
    }
  }

  if (key === 'column') {
    items.push({
      key: 'column-article-link',
      label: '栏目→文稿',
      value: '栏目刊登类别决定文稿归类',
      severity: 'info',
    })
  }

  if (key === 'annex') {
    items.push({
      key: 'annex-format-link',
      label: '附件→格式审查',
      value: '附件形式决定格式审查的审查项目',
      severity: 'info',
    })
  }

  if (key === 'reference') {
    for (const row of rows.value.filter(r => r.status === '已核准')) {
      const code = String(row['引用文号'] ?? '')
      if (code) {
        const rr = checkReferencedRetractions(code)
        items.push({
          key: `ref-retract-${code}`,
          label: `引用→撤回 (${code})`,
          value: rr.message,
          severity: rr.needsCorrection ? 'error' : 'info',
        })
      }
    }
  }

  if (key === 'notice') {
    items.push({
      key: 'notice-flow-link',
      label: '通知→审签/校对',
      value: '编务通知下达后影响审签和校对流程',
      severity: 'info',
    })
  }

  return items
})

async function runCrossAction(item: CrossItem) {
  crossMessage.value = ''
  try {
    const fn = String(item.actionArgs?.fn ?? '')
    if (fn === 'updatePublishAfterRetract') {
      const result = updatePublishAfterRetract(Number(item.actionArgs?.id))
      crossMessage.value = result.message
    } else if (fn === 'syncArchiveCopiesFromDistribution') {
      const result = syncArchiveCopiesFromDistribution()
      crossMessage.value = `同步了${result.updated}条分发份数`
    } else if (fn === 'syncArchiveReceipts') {
      // 补送复核专用资源：只在点击「同步实收」时才下载，普通列表冷开不加载。
      const mod = await import('@/domain/redelivery')
      const result = mod.syncArchiveReceipts('档案员')
      crossMessage.value = `按签收归属同步实收，写入${result.updated}条归档：` +
        result.details.map((d) => `${d.bulletinCode}=${d.totalCopies}份`).join('，')
    }
    void reload()
  } catch (error) {
    crossMessage.value = error instanceof Error ? error.message : '跨模块操作失败'
  }
}
const statusSummary = computed(() =>
  meta.statuses.map((status) => ({
    status,
    count: rows.value.filter((row) => String(row.status) === status).length,
  })),
)

function resetFilters() {
  filters.value = {}
  void reload()
}

async function exportRows() {
  errorMessage.value = ''
  try {
    await downloadEntries(meta.key, filters.value)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出失败'
  }
}

function openCreate() {
  createValues.value = Object.fromEntries(meta.fields.map((field) => [field, '']))
  errorMessage.value = ''
  showCreate.value = true
}

async function submitCreate() {
  creating.value = true
  errorMessage.value = ''
  try {
    const result = await createEntry(meta.key, createValues.value)
    if (!result.ok) throw new Error(result.message)
    showCreate.value = false
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '登记失败'
  } finally {
    creating.value = false
  }
}

function openReceiptForm(row: EntryRow) {
  reviewForm.value = {
    title: `签收登记（分发 #${row.id} · ${String(row['接收单位'] ?? '')}）`,
    hint: '普通签收在主流程内办理，不加载补送复核资源；仅接收单位本单位可签收自己的分发行。',
    fields: [
      { key: 'actingUnit', label: '签收归属单位', value: String(row['接收单位'] ?? ''), required: true },
      { key: 'operator', label: '经手分发员', value: String(row['经手编辑'] ?? ''), required: true },
    ],
    run: (values) => registerNormalReceipt(Number(row.id), values.actingUnit, values.operator),
  }
}

async function runAction(action: string, row: EntryRow) {
  errorMessage.value = ''
  // 分发台账的签收/争议/复核入口：普通签收走主包，争议与补送按需加载专用资源。
  if (meta.key === 'distribution') {
    if (action === '签收登记') {
      openReceiptForm(row)
      return
    }
    if (action === '签收争议') {
      openDisputeForm(row)
      return
    }
    if (action === '补送复核') {
      openReviewForm(row)
      return
    }
  }
  try {
    const result = await applyAction(meta.key, Number(row.id), action)
    if (!result.ok) throw new Error(result.message)
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败'
  }
}

async function submitReviewAction() {
  const form = reviewForm.value
  if (!form) return
  const values = Object.fromEntries(form.fields.map((f) => [f.key, f.value.trim()]))
  const missing = form.fields.filter((f) => f.required && !values[f.key])
  if (missing.length) {
    errorMessage.value = `请填写：${missing.map((f) => f.label).join('、')}`
    return
  }
  try {
    const result = await form.run(values)
    if (!result.ok) throw new Error(result.message)
    crossMessage.value = result.message
    reviewForm.value = null
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '办理失败'
  }
}

let requestNumber = 0
async function reload() {
  const current = ++requestNumber
  errorMessage.value = ''
  try {
    const payload = await listEntries(meta.key, filters.value)
    if (current !== requestNumber) return
    rows.value = payload.items
    total.value = payload.total
  } catch (error) {
    if (current === requestNumber) errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败'
  }
}

onMounted(reload)
</script>
