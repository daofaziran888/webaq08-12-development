<template>
  <section class="review-panel" data-testid="redelivery-panel">
    <header class="review-head">
      <h3>补送复核 · 签收争议办理台</h3>
      <p class="page-desc">
        按签收归属核准实收份数：争议复核只能变更本单位的分发行，不能改动另一接收单位的签收记录。
      </p>
      <button class="btn" type="button" data-testid="review-refresh" @click="load">刷新复核数据</button>
    </header>

    <div v-if="moduleKey === 'archive'" class="review-toolbar">
      <button class="btn primary" type="button" data-testid="sync-receipts" @click="openSync">
        同步实收（按签收归属）
      </button>
      <span v-if="lastSync" class="review-note" data-testid="last-sync">{{ lastSync }}</span>
    </div>

    <h4>签收争议（{{ disputes.length }}）</h4>
    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th>争议编号</th><th>公报编号</th><th>接收单位</th><th>原签收</th><th>核准实收</th>
          <th>状态</th><th>更正凭据</th><th>补送任务</th><th>操作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="dispute in disputes" :key="dispute.id" :data-testid="`dispute-${dispute.id}`">
          <td>{{ dispute.id }}</td>
          <td>{{ dispute.bulletinCode }}</td>
          <td>{{ dispute.receiverUnit }}</td>
          <td>{{ dispute.originalCopies }} 份</td>
          <td data-testid="actual-copies">{{ dispute.actualCopies === null ? '待核准' : `${dispute.actualCopies} 份` }}</td>
          <td>{{ dispute.status }}</td>
          <td>
            <span v-if="!dispute.corrections.length" class="review-note">暂无</span>
            <ul v-else class="evidence-list">
              <li v-for="(c, i) in dispute.corrections" :key="i">
                {{ c.source === 'archive' ? '归档更正' : '分发更正' }}：{{ c.actualCopies }} 份 / {{ c.operator }} / {{ c.timestamp.slice(0, 19) }}
              </li>
            </ul>
          </td>
          <td>{{ dispute.redeliveryTaskId ?? '—' }}</td>
          <td class="row-actions">
            <button
              v-if="dispute.status === '争议中' && !activeTaskOf(dispute.id)"
              class="link" type="button"
              :data-testid="`open-review-${dispute.id}`"
              @click="openReview(dispute)"
            >打开补送复核</button>
            <button
              v-if="moduleKey === 'archive' && dispute.status === '争议中'"
              class="link" type="button"
              :data-testid="`correct-${dispute.id}`"
              @click="openCorrect(dispute)"
            >签收更正</button>
            <button class="link" type="button" :data-testid="`dispute-log-${dispute.id}`" @click="toggleLog(dispute.id)">
              办理记录
            </button>
          </td>
        </tr>
        <tr v-if="!disputes.length"><td colspan="9" class="empty-state">暂无签收争议</td></tr>
      </tbody>
    </table></div>

    <h4>补送任务（{{ tasks.length }}）</h4>
    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th>补送编号</th><th>公报编号</th><th>接收单位</th><th>原分发</th><th>状态</th>
          <th>移交人/时间</th><th>接办人/时间</th><th>接办资格依据</th><th>操作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="task in tasks" :key="task.id" :data-testid="`task-${task.id}`" :data-status="task.status">
          <td>{{ task.id }}</td>
          <td>{{ task.bulletinCode }}</td>
          <td>{{ task.receiverUnit }}</td>
          <td>#{{ task.sourceDistributionId }}（原经手：{{ task.sourceHandler }}）</td>
          <td data-testid="task-status">{{ task.status }}</td>
          <td>{{ task.handoverOperator ? `${task.handoverOperator} / ${fmt(task.handoverTimestamp)}` : '—' }}</td>
          <td>{{ task.acceptOperator ? `${task.acceptOperator} / ${fmt(task.acceptTimestamp)}` : '—' }}</td>
          <td>
            <ul v-if="task.handoverEligibility" class="evidence-list">
              <li v-for="(b, i) in task.handoverEligibility.basis" :key="i">{{ b }}</li>
            </ul>
            <span v-else class="review-note">未核定</span>
          </td>
          <td class="row-actions">
            <button class="link" type="button" :data-testid="`eligibility-${task.id}`" @click="showEligibility(task)">
              核对接办资格
            </button>
            <template v-if="task.status === '待复核'">
              <button
                v-if="moduleKey === 'archive'"
                class="link" type="button"
                :data-testid="`approve-${task.id}`"
                @click="approve(task)"
              >核定移交</button>
              <button class="link" type="button" :data-testid="`reject-${task.id}`" @click="openReject(task)">复核拒办</button>
            </template>
            <button
              v-if="task.status === '待接办'"
              class="link" type="button"
              :data-testid="`accept-${task.id}`"
              @click="openAccept(task)"
            >实办接办</button>
            <button
              v-if="task.status === '已接办'"
              class="link" type="button"
              :data-testid="`receipt-${task.id}`"
              @click="openConfirmReceipt(task)"
            >登记实收签收</button>
            <button class="link" type="button" :data-testid="`task-log-${task.id}`" @click="toggleTaskLog(task.id)">
              办理记录
            </button>
          </td>
        </tr>
        <tr v-if="!tasks.length"><td colspan="9" class="empty-state">暂无补送任务</td></tr>
      </tbody>
    </table></div>

    <div v-if="moduleKey === 'archive'" class="archive-detail">
      <h4>原档复核明细</h4>
      <div v-for="arc in archiveRows" :key="String(arc.id)" class="detail-card" :data-testid="`archive-detail-${arc.id}`">
        <div class="detail-head">
          <strong>归档 #{{ arc.id }}</strong>
          <button class="link" type="button" :data-testid="`load-detail-${arc.id}`" @click="loadDetail(arc)">
            重开原档核对
          </button>
        </div>
        <div v-if="details[String(arc.id)]" class="detail-body">
          <p>
            公报 {{ details[String(arc.id)].bulletinCode || '未关联' }} ｜
            实收份数 {{ String(arc['实收份数'] ?? '—') }} ｜
            保存份数 {{ String(arc['保存份数'] ?? '—') }} ｜
            复核状态 {{ String(arc['复核状态'] ?? '—') }} ｜
            当前经手人 {{ String(arc['经手编辑'] ?? '—') }} ｜
            争议 {{ String(arc['争议编号'] ?? '—') }} ｜ 补送 {{ String(arc['补送编号'] ?? '—') }}
          </p>
          <ul class="evidence-list">
            <li v-for="c in details[String(arc.id)].contributions" :key="c.distributionId">
              分发 #{{ c.distributionId }} / {{ c.receiverUnit }}：签收 {{ c.signedCopies }} 份，
              实收生效 {{ c.effectiveCopies }} 份（{{ c.signState || c.status }}）
              <template v-if="c.disputeId">，争议 {{ c.disputeId }}</template>
            </li>
          </ul>
        </div>
      </div>
    </div>

    <!-- 通用办理弹窗 -->
    <div v-if="modal" class="modal-backdrop" data-testid="review-modal">
      <form class="modal" @submit.prevent="submitModal">
        <h3>{{ modal.title }}</h3>
        <label v-for="field in modal.fields" :key="field.key" class="create-field">
          <span>{{ field.label }}</span>
          <input
            v-model="field.value"
            :data-testid="`modal-${field.key}`"
            :type="field.type ?? 'text'"
            :required="field.required"
          />
        </label>
        <p v-if="modal.hint" class="review-note">{{ modal.hint }}</p>
        <div class="page-actions">
          <button class="btn" type="button" @click="modal = null">取消</button>
          <button class="btn primary" type="submit" data-testid="modal-submit">确认办理</button>
        </div>
      </form>
    </div>

    <footer class="page-foot">
      <span v-if="message" class="cross-info" data-testid="review-message">{{ message }}</span>
      <span v-if="errorMessage" class="error-text" data-testid="review-error">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'

import { listRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import * as review from '@/domain/redelivery'
import type { RedeliveryTask, SignDispute } from '@/domain/redelivery'

const props = defineProps<{ moduleKey: 'distribution' | 'archive' }>()
const emit = defineEmits<{ (e: 'refresh'): void }>()

const disputes = ref<SignDispute[]>([])
const tasks = ref<RedeliveryTask[]>([])
const archiveRows = ref<EntryRow[]>([])
const details = ref<Record<string, review.ArchiveReviewDetail>>({})
const message = ref('')
const errorMessage = ref('')
const lastSync = ref('')

interface ModalField { key: string; label: string; value: string; type?: string; required?: boolean }
interface ModalState {
  title: string
  hint?: string
  fields: ModalField[]
  run: (values: Record<string, string>) => { ok: boolean; message: string }
}
const modal = ref<ModalState | null>(null)

function fmt(value: string | null): string {
  return value ? value.slice(0, 19).replace('T', ' ') : '—'
}

function load() {
  disputes.value = review.listDisputes()
  tasks.value = review.listRedeliveryTasks()
  archiveRows.value = listRows('archive')
}

onMounted(load)

function activeTaskOf(disputeId: string): RedeliveryTask | undefined {
  return tasks.value.find((t) => t.disputeId === disputeId && t.status !== '已办结')
}

function report(result: { ok: boolean; message: string }) {
  if (result.ok) {
    message.value = result.message
    errorMessage.value = ''
  } else {
    errorMessage.value = result.message
    message.value = ''
  }
}

function afterWrite() {
  load()
  emit('refresh')
}

function openReview(dispute: SignDispute) {
  const result = review.openRedeliveryReview(dispute.id, dispute.receiverUnit)
  report(result)
  if (result.ok) afterWrite()
}

function openCorrect(dispute: SignDispute) {
  const candidates = archiveRows.value.filter((arc) => {
    const info = review.getArchiveReviewDetail(Number(arc.id))
    return info?.bulletinCode === dispute.bulletinCode
  })
  if (!candidates.length) {
    report({ ok: false, message: `公报 ${dispute.bulletinCode} 没有可更正的归档记录` })
    return
  }
  const defaultArchive = candidates[0]
  const operator = String(defaultArchive['经手编辑'] ?? '')
  modal.value = {
    title: `签收更正（争议 ${dispute.id} · ${dispute.receiverUnit}）`,
    hint: `原签收 ${dispute.originalCopies} 份，按签收归属核准本单位实收；不会改动其他接收单位的签收记录。`,
    fields: [
      { key: 'archiveId', label: '归档记录编号', value: String(defaultArchive.id), required: true },
      { key: 'actualCopies', label: '核准实收份数', value: '0', type: 'number', required: true },
      { key: 'operator', label: '档案员（经手人）', value: operator, required: true },
      { key: 'reason', label: '更正理由', value: '接收单位报告实际未收到，当场更正为零份' },
    ],
    run: (values) => review.archiveCorrectReceipt(
      Number(values.archiveId),
      dispute.id,
      Number(values.actualCopies),
      values.operator,
      values.reason,
    ),
  }
}

function approve(task: RedeliveryTask) {
  const result = review.approveRedeliveryHandover(task.id, '复核人')
  report(result)
  if (result.ok) afterWrite()
}

function openReject(task: RedeliveryTask) {
  modal.value = {
    title: `复核拒办（${task.id}）`,
    hint: '拒办后任务保持「待复核」，差异继续留在归档复核，原档仍显示零份与当前经手人。',
    fields: [
      { key: 'operator', label: '复核人', value: task.handoverOperator ?? '', required: true },
      { key: 'reason', label: '拒办理由', value: '复核材料不足，退回待复核', required: true },
    ],
    run: (values) => review.rejectRedeliveryReview(task.id, values.operator, values.reason),
  }
}

function openAccept(task: RedeliveryTask) {
  modal.value = {
    title: `实办接办（${task.id}）`,
    hint: '接办时会依据已办移交再次核对同一接办资格。',
    fields: [
      { key: 'operator', label: '原分发员', value: task.sourceHandler, required: true },
    ],
    run: (values) => review.acceptRedelivery(task.id, values.operator),
  }
}

function openConfirmReceipt(task: RedeliveryTask) {
  modal.value = {
    title: `登记实收签收（${task.id}）`,
    fields: [
      { key: 'operator', label: '经手分发员', value: task.sourceHandler, required: true },
    ],
    run: (values) => review.confirmRedeliveryReceipt(task.id, values.operator),
  }
}

function openSync() {
  modal.value = {
    title: '同步实收（按签收归属）',
    hint: '按每条分发行的接收单位独立核算实收后汇总写入归档，其他单位的签收不会被覆盖。',
    fields: [
      { key: 'operator', label: '档案员（经手人）', value: '', required: true },
    ],
    run: (values) => {
      const result = review.syncArchiveReceipts(values.operator)
      return {
        ok: true,
        message: `同步写入 ${result.updated} 条归档：` + result.details
          .map((d) => `${d.bulletinCode}=${d.totalCopies}份`).join('，'),
      }
    },
  }
}

function showEligibility(task: RedeliveryTask) {
  const result = review.checkRedeliveryEligibility(task.id)
  report({
    ok: result.eligible,
    message: result.eligible
      ? `接办资格核对通过：${result.basis.join('；')}`
      : `接办资格核对未通过：${result.reasons.join('；')}`,
  })
}

function loadDetail(arc: EntryRow) {
  const info = review.getArchiveReviewDetail(Number(arc.id))
  if (!info) {
    report({ ok: false, message: '归档记录不存在' })
    return
  }
  details.value = { ...details.value, [String(arc.id)]: info }
  report({ ok: true, message: `归档 #${arc.id} 已重开，可核对同笔争议与实际办理依据` })
}

function toggleLog(disputeId: string) {
  const dispute = disputes.value.find((d) => d.id === disputeId)
  if (!dispute) return
  report({ ok: true, message: `${disputeId} 办理记录：` + dispute.events.map((e) => `${e.timestamp.slice(0, 19)} ${e.type}（${e.operator}）${e.detail}`).join(' ｜ ') })
}

function toggleTaskLog(taskId: string) {
  const task = tasks.value.find((t) => t.id === taskId)
  if (!task) return
  report({ ok: true, message: `${taskId} 办理记录：` + task.events.map((e) => `${e.timestamp.slice(0, 19)} ${e.type}（${e.operator}）${e.detail}`).join(' ｜ ') })
}

function submitModal() {
  const current = modal.value
  if (!current) return
  const values = Object.fromEntries(current.fields.map((f) => [f.key, f.value.trim()]))
  const missing = current.fields.filter((f) => f.required && !values[f.key])
  if (missing.length) {
    report({ ok: false, message: `请填写：${missing.map((f) => f.label).join('、')}` })
    return
  }
  const result = current.run(values)
  modal.value = null
  report(result)
  if (result.ok) {
    afterWrite()
    if (result.message.startsWith('同步写入')) lastSync.value = result.message
  }
}
</script>

<style scoped>
.review-panel {
  margin: 14px 0;
  padding: 14px;
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 10px;
}
.review-head {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.review-head h3 {
  margin: 0;
}
.review-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}
.review-note {
  color: var(--muted);
  font-size: 12px;
}
.evidence-list {
  margin: 0;
  padding-left: 16px;
  font-size: 12px;
}
.archive-detail {
  margin-top: 14px;
}
.detail-card {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px 12px;
  margin-bottom: 8px;
}
.detail-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.detail-body {
  margin-top: 8px;
  font-size: 13px;
}
h4 {
  margin: 14px 0 8px;
}
</style>
