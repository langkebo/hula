import type { RouteLocationNormalizedLoaded, Router } from 'vue-router'
import type { HighlightSegment } from '@/components/friend/highlightSearchMatch'
import { highlightSearchMatch } from '@/components/friend/highlightSearchMatch'
import type { SearchResult } from '@/services/matrix/MatrixSearchService'

export const highlightTextSegments = (text: string, query: string): HighlightSegment[] => {
  return highlightSearchMatch(text || '', query)
}

export const extractMessagePreview = (msg: SearchResult): string => {
  const body = msg.content?.body
  if (typeof body === 'string') return body
  return ''
}

export const formatMessageTime = (ts: number): string => {
  if (!ts) return ''
  const date = new Date(ts)
  const now = new Date()
  const isToday = date.toDateString() === now.toDateString()
  if (isToday) {
    return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
  }
  return date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })
}

/** 将搜索词同步到路由 query，供中间栏落地页感知当前搜索状态 */
export const syncRouteQuery = (route: RouteLocationNormalizedLoaded, router: Router, value: string) => {
  if (route.name !== 'search') return
  const nextQuery = value.trim()
  const currentQuery = typeof route.query.q === 'string' ? route.query.q : ''
  if (currentQuery === nextQuery) return
  void router.replace({
    name: 'search',
    query: {
      ...route.query,
      ...(nextQuery ? { q: nextQuery } : { q: undefined })
    }
  })
}
