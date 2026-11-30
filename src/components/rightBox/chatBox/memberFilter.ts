import type { UserItem } from '@/services/types'

/**
 * 按关键字过滤群成员，匹配昵称或群昵称（大小写不敏感）。
 * @param list 成员列表
 * @param keyword 已转小写并去除首尾空白的关键字
 * @returns 命中关键字的成员数组；关键字为空时返回浅拷贝
 */
export const filterMembersByKeyword = (list: UserItem[], keyword: string): UserItem[] => {
  if (!keyword) return Array.isArray(list) ? [...list] : []
  return list.filter((member) => {
    const matchName = member.name?.toLowerCase().includes(keyword)
    const matchMyName = member.myName?.toLowerCase().includes(keyword)
    return matchName || matchMyName
  })
}
