import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildAbsoluteEndpointUrl } from '../MatrixRawUploadChannel'

const { getMatrixHomeserverUrlMock } = vi.hoisted(() => ({
  getMatrixHomeserverUrlMock: vi.fn()
}))

vi.mock('../matrixClientAccessor', () => ({
  getMatrixHomeserverUrl: getMatrixHomeserverUrlMock
}))

vi.mock('@/services/backend', () => ({
  resolveMatrixRuntimeEndpointConfig: () => ({ homeserverUrl: 'https://fallback.matrix.test' })
}))

describe('buildAbsoluteEndpointUrl', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getMatrixHomeserverUrlMock.mockReturnValue('https://hs.example.com/')
  })

  it('拼接 homeserver 与相对路径（去重斜杠）', () => {
    expect(buildAbsoluteEndpointUrl('_matrix/media/v3/upload')).toBe('https://hs.example.com/_matrix/media/v3/upload')
  })

  it('保留绝对 URL', () => {
    expect(buildAbsoluteEndpointUrl('https://other.example.com/x')).toBe('https://other.example.com/x')
  })

  it('追加并编码查询参数', () => {
    const url = buildAbsoluteEndpointUrl('_matrix/media/v3/upload', { filename: 'a b.txt', content_type: 'text/plain' })
    expect(url).toContain('filename=a+b.txt')
    expect(url).toContain('content_type=text%2Fplain')
  })

  it('homeserver 缺失时回退到运行时配置', () => {
    getMatrixHomeserverUrlMock.mockReturnValue(null)
    expect(buildAbsoluteEndpointUrl('x')).toBe('https://fallback.matrix.test/x')
  })
})
