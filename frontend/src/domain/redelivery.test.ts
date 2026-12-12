import { describe, it, expect, beforeEach } from 'vitest'

import { saveRows, listRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import { registerNormalReceipt } from '@/domain/distribution'
import * as review from '@/domain/redelivery'
import { syncArchiveCopiesFromDistribution } from '@/domain/cross-module'

const CODE = 'GB2026-D01'
const UNIT_A = '城建处'
const UNIT_B = '城建处档案室'

function distributionRow(id: number, unit: string, extra: Partial<EntryRow> = {}): EntryRow {
  return {
    id,
    status: '已核准',
    pending: false,
    abnormal: false,
    '公报编号': CODE,
    '接收单位': unit,
    '分发日期': '2026-12-01',
    '分发标识': `DST-${id}`,
    '经手编辑': '分发员小赵',
    '登记日期': '2026-12-01',
    '签收份数': '1',
    '签收状态': '已签收',
    '备注': '',
    ...extra,
  }
}

function archiveRow(id: number, extra: Partial<EntryRow> = {}): EntryRow {
  return {
    id,
    status: '已核准',
    pending: false,
    abnormal: false,
    '归档日期': '2026-12-02',
    '保存份数': '2',
    '档案位置': `公报档案-${CODE}`,
    '档案标识': `ARCH-${CODE}`,
    '公报编号': CODE,
    '实收份数': '2',
    '复核状态': '',
    '争议编号': '',
    '补送编号': '',
    '经手编辑': '档案员小钱',
    '登记日期': '2026-12-02',
    '备注': '',
    ...extra,
  }
}

function seedTwoDistributions() {
  saveRows('distribution', [
    distributionRow(1, UNIT_A),
    distributionRow(2, UNIT_B),
  ])
  saveRows('archive', [archiveRow(10)])
}

function resetReviewStores() {
  review.resetRedeliveryStores()
}

describe('补送复核：签收争议与归档更正主流程', () => {
  beforeEach(() => {
    seedTwoDistributions()
    resetReviewStores()
  })

  it('分发员登记签收争议，再打开补送复核生成待复核任务', () => {
    const disputed = registerNormalReceipt(1, UNIT_A, '分发员小赵')
    expect(disputed.ok).toBe(true)

    const disputeResult = review.registerSignDispute(1, '分发员小赵', '城建处报告实际未收到', UNIT_A)
    expect(disputeResult.ok).toBe(true)
    const dispute = review.listDisputes().find((d) => d.rowId === 1)
    expect(dispute).toBeDefined()
    expect(dispute?.status).toBe('争议中')
    expect(dispute?.receiverUnit).toBe(UNIT_A)
    expect(dispute?.actualCopies).toBeNull()

    const row = listRows('distribution').find((r) => Number(r.id) === 1)
    expect(row?.abnormal).toBe(true)
    expect(String(row?.['签收状态'])).toBe('签收争议')

    const opened = review.openRedeliveryReview(dispute!.id, '分发员小赵')
    expect(opened.ok).toBe(true)
    const task = review.listRedeliveryTasks().find((t) => t.disputeId === dispute!.id)
    expect(task?.status).toBe('待复核')
    expect(task?.sourceHandler).toBe('分发员小赵')
  })

  it('待复核阶段原分发员实点补送应被拒办，原档仍显示零份和当前经手人', () => {
    const dispute = review.registerSignDispute(1, '分发员小赵', '未收到', UNIT_A)
    expect(dispute.ok).toBe(true)
    const d = review.findActiveDispute(1)!
    review.openRedeliveryReview(d.id, '分发员小赵')
    const task = review.listRedeliveryTasks().find((t) => t.disputeId === d.id)!

    // 档案员从归档管理同步实收，当场更正为零份（按本单位签收归属）。
    const corrected = review.archiveCorrectReceipt(10, d.id, 0, '档案员小钱', '实际未收到，更正为零份')
    expect(corrected.ok).toBe(true)
    const arc = listRows('archive').find((a) => Number(a.id) === 10)!
    expect(String(arc['实收份数'])).toBe('1') // 城建处 0 + 档案室 1
    expect(String(arc['保存份数'])).toBe('1')
    expect(String(arc['复核状态'])).toBe('归档复核')
    expect(String(arc['经手编辑'])).toBe('档案员小钱')

    // 待复核 → 接办必须被拒办。
    const rejected = review.acceptRedelivery(task.id, '分发员小赵')
    expect(rejected.ok).toBe(false)
    expect(rejected.message).toContain('待复核')

    // 原档仍保持零份（该单位贡献）与当前经手人。
    const detail = review.getArchiveReviewDetail(10)!
    const contribA = detail.contributions.find((c) => c.receiverUnit === UNIT_A)!
    expect(contribA.effectiveCopies).toBe(0)
    expect(String(detail.archive['经手编辑'])).toBe('档案员小钱')
  })

  it('复核人核定移交后，原分发员从分发台账实办接办同一笔补送', () => {
    const d = review.findActiveDispute(1) ?? (() => {
      review.registerSignDispute(1, '分发员小赵', '未收到', UNIT_A)
      return review.findActiveDispute(1)!
    })()
    review.openRedeliveryReview(d.id, '分发员小赵')
    review.archiveCorrectReceipt(10, d.id, 0, '档案员小钱')
    const task = review.listRedeliveryTasks().find((t) => t.disputeId === d.id)!

    // 移交前资格核对：依据争议更正结果 + 归档复核状态。
    const before = review.checkRedeliveryEligibility(task.id)
    expect(before.eligible).toBe(true)
    expect(before.basis.join('')).toContain(d.id)

    const approved = review.approveRedeliveryHandover(task.id, '复核人小孙')
    expect(approved.ok).toBe(true)
    expect(review.findRedeliveryTask(task.id)?.status).toBe('待接办')
    expect(String(listRows('archive').find((a) => Number(a.id) === 10)?.['复核状态'])).toBe('已移交')

    // 分发侧实际接办时依据已办移交再次核对同一资格。
    const accepted = review.acceptRedelivery(task.id, '分发员小赵')
    expect(accepted.ok).toBe(true)
    const done = review.findRedeliveryTask(task.id)!
    expect(done.status).toBe('已接办')
    expect(done.acceptOperator).toBe('分发员小赵')
    expect(done.handoverEligibility?.basis.length).toBeGreaterThan(0)
  })

  it('归档员直接交原分发员：相同步骤可立即接办并核对资格', () => {
    review.registerSignDispute(1, '分发员小赵', '未收到', UNIT_A)
    const d = review.findActiveDispute(1)!
    review.openRedeliveryReview(d.id, '分发员小赵')
    review.archiveCorrectReceipt(10, d.id, 0, '档案员小钱')
    const task = review.listRedeliveryTasks().find((t) => t.disputeId === d.id)!

    expect(review.approveRedeliveryHandover(task.id, '档案员小钱').ok).toBe(true)
    const accepted = review.acceptRedelivery(task.id, '分发员小赵')
    expect(accepted.ok).toBe(true)
    expect(review.findRedeliveryTask(task.id)?.status).toBe('已接办')
  })

  it('核定移交在更正缺失时拒办，差异留在归档复核', () => {
    review.registerSignDispute(1, '分发员小赵', '未收到', UNIT_A)
    const d = review.findActiveDispute(1)!
    review.openRedeliveryReview(d.id, '分发员小赵')
    const task = review.listRedeliveryTasks().find((t) => t.disputeId === d.id)!

    // 未做归档更正前，资格核对不通过，核定移交被拒。
    const blocked = review.approveRedeliveryHandover(task.id, '复核人小孙')
    expect(blocked.ok).toBe(false)
    expect(blocked.message).toContain('拒')
    expect(review.findRedeliveryTask(task.id)?.status).toBe('待复核')

    // 复核拒办也保持待复核。
    const reject = review.rejectRedeliveryReview(task.id, '复核人小孙', '材料不足')
    expect(reject.ok).toBe(true)
    expect(review.findRedeliveryTask(task.id)?.status).toBe('待复核')
    expect(review.findRedeliveryTask(task.id)?.events.at(-1)?.type).toBe('复核拒办')
  })

  it('重开原档可核对同笔争议与实际办理依据', () => {
    review.registerSignDispute(1, '分发员小赵', '未收到', UNIT_A)
    const d = review.findActiveDispute(1)!
    review.openRedeliveryReview(d.id, '分发员小赵')
    review.archiveCorrectReceipt(10, d.id, 0, '档案员小钱')
    const task = review.listRedeliveryTasks().find((t) => t.disputeId === d.id)!
    review.approveRedeliveryHandover(task.id, '复核人小孙')
    review.acceptRedelivery(task.id, '分发员小赵')

    const detail = review.getArchiveReviewDetail(10)!
    expect(detail.disputes.some((x) => x.id === d.id)).toBe(true)
    expect(detail.tasks.some((x) => x.id === task.id)).toBe(true)
    const corrected = review.findDispute(d.id)!
    expect(corrected.corrections.length).toBeGreaterThan(0)
    expect(corrected.corrections[0].source).toBe('archive')
    expect(corrected.corrections[0].actualCopies).toBe(0)
    expect(corrected.corrections[0].operator).toBe('档案员小钱')

    // 分发台账侧重开也能查到同笔争议。
    const distDetail = review.getDistributionReviewDetail(1)!
    expect(distDetail.disputes[0].id).toBe(d.id)
    expect(distDetail.effectiveCopies).toBe(0)
    expect(distDetail.tasks[0].id).toBe(task.id)
  })
})

describe('补送复核：单位签收归属权限', () => {
  beforeEach(() => {
    seedTwoDistributions()
    resetReviewStores()
  })

  it('档案室没有替城建处签收的权限（名称接近也不行）', () => {
    const denied = registerNormalReceipt(1, UNIT_B, '档案室人员')
    expect(denied.ok).toBe(false)
    expect(denied.message).toContain('没有替接收单位')
    expect(denied.message).toContain(UNIT_A)

    const disputeDenied = review.registerSignDispute(1, '档案室人员', '代签', UNIT_B)
    expect(disputeDenied.ok).toBe(false)
    expect(disputeDenied.message).toContain('没有替接收单位')
  })

  it('档案室签收自己的分发，同步后当场写入一份并可核对归属', () => {
    const own = registerNormalReceipt(2, UNIT_B, '档案室人员')
    expect(own.ok).toBe(true)
    // 城建处仍有一笔争议并更正为 0，档案室不受影响。
    review.registerSignDispute(1, '分发员小赵', '未收到', UNIT_A)
    const d = review.findActiveDispute(1)!
    review.archiveCorrectReceipt(10, d.id, 0, '档案员小钱')

    const result = review.syncArchiveReceipts('档案员小钱')
    expect(result.updated).toBeGreaterThanOrEqual(0)
    const detail = review.getArchiveReviewDetail(10)!
    expect(detail.contributions.find((c) => c.receiverUnit === UNIT_B)?.effectiveCopies).toBe(1)
    expect(detail.contributions.find((c) => c.receiverUnit === UNIT_A)?.effectiveCopies).toBe(0)
    expect(String(detail.archive['实收份数'])).toBe('1')
    // 这一份能核对到城建处档案室的实际签收。
    const b = listRows('distribution').find((r) => Number(r.id) === 2)!
    expect(String(b['接收单位'])).toBe(UNIT_B)
    expect(review.effectiveReceiptOf(b)).toBe(1)
  })

  it('争议复核只变更本单位分发行，不改动另一接收单位的签收记录', () => {
    review.registerSignDispute(1, '分发员小赵', '未收到', UNIT_A)
    const d = review.findActiveDispute(1)!
    review.archiveCorrectReceipt(10, d.id, 0, '档案员小钱')

    const rowB = listRows('distribution').find((r) => Number(r.id) === 2)!
    expect(rowB.abnormal).toBe(false)
    expect(String(rowB['签收状态'])).toBe('已签收')
    expect(review.effectiveReceiptOf(rowB)).toBe(1)
    expect(review.listDisputes().filter((x) => x.receiverUnit === UNIT_B)).toHaveLength(0)
  })

  it('归档更正不能跨公报写入另一接收单位的记录', () => {
    review.registerSignDispute(1, '分发员小赵', '未收到', UNIT_A)
    const d = review.findActiveDispute(1)!
    // 造一个别的公报的归档行。
    saveRows('archive', [...listRows('archive'), archiveRow(11, { '公报编号': 'GB9999-OTHER', '档案标识': 'ARCH-OTHER' })])
    const cross = review.archiveCorrectReceipt(11, d.id, 0, '档案员小钱')
    expect(cross.ok).toBe(false)
    expect(cross.message).toContain('不一致')
  })
})

describe('补送复核：补送生效后的实收恢复', () => {
  beforeEach(() => {
    seedTwoDistributions()
    resetReviewStores()
  })

  it('城建处重新实收签收后，再同步才写入两份并保留两笔有效签收', () => {
    review.registerSignDispute(1, '分发员小赵', '未收到', UNIT_A)
    const d = review.findActiveDispute(1)!
    review.openRedeliveryReview(d.id, '分发员小赵')
    review.archiveCorrectReceipt(10, d.id, 0, '档案员小钱')
    const task = review.listRedeliveryTasks().find((t) => t.disputeId === d.id)!
    review.approveRedeliveryHandover(task.id, '复核人小孙')
    review.acceptRedelivery(task.id, '分发员小赵')

    // 城建处实际收到并签收：生成补送分发行。
    const receipt = review.confirmRedeliveryReceipt(task.id, '分发员小赵')
    expect(receipt.ok).toBe(true)
    const newRow = listRows('distribution').find((r) => String(r['分发标识']) === `RED-${task.id}`)!
    expect(newRow).toBeDefined()
    expect(String(newRow['接收单位'])).toBe(UNIT_A)
    expect(String(newRow['签收状态'])).toBe('补送签收')
    expect(review.findRedeliveryTask(task.id)?.status).toBe('已办结')

    // 同步后两份：城建处补送 1 + 档案室 1；原争议行仍是 0。
    review.syncArchiveReceipts('档案员小钱')
    const detail = review.getArchiveReviewDetail(10)!
    expect(String(detail.archive['实收份数'])).toBe('2')
    const valid = detail.contributions.filter((c) => c.effectiveCopies > 0)
    expect(valid).toHaveLength(2)
    expect(valid.map((c) => c.receiverUnit).sort()).toEqual([UNIT_A, UNIT_B].sort())

    // 重开档案能查到原签收争议的更正结果。
    const original = review.findDispute(d.id)!
    expect(original.status).toBe('已更正')
    expect(original.actualCopies).toBe(0)
    expect(original.corrections[0].reason).toContain('0 份')
  })

  it('未接办前不能登记实收签收', () => {
    review.registerSignDispute(1, '分发员小赵', '未收到', UNIT_A)
    const d = review.findActiveDispute(1)!
    review.openRedeliveryReview(d.id, '分发员小赵')
    review.archiveCorrectReceipt(10, d.id, 0, '档案员小钱')
    const task = review.listRedeliveryTasks().find((t) => t.disputeId === d.id)!
    const blocked = review.confirmRedeliveryReceipt(task.id, '分发员小赵')
    expect(blocked.ok).toBe(false)
    expect(blocked.message).toContain('需先')
  })
})

describe('普通签收与既有同步流程不依赖复核资源', () => {
  beforeEach(() => {
    seedTwoDistributions()
    resetReviewStores()
  })

  it('普通签收登记由主包领域函数办理，无需争议数据', () => {
    saveRows('distribution', [
      distributionRow(1, UNIT_A, { status: '拟稿', pending: true, '签收份数': '', '签收状态': '' }),
    ])
    const result = registerNormalReceipt(1, UNIT_A, '分发员小赵')
    expect(result.ok).toBe(true)
    const row = listRows('distribution').find((r) => Number(r.id) === 1)!
    expect(row.status).toBe('已核准')
    expect(String(row['签收份数'])).toBe('1')
    expect(String(row['签收状态'])).toBe('已签收')
    expect(review.listDisputes()).toHaveLength(0)
  })

  it('既有同步分发份数流程保持可用', () => {
    const result = syncArchiveCopiesFromDistribution()
    expect(typeof result.updated).toBe('number')
  })
})
