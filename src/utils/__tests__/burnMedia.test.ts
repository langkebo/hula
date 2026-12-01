import { describe, expect, it } from 'vitest'
import { collectMediaUrls } from '../burnMedia'

describe('collectMediaUrls', () => {
  it('收集 body 与 info 中的媒体地址并去重', () => {
    const body = {
      url: 'mxc://server/a',
      info: { thumbnail_url: 'mxc://server/b' },
      content: 'mxc://server/should-not-collect',
      extra: ['https://cdn.example.com/c.png', 'https://cdn.example.com/c.png']
    }
    expect(collectMediaUrls(body).sort()).toEqual(['https://cdn.example.com/c.png', 'mxc://server/a', 'mxc://server/b'])
  })

  it('忽略非媒体字符串与空值', () => {
    expect(collectMediaUrls({ body: 'hello', url: '' })).toEqual([])
    expect(collectMediaUrls(null)).toEqual([])
  })
})
