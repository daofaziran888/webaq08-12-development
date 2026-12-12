import { listRows, saveRows } from '@/data/local-store'
import type { ActionResult, EntryRow } from '@/data/types'

export const MODULE = 'distribution'
export const ENTITY = '分发记录'
export const NAME = '分发记录'
export const OPERATION_TERM = "登记分发"
export const FIELDS = ["公报编号", "接收单位", "分发日期", "分发标识", "经手编辑", "登记日期", "签收份数", "签收状态", "争议编号", "补送编号", "备注"]
export const REQUIRED_FIELDS = ["公报编号", "接收单位", "分发日期"]
export const STATUS_ORDER = ["拟稿", "待审读", "已核准", "已撤回"]
export const ACTION_RULES: Record<string, string> = {
  "登记分发": "已核准",
  "送交审读": "待审读",
  "申请撤回": "已撤回",
  "签收登记": "已核准",
}

// 签收争议与补送复核动作由补送复核专用模块（懒加载）承接，
// 不在通用动作目标表中登记，普通分发台账办理不会触发专用资源下载。
export const REDelivery_ACTIONS = ["签收争议", "补送复核"] as const

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

/**
 * 签收归属核对：只有分发行登记的接收单位本单位才能签收/争议/更正。
 * 名称接近但不完全相等（如「城建处」与「城建处档案室」）一律视为不同单位。
 * actingUnit 为空表示沿用既有内部流程，不额外阻断。
 */
export function assertUnitAuthority(row: EntryRow, actingUnit: string): ActionResult | null {
  const owner = String(row['接收单位'] ?? '').trim()
  const actor = actingUnit.trim()
  if (!actor) return null
  if (owner !== actor) {
    return { ok: false, message: `「${actor}」没有替接收单位「${owner}」签收的权限` }
  }
  return null
}

/**
 * 普通签收登记：始终在主包内可办，不依赖补送复核专用资源。
 * 仅本接收单位可签收自己的分发行。
 */
export function registerNormalReceipt(distributionId: number, actingUnit: string, operator = ''): ActionResult {
  const rows = listRows(MODULE)
  const row = rows.find((item) => Number(item.id) === distributionId)
  if (!row) return { ok: false, message: `没有找到编号为 ${distributionId} 的分发记录` }
  if (row.status === '已撤回') return { ok: false, message: '这条分发记录已撤回，不能签收' }
  const denied = assertUnitAuthority(row, actingUnit)
  if (denied) return denied
  if (row.status === '已核准' && String(row['签收状态'] ?? '') !== '签收争议') {
    return { ok: true, message: '这条分发记录已完成签收登记' }
  }
  const next = rows.map((item) =>
    Number(item.id) === distributionId
      ? {
          ...item,
          status: '已核准',
          pending: false,
          abnormal: false,
          '签收份数': '1',
          '签收状态': '已签收',
          '经手编辑': operator || String(item['经手编辑'] ?? ''),
        }
      : item,
  )
  saveRows(MODULE, next)
  return { ok: true, message: `接收单位「${String(row['接收单位'] ?? '')}」签收登记完成，实收 1 份` }
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}
