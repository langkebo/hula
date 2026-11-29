import { describe, expect, it } from 'vitest'
import { findAdminNavItem } from '../useAdminNav'

const items = [
  { path: '/admin/federation', label: '联邦管理' },
  { path: '/admin/federation-monitor', label: '联邦监控' },
  { path: '/admin/rooms', label: '房间管理' },
  { path: '/admin/rooms/deep', label: '深层房间页' }
]

describe('findAdminNavItem', () => {
  it('精确匹配优先于前缀匹配', () => {
    expect(findAdminNavItem(items, '/admin/federation-monitor')?.label).toBe('联邦监控')
  })

  it('子路由按最长前缀匹配', () => {
    expect(findAdminNavItem(items, '/admin/rooms/deep/detail')?.label).toBe('深层房间页')
    expect(findAdminNavItem(items, '/admin/rooms/123')?.label).toBe('房间管理')
  })

  it('未匹配时返回 undefined', () => {
    expect(findAdminNavItem(items, '/admin/cas')).toBeUndefined()
  })
})
