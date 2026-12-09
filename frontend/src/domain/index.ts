import type { ActionOutcome, EntryRow } from '@/data/types'
import * as profile from './profile'
import * as bundle from './bundle'
import * as chunk from './chunk'
import * as waterfall from './waterfall'
import * as scriptcost from './scriptcost'
import * as layout from './layout'
import * as paint from './paint'
import * as cache from './cache'
import * as prefetch from './prefetch'
import * as font from './font'
import * as image from './image'
import * as thirdparty from './thirdparty'
import * as dom from './dom'
import * as lazy from './lazy'
import * as tree from './tree'
import * as report from './report'
import * as baseline from './baseline'
import * as compare from './compare'

const DOMAINS = {
  profile,
  bundle,
  chunk,
  waterfall,
  scriptcost,
  layout,
  paint,
  cache,
  prefetch,
  font,
  image,
  thirdparty,
  dom,
  lazy,
  tree,
  report,
  baseline,
  compare,
}

export function domainFor(key: string) {
  const domain = DOMAINS[key as keyof typeof DOMAINS]
  if (!domain) throw new Error(`没有登记名为 ${key} 的本地领域模块`)
  return domain as DomainModule
}

/**
 * 各领域模块共享的入口约定；采样、批准等可选钩子按模块实现。
 */
export type DomainModule = {
  validate(values: Record<string, string>): string[]
  validateCrossModule?(values: Record<string, string>): string[]
  aggregations?(rows: EntryRow[]): Record<string, unknown>
  detectAnomalies?(rows: EntryRow[]): { rowId: number; message: string }[]
  actionTarget(action: string): string | undefined
  /** 登记前补全派生字段（例如按耗时归类采样状态）。 */
  prepareValues?(values: Record<string, string>): Record<string, string>
  /** 动作的细粒度受理结论；返回 null 时走默认状态流转。 */
  handleAction?(row: EntryRow, action: string, rows: EntryRow[]): ActionOutcome | null
  /** 本模块数据写入后触发的跨模块回写。 */
  afterChange?(): void
}
