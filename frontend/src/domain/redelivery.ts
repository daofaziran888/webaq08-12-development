// 补送复核专用领域模块（签收争议 / 签收更正 / 补送移交 / 接办）
//
// 设计约束：
// 1. 本模块是「补送复核专用资源」，工作台只在首次打开补送复核时动态 import，
//    生产构建中会被 Rollup 切成独立 chunk，普通分发列表冷开不会下载它。
// 2. 争议复核只能变更本单位的分发行：争议、更正都挂在具体的分发行上，
//    每行带自己的「接收单位」；同步实收时按行（按单位）独立核算后再汇总，
//    任何单位的更正都不会覆盖另一接收单位的签收记录。
// 3. 归档侧的每一次写入都留下更正凭据与经手人，重开原档可核对同笔争议与办理依据。

import { listRows, saveRows } from '@/data/local-store'
import type { ActionResult, EntryRow } from '@/data/types'
import { assertUnitAuthority } from './distribution'

export const DISPUTE_MODULE = 'distribution'
export const DISPUTE_STORAGE_KEY = 'gazette-edit-desk:receipt-disputes'
export const REDelivery_STORAGE_KEY = 'gazette-edit-desk:redelivery-tasks'

export type DisputeStatus = '争议中' | '已更正'
export type RedeliveryStatus = '待复核' | '待接办' | '已接办' | '已办结'

export interface ReceiptCorrection {
  source: 'archive' | 'distribution'
  actualCopies: number
  operator: string
  reason: string
  timestamp: string
}

export interface ReviewEvent {
  type: string
  operator: string
  detail: string
  timestamp: string
}

export interface SignDispute {
  id: string
  module: 'distribution'
  rowId: number
  bulletinCode: string
  receiverUnit: string
  originalCopies: number
  actualCopies: number | null
  status: DisputeStatus
  reason: string
  corrections: ReceiptCorrection[]
  redeliveryTaskId: string | null
  events: ReviewEvent[]
  createdAt: string
  updatedAt: string
}

export interface HandoverEligibility {
  eligible: boolean
  basis: string[]
  checkedAt: string
}

export interface RedeliveryTask {
  id: string
  bulletinCode: string
  receiverUnit: string
  sourceDistributionId: number
  sourceHandler: string
  disputeId: string
  status: RedeliveryStatus
  handoverOperator: string | null
  handoverTimestamp: string | null
  handoverEligibility: HandoverEligibility | null
  acceptOperator: string | null
  acceptTimestamp: string | null
  redeliveryDistributionId: number | null
  events: ReviewEvent[]
  createdAt: string
  updatedAt: string
}

interface ReceiptContribution {
  distributionId: number
  receiverUnit: string
  signedCopies: number
  effectiveCopies: number
  status: string
  signState: string
  disputeId: string | null
}

// ====== 独立持久化（与 local-store 的模块表分开存放） ======

const disputeCache = new Map<string, SignDispute[]>()
const taskCache = new Map<string, RedeliveryTask[]>()

function readJson<T>(key: string): T[] {
  if (typeof window === 'undefined' || !window.localStorage) return []
  const raw = window.localStorage.getItem(key)
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as T[]) : []
  } catch {
    return []
  }
}

function writeJson<T>(key: string, rows: T[]): void {
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(key, JSON.stringify(rows))
  }
}

function loadDisputes(): SignDispute[] {
  const cached = disputeCache.get(DISPUTE_STORAGE_KEY)
  if (cached) return cached
  const rows = readJson<SignDispute>(DISPUTE_STORAGE_KEY)
  disputeCache.set(DISPUTE_STORAGE_KEY, rows)
  return rows
}

function persistDisputes(rows: SignDispute[]): void {
  disputeCache.set(DISPUTE_STORAGE_KEY, rows)
  writeJson(DISPUTE_STORAGE_KEY, rows)
}

function loadTasks(): RedeliveryTask[] {
  const cached = taskCache.get(REDelivery_STORAGE_KEY)
  if (cached) return cached
  const rows = readJson<RedeliveryTask>(REDelivery_STORAGE_KEY)
  taskCache.set(REDelivery_STORAGE_KEY, rows)
  return rows
}

function persistTasks(rows: RedeliveryTask[]): void {
  taskCache.set(REDelivery_STORAGE_KEY, rows)
  writeJson(REDelivery_STORAGE_KEY, rows)
}

/** 仅供测试/重置：清空争议与补送任务存储。 */
export function resetRedeliveryStores(): void {
  disputeCache.clear()
  taskCache.clear()
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.removeItem(DISPUTE_STORAGE_KEY)
    window.localStorage.removeItem(REDelivery_STORAGE_KEY)
  }
}

function now(): string {
  return new Date().toISOString()
}

function nextId(prefix: string, ids: string[]): string {
  const max = ids.reduce((acc, id) => {
    const match = id.match(/(\d+)$/)
    return match ? Math.max(acc, Number(match[1])) : acc
  }, 0)
  return `${prefix}-${max + 1}`
}

function fail(message: string): ActionResult {
  return { ok: false, message }
}

function ok(message: string): ActionResult {
  return { ok: true, message }
}

// ====== 查询 ======

export function listDisputes(): SignDispute[] {
  return loadDisputes()
}

export function listRedeliveryTasks(): RedeliveryTask[] {
  return loadTasks()
}

export function findDispute(id: string): SignDispute | undefined {
  return loadDisputes().find((item) => item.id === id)
}

export function findRedeliveryTask(id: string): RedeliveryTask | undefined {
  return loadTasks().find((item) => item.id === id)
}

export function findActiveDispute(distributionId: number): SignDispute | undefined {
  return loadDisputes().find((item) => item.rowId === distributionId && item.status === '争议中')
}

function findLatestDispute(distributionId: number): SignDispute | undefined {
  const rows = loadDisputes().filter((item) => item.rowId === distributionId)
  return rows[rows.length - 1]
}

// ====== 公报与归档的匹配 ======

function bulletinCodeOfArchive(arc: EntryRow): string {
  const explicit = String(arc['公报编号'] ?? '').trim()
  if (explicit) return explicit
  const tag = String(arc['档案标识'] ?? '')
  const matched = listRows('distribution').find((d) => {
    const code = String(d['公报编号'] ?? '').trim()
    return code !== '' && tag.includes(code)
  })
  return matched ? String(matched['公报编号']).trim() : ''
}

function archiveRowsForBulletin(code: string): EntryRow[] {
  return listRows('archive').filter((arc) => bulletinCodeOfArchive(arc) === code)
}

function signedCopiesOf(row: EntryRow): number {
  const parsed = Number(row['签收份数'])
  if (Number.isFinite(parsed) && parsed > 0) return parsed
  return row.status === '已核准' ? 1 : 0
}

/** 一行分发的实收份数：争议更正后以更正的实收为准，否则按签收份数。 */
export function effectiveReceiptOf(row: EntryRow): number {
  const dispute = findLatestDispute(Number(row.id))
  if (dispute && dispute.actualCopies !== null) return dispute.actualCopies
  return signedCopiesOf(row)
}

function contributionsOfBulletin(code: string): ReceiptContribution[] {
  return listRows('distribution')
    .filter((d) => String(d['公报编号'] ?? '').trim() === code)
    .map((d) => {
      const dispute = findLatestDispute(Number(d.id))
      return {
        distributionId: Number(d.id),
        receiverUnit: String(d['接收单位'] ?? '').trim(),
        signedCopies: signedCopiesOf(d),
        effectiveCopies: effectiveReceiptOf(d),
        status: String(d.status ?? ''),
        signState: String(d['签收状态'] ?? ''),
        disputeId: dispute?.id ?? null,
      }
    })
}

// ====== 流程 1：分发员登记签收争议 ======

export function registerSignDispute(
  distributionId: number,
  operator: string,
  reason: string,
  actingUnit = '',
): ActionResult {
  const rows = listRows('distribution')
  const row = rows.find((item) => Number(item.id) === distributionId)
  if (!row) return fail(`没有找到编号为 ${distributionId} 的分发记录`)
  if (row.status !== '已核准') return fail('只有已核准（已签收）的分发记录才能登记签收争议')
  const denied = assertUnitAuthority(row, actingUnit)
  if (denied) return denied
  if (findActiveDispute(distributionId)) return fail('这条分发记录已有未办结的签收争议')

  const disputes = loadDisputes()
  const id = nextId('DSP', disputes.map((item) => item.id))
  const timestamp = now()
  const dispute: SignDispute = {
    id,
    module: 'distribution',
    rowId: distributionId,
    bulletinCode: String(row['公报编号'] ?? '').trim(),
    receiverUnit: String(row['接收单位'] ?? '').trim(),
    originalCopies: signedCopiesOf(row),
    actualCopies: null,
    status: '争议中',
    reason: reason.trim() || '接收单位报告实际未收到',
    corrections: [],
    redeliveryTaskId: null,
    events: [{ type: '登记争议', operator, detail: reason.trim() || '接收单位报告实际未收到', timestamp }],
    createdAt: timestamp,
    updatedAt: timestamp,
  }
  persistDisputes([...disputes, dispute])

  const next = rows.map((item) =>
    Number(item.id) === distributionId
      ? { ...item, abnormal: true, '签收状态': '签收争议', '争议编号': id }
      : item,
  )
  saveRows('distribution', next)
  return ok(`签收争议 ${id} 已登记，接收单位「${dispute.receiverUnit}」原签收 ${dispute.originalCopies} 份待复核`)
}

// ====== 流程 2：打开补送复核（生成待复核任务） ======

export function openRedeliveryReview(disputeId: string, operator: string): ActionResult {
  const dispute = findDispute(disputeId)
  if (!dispute) return fail(`没有找到争议编号 ${disputeId}`)
  if (dispute.status !== '争议中') return fail(`争议 ${disputeId} 已更正，不能重复打开补送复核`)
  const tasks = loadTasks()
  if (tasks.some((task) => task.disputeId === disputeId && task.status !== '已办结')) {
    return fail(`争议 ${disputeId} 的补送复核已在办理中`)
  }
  const row = listRows('distribution').find((item) => Number(item.id) === dispute.rowId)
  if (!row) return fail('争议关联的分发记录不存在')

  const id = nextId('RWT', tasks.map((item) => item.id))
  const timestamp = now()
  const task: RedeliveryTask = {
    id,
    bulletinCode: dispute.bulletinCode,
    receiverUnit: dispute.receiverUnit,
    sourceDistributionId: dispute.rowId,
    sourceHandler: String(row['经手编辑'] ?? ''),
    disputeId,
    status: '待复核',
    handoverOperator: null,
    handoverTimestamp: null,
    handoverEligibility: null,
    acceptOperator: null,
    acceptTimestamp: null,
    redeliveryDistributionId: null,
    events: [{ type: '打开补送复核', operator, detail: `依据争议 ${disputeId}`, timestamp }],
    createdAt: timestamp,
    updatedAt: timestamp,
  }
  persistTasks([...tasks, task])

  const disputes = loadDisputes().map((item) =>
    item.id === disputeId
      ? { ...item, redeliveryTaskId: id, updatedAt: timestamp,
          events: [...item.events, { type: '打开补送复核', operator, detail: `补送任务 ${id} 待复核`, timestamp }] }
      : item,
  )
  persistDisputes(disputes)

  const next = listRows('distribution').map((item) =>
    Number(item.id) === dispute.rowId ? { ...item, '补送编号': id } : item,
  )
  saveRows('distribution', next)
  return ok(`补送复核 ${id} 已打开，当前状态「待复核」`)
}

// ====== 流程 3：归档侧签收更正（按签收归属核准实收份数） ======

export function archiveCorrectReceipt(
  archiveId: number,
  disputeId: string,
  actualCopies: number,
  operator: string,
  reason = '',
): ActionResult {
  const archive = listRows('archive').find((item) => Number(item.id) === archiveId)
  if (!archive) return fail(`没有找到编号为 ${archiveId} 的归档记录`)
  const dispute = findDispute(disputeId)
  if (!dispute) return fail(`没有找到争议编号 ${disputeId}`)
  if (!Number.isInteger(actualCopies) || actualCopies < 0) {
    return fail('实收份数必须是不小于 0 的整数')
  }
  const archiveCode = bulletinCodeOfArchive(archive)
  if (archiveCode !== dispute.bulletinCode) {
    // 归档只能更正本公报、本单位签收归属下的争议，碰不到另一接收单位的签收记录。
    return fail(`归档记录归属公报 ${archiveCode || '未关联'}，与争议所属公报 ${dispute.bulletinCode} 不一致，拒办`)
  }
  const task = dispute.redeliveryTaskId
    ? loadTasks().find((item) => item.id === dispute.redeliveryTaskId)
    : undefined
  if (task && task.status !== '待复核') {
    return fail(`补送任务 ${task.id} 已${task.status}，归档复核不再受理更正`)
  }

  const timestamp = now()
  const correction: ReceiptCorrection = {
    source: 'archive',
    actualCopies,
    operator,
    reason: reason.trim() || `档案员按签收归属核准实收 ${actualCopies} 份`,
    timestamp,
  }
  const disputes = loadDisputes().map((item) =>
    item.id === disputeId
      ? {
          ...item,
          actualCopies,
          status: '已更正' as DisputeStatus,
          corrections: [...item.corrections, correction],
          updatedAt: timestamp,
          events: [...item.events, { type: '签收更正', operator, detail: correction.reason, timestamp }],
        }
      : item,
  )
  persistDisputes(disputes)

  const distNext = listRows('distribution').map((item) =>
    Number(item.id) === dispute.rowId
      ? { ...item, '签收状态': '已更正', '争议编号': disputeId }
      : item,
  )
  saveRows('distribution', distNext)

  // 重新核算该公报全部单位的实收，再写回这一档；其他单位的贡献独立计算、不受影响。
  const total = contributionsOfBulletin(dispute.bulletinCode).reduce((sum, c) => sum + c.effectiveCopies, 0)
  const archiveNext = listRows('archive').map((item) =>
    Number(item.id) === archiveId
      ? {
          ...item,
          '公报编号': dispute.bulletinCode,
          '实收份数': String(total),
          '保存份数': String(total),
          '复核状态': '归档复核',
          '争议编号': disputeId,
          '补送编号': dispute.redeliveryTaskId ?? item['补送编号'] ?? '',
          '经手编辑': operator,
        }
      : item,
  )
  saveRows('archive', archiveNext)
  return ok(`签收更正已写入：争议 ${disputeId} 实收核准为 ${actualCopies} 份，归档 ${archiveId} 当前合计 ${total} 份，状态「归档复核」`)
}

// ====== 流程 4：补送接办资格核对（归档侧移交 / 分发侧接办共用同一依据） ======

export function checkRedeliveryEligibility(taskId: string): HandoverEligibility & { reasons: string[] } {
  const task = findRedeliveryTask(taskId)
  const checkedAt = now()
  if (!task) {
    return { eligible: false, basis: [], reasons: ['补送任务不存在'], checkedAt }
  }
  const dispute = findDispute(task.disputeId)
  const basis: string[] = []
  const reasons: string[] = []
  if (!dispute) {
    reasons.push(`争议 ${task.disputeId} 不存在`)
  } else {
    basis.push(`争议编号 ${dispute.id}（接收单位：${dispute.receiverUnit}）`)
    if (dispute.status !== '已更正' || dispute.actualCopies === null) {
      reasons.push('争议尚未完成签收更正，实收份数未核准')
    } else {
      basis.push(`签收更正结果：原签收 ${dispute.originalCopies} 份 → 实收 ${dispute.actualCopies} 份，经手 ${dispute.corrections.map((c) => c.operator).join('、') || '无'}`)
    }
  }
  const archive = archiveRowsForBulletin(task.bulletinCode).find((arc) => String(arc['争议编号'] ?? '') === task.disputeId)
  if (!archive) {
    reasons.push('归档侧没有留存该争议的更正记录')
  } else {
    const state = String(archive['复核状态'] ?? '')
    if (state !== '归档复核' && state !== '已移交') {
      reasons.push(`归档记录当前为「${state || '未复核'}」，未进入归档复核`)
    } else {
      basis.push(`归档记录 ${archive.id} 复核状态「${state}」，实收 ${String(archive['实收份数'] ?? '')} 份，经手 ${String(archive['经手编辑'] ?? '')}`)
    }
  }
  const sourceRow = listRows('distribution').find((item) => Number(item.id) === task.sourceDistributionId)
  if (!sourceRow) {
    reasons.push(`原分发记录 ${task.sourceDistributionId} 不存在`)
  } else {
    basis.push(`原分发记录 ${sourceRow.id}（公报 ${task.bulletinCode}，接收单位 ${task.receiverUnit}）`)
  }
  return { eligible: reasons.length === 0, basis, reasons, checkedAt }
}

// ====== 流程 5：复核人核定移交 ======

export function approveRedeliveryHandover(taskId: string, operator: string): ActionResult {
  const task = findRedeliveryTask(taskId)
  if (!task) return fail(`没有找到补送任务 ${taskId}`)
  if (task.status !== '待复核') return fail(`补送任务 ${taskId} 当前为「${task.status}」，不能核定移交`)
  const eligibility = checkRedeliveryEligibility(taskId)
  if (!eligibility.eligible) {
    return fail(`核定移交被拒：${eligibility.reasons.join('；')}`)
  }
  const timestamp = now()
  const tasks = loadTasks().map((item) =>
    item.id === taskId
      ? {
          ...item,
          status: '待接办' as RedeliveryStatus,
          handoverOperator: operator,
          handoverTimestamp: timestamp,
          handoverEligibility: { eligible: true, basis: eligibility.basis, checkedAt: timestamp },
          updatedAt: timestamp,
          events: [...item.events, { type: '核定移交', operator, detail: eligibility.basis.join('；'), timestamp }],
        }
      : item,
  )
  persistTasks(tasks)

  const archiveNext = listRows('archive').map((item) =>
    bulletinCodeOfArchive(item) === task.bulletinCode && String(item['争议编号'] ?? '') === task.disputeId
      ? { ...item, '复核状态': '已移交', '补送编号': taskId, '经手编辑': operator }
      : item,
  )
  saveRows('archive', archiveNext)
  return ok(`补送任务 ${taskId} 已核定移交，接办资格依据：${eligibility.basis.join('；')}`)
}

/** 复核拒办：任务留在待复核，差异继续留在归档复核。 */
export function rejectRedeliveryReview(taskId: string, operator: string, reason: string): ActionResult {
  const task = findRedeliveryTask(taskId)
  if (!task) return fail(`没有找到补送任务 ${taskId}`)
  if (task.status !== '待复核') return fail(`补送任务 ${taskId} 当前为「${task.status}」，无需拒办`)
  const timestamp = now()
  const tasks = loadTasks().map((item) =>
    item.id === taskId
      ? {
          ...item,
          updatedAt: timestamp,
          events: [...item.events, { type: '复核拒办', operator, detail: reason.trim() || '复核材料不足，退回待复核', timestamp }],
        }
      : item,
  )
  persistTasks(tasks)
  return ok(`补送任务 ${taskId} 已拒办并退回「待复核」，差异仍留在归档复核`)
}

// ====== 流程 6：原分发员实办接办（依据已办移交再次核对资格） ======

export function acceptRedelivery(taskId: string, operator: string): ActionResult {
  const task = findRedeliveryTask(taskId)
  if (!task) return fail(`没有找到补送任务 ${taskId}`)
  if (task.status === '待复核') {
    return fail(`补送任务 ${taskId} 仍在「待复核」，尚未核定移交，接办申请拒办`)
  }
  if (task.status === '已接办' || task.status === '已办结') {
    return ok(`补送任务 ${taskId} 已由 ${task.acceptOperator ?? '原分发员'} 接办`)
  }
  // 分发侧实际接办时，依据已办移交重新核对同一资格。
  const eligibility = checkRedeliveryEligibility(taskId)
  if (!eligibility.eligible) {
    return fail(`接办资格核对未通过：${eligibility.reasons.join('；')}`)
  }
  const timestamp = now()
  const tasks = loadTasks().map((item) =>
    item.id === taskId
      ? {
          ...item,
          status: '已接办' as RedeliveryStatus,
          acceptOperator: operator,
          acceptTimestamp: timestamp,
          updatedAt: timestamp,
          events: [...item.events, { type: '分发接办', operator, detail: `依据核定移交（${item.handoverOperator ?? ''}）核对资格后接办`, timestamp }],
        }
      : item,
  )
  persistTasks(tasks)
  return ok(`原分发员 ${operator} 已接办补送任务 ${taskId}，可安排补发并等待接收单位实收签收`)
}

// ====== 流程 7：接收单位实际收到并签收，生成补送分发记录 ======

export function confirmRedeliveryReceipt(taskId: string, operator: string): ActionResult {
  const task = findRedeliveryTask(taskId)
  if (!task) return fail(`没有找到补送任务 ${taskId}`)
  if (task.status !== '已接办') {
    return fail(`补送任务 ${taskId} 当前为「${task.status}」，需先由原分发员接办才能登记实收签收`)
  }
  const rows = listRows('distribution')
  const newId = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
  const timestamp = now().slice(0, 10)
  const entry: EntryRow = {
    id: newId,
    status: '已核准',
    pending: false,
    abnormal: false,
    '公报编号': task.bulletinCode,
    '接收单位': task.receiverUnit,
    '分发日期': timestamp,
    '分发标识': `RED-${task.id}`,
    '签收份数': '1',
    '签收状态': '补送签收',
    '补送编号': task.id,
    '争议编号': task.disputeId,
    '经手编辑': operator,
    '登记日期': timestamp,
    '备注': `依据补送任务 ${task.id} 补发，原争议 ${task.disputeId} 更正后重新实收`,
  }
  saveRows('distribution', [...rows, entry])

  const tasks = loadTasks().map((item) =>
    item.id === taskId
      ? {
          ...item,
          status: '已办结' as RedeliveryStatus,
          redeliveryDistributionId: newId,
          updatedAt: now(),
          events: [...item.events, { type: '实收签收', operator, detail: `补送分发记录 ${newId} 已签收`, timestamp: now() }],
        }
      : item,
  )
  persistTasks(tasks)
  return ok(`接收单位「${task.receiverUnit}」已实收签收，补送分发记录 ${newId} 生效，同步归档后写入实收份数`)
}

// ====== 流程 8：归档同步实收（按单位独立核算，不覆盖其他单位签收） ======

export interface SyncReceiptResult {
  updated: number
  details: { archiveId: number; bulletinCode: string; totalCopies: number; contributions: ReceiptContribution[] }[]
}

export function syncArchiveReceipts(operator: string): SyncReceiptResult {
  const archives = listRows('archive')
  const details: SyncReceiptResult['details'] = []
  let updated = 0
  const next = archives.map((arc) => {
    const code = bulletinCodeOfArchive(arc)
    if (!code) return arc
    const contributions = contributionsOfBulletin(code)
    const total = contributions.reduce((sum, c) => sum + c.effectiveCopies, 0)
    details.push({ archiveId: Number(arc.id), bulletinCode: code, totalCopies: total, contributions })
    if (String(arc['实收份数'] ?? '') !== String(total) || String(arc['保存份数'] ?? '') !== String(total) || String(arc['公报编号'] ?? '') !== code) {
      updated += 1
      const linkedDispute = contributions.find((c) => c.disputeId)?.disputeId
      const linkedTask = linkedDispute ? findDispute(linkedDispute)?.redeliveryTaskId ?? '' : ''
      const reviewState = String(arc['复核状态'] ?? '')
      return {
        ...arc,
        '公报编号': code,
        '实收份数': String(total),
        '保存份数': String(total),
        '争议编号': linkedDispute ?? arc['争议编号'] ?? '',
        '补送编号': linkedTask || arc['补送编号'] || '',
        '复核状态': reviewState || (linkedDispute ? '归档复核' : ''),
        '经手编辑': operator || String(arc['经手编辑'] ?? ''),
      }
    }
    return arc
  })
  if (updated > 0) saveRows('archive', next)
  return { updated, details }
}

// ====== 重开原档 / 重开台账：核对同笔争议与实际办理依据 ======

export interface ArchiveReviewDetail {
  archive: EntryRow
  bulletinCode: string
  contributions: ReceiptContribution[]
  disputes: SignDispute[]
  tasks: RedeliveryTask[]
}

export function getArchiveReviewDetail(archiveId: number): ArchiveReviewDetail | null {
  const archive = listRows('archive').find((item) => Number(item.id) === archiveId)
  if (!archive) return null
  const code = bulletinCodeOfArchive(archive)
  const disputes = loadDisputes().filter((item) => item.bulletinCode === code)
  const taskIds = new Set(disputes.map((item) => item.redeliveryTaskId).filter((id): id is string => Boolean(id)))
  const tasks = loadTasks().filter((item) => taskIds.has(item.id))
  return { archive, bulletinCode: code, contributions: code ? contributionsOfBulletin(code) : [], disputes, tasks }
}

export function getDistributionReviewDetail(distributionId: number) {
  const row = listRows('distribution').find((item) => Number(item.id) === distributionId)
  if (!row) return null
  const disputes = loadDisputes().filter((item) => item.rowId === distributionId)
  const taskIds = new Set(disputes.map((item) => item.redeliveryTaskId).filter((id): id is string => Boolean(id)))
  const tasks = loadTasks().filter((item) => taskIds.has(item.id))
  return { row, effectiveCopies: effectiveReceiptOf(row), disputes, tasks }
}
