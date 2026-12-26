import { fetch as nativeFetch } from '@tauri-apps/plugin-http'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  __resetRuntimeFetchWarningForTests,
  classifyFetchEndpoint,
  getRuntimeAwareFetch,
  getRuntimeAwareFetchFn,
  getRuntimeFetchMetrics,
  isExpectedNonSuccess
} from '../runtimeFetch'

const { warnMock, debugMock, emitMock } = vi.hoisted(() => ({
  warnMock: vi.fn(),
  debugMock: vi.fn(),
  emitMock: vi.fn()
}))

vi.mock('@tauri-apps/plugin-http', () => ({
  fetch: vi.fn()
}))

vi.mock('@/composables/common/useMitt', () => ({
  useMitt: {
    emit: emitMock,
    on: vi.fn(),
    off: vi.fn()
  }
}))

vi.mock('@/utils/Logger', () => ({
  createLogger: () => ({
    warn: warnMock,
    error: vi.fn(),
    info: vi.fn(),
    debug: debugMock
  })
}))

describe('runtimeFetch', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllGlobals()
    __resetRuntimeFetchWarningForTests()
  })

  it('uses browser fetch outside tauri runtime', async () => {
    const browserFetch = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal('fetch', browserFetch)

    const runtimeFetch = getRuntimeAwareFetch()
    await runtimeFetch('http://localhost:28008/_matrix/client/v3/login')

    expect(browserFetch).toHaveBeenCalledWith('http://localhost:28008/_matrix/client/v3/login', {
      credentials: 'omit'
    })
    expect(getRuntimeAwareFetchFn()).toBeTypeOf('function')
  })

  it('uses tauri native fetch in tauri runtime', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} } as Window & { __TAURI_INTERNALS__: unknown })
    ;(nativeFetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true })

    const runtimeFetch = getRuntimeAwareFetch()
    await runtimeFetch('http://localhost:28008/_matrix/client/v3/login')

    expect(nativeFetch).toHaveBeenCalledWith('http://localhost:28008/_matrix/client/v3/login', {
      credentials: 'omit'
    })
    expect(getRuntimeAwareFetchFn()).toBeTypeOf('function')
  })

  it('does not relax TLS checks in tauri runtime', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} } as Window & { __TAURI_INTERNALS__: unknown })
    ;(nativeFetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true })

    const runtimeFetch = getRuntimeAwareFetch()
    await runtimeFetch('https://matrix.test/_matrix/client/v3/login', {
      method: 'POST'
    })

    expect(nativeFetch).toHaveBeenCalledWith('https://matrix.test/_matrix/client/v3/login', {
      credentials: 'omit',
      method: 'POST'
    })
  })

  it('retries transient native fetch failures before falling back to browser fetch', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} } as Window & { __TAURI_INTERNALS__: unknown })
    const browserFetch = vi.fn().mockResolvedValue({ ok: true, status: 200 })
    vi.stubGlobal('fetch', browserFetch)
    ;(nativeFetch as unknown as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new Error('error sending request for url (http://10.0.2.2:8008/_matrix/client/versions)'))
      .mockResolvedValueOnce({ ok: true, status: 200 })

    const runtimeFetch = getRuntimeAwareFetch()
    const response = await runtimeFetch('http://10.0.2.2:8008/_matrix/client/versions')

    expect(response.ok).toBe(true)
    expect(nativeFetch).toHaveBeenCalledTimes(2)
    expect(browserFetch).not.toHaveBeenCalled()
  })

  it('retries transient native failures with 200ms then 400ms backoff and recovers without browser fallback', async () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal('window', { __TAURI_INTERNALS__: {} } as Window & { __TAURI_INTERNALS__: unknown })
      const browserFetch = vi.fn().mockResolvedValue({ ok: true, status: 200 })
      vi.stubGlobal('fetch', browserFetch)
      ;(nativeFetch as unknown as ReturnType<typeof vi.fn>)
        .mockRejectedValueOnce(new Error('error sending request for url (https://matrix.test/_matrix/client/versions)'))
        .mockRejectedValueOnce(new Error('error sending request for url (https://matrix.test/_matrix/client/versions)'))
        .mockResolvedValueOnce({ ok: true, status: 200 })

      const runtimeFetch = getRuntimeAwareFetch()
      const promise = runtimeFetch('https://matrix.test/_matrix/client/versions')
      await vi.advanceTimersByTimeAsync(0)
      expect(nativeFetch).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(199)
      expect(nativeFetch).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(nativeFetch).toHaveBeenCalledTimes(2)

      await vi.advanceTimersByTimeAsync(399)
      expect(nativeFetch).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(1)
      const response = await promise

      expect(response.ok).toBe(true)
      expect(nativeFetch).toHaveBeenCalledTimes(3)
      expect(browserFetch).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('aborts hung crypto-critical native fetch after timeout', async () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal('window', { __TAURI_INTERNALS__: {} } as Window & { __TAURI_INTERNALS__: unknown })
      const browserFetch = vi.fn().mockResolvedValue({ ok: true, status: 200 })
      vi.stubGlobal('fetch', browserFetch)
      ;(nativeFetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(
        (_input: unknown, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(new Error('Request cancelled')))
          })
      )

      const runtimeFetch = getRuntimeAwareFetch()
      const promise = runtimeFetch('http://10.0.2.2:8008/_matrix/client/v3/keys/claim', { method: 'POST' })
      const assertion = expect(promise).rejects.toThrow(/timed out after 8000ms/)
      await vi.advanceTimersByTimeAsync(8000)
      await assertion
      expect(browserFetch).not.toHaveBeenCalled()
      expect(nativeFetch).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('enforces crypto timeout even when SDK passes a caller signal', async () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal('window', { __TAURI_INTERNALS__: {} } as Window & { __TAURI_INTERNALS__: unknown })
      const browserFetch = vi.fn().mockResolvedValue({ ok: true, status: 200 })
      vi.stubGlobal('fetch', browserFetch)
      ;(nativeFetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(
        (_input: unknown, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(new Error('Request cancelled')))
          })
      )

      const callerController = new AbortController()
      const runtimeFetch = getRuntimeAwareFetch()
      const promise = runtimeFetch('http://10.0.2.2:8008/_matrix/client/v3/sendToDevice/m.room.encrypted/txn1', {
        method: 'PUT',
        signal: callerController.signal
      })
      const assertion = expect(promise).rejects.toMatchObject({ name: 'CryptoRequestTimeoutError' })
      await vi.advanceTimersByTimeAsync(8000)
      await assertion
      expect(browserFetch).not.toHaveBeenCalled()
      expect(nativeFetch).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps caller abort for crypto-critical requests without converting it to timeout', async () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal('window', { __TAURI_INTERNALS__: {} } as Window & { __TAURI_INTERNALS__: unknown })
      ;(nativeFetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(
        (_input: unknown, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(new Error('Request cancelled')))
          })
      )

      const callerController = new AbortController()
      const runtimeFetch = getRuntimeAwareFetch()
      const promise = runtimeFetch('http://10.0.2.2:8008/_matrix/client/v3/keys/claim', {
        method: 'POST',
        signal: callerController.signal
      })
      const assertion = expect(promise).rejects.toMatchObject({ name: 'AbortError' })
      await vi.advanceTimersByTimeAsync(1000)
      callerController.abort()
      await assertion
      expect(nativeFetch).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('falls back to browser fetch when tauri native fetch throws', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} } as Window & { __TAURI_INTERNALS__: unknown })
    const browserFetch = vi.fn().mockResolvedValue({ ok: true, status: 200 })
    vi.stubGlobal('fetch', browserFetch)
    ;(nativeFetch as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('error sending request for url (https://matrix.test/_matrix/client/v3/login)')
    )

    const runtimeFetch = getRuntimeAwareFetch()
    const response = await runtimeFetch('https://matrix.test/_matrix/client/v3/login', {
      method: 'POST'
    })

    expect(response.ok).toBe(true)
    expect(nativeFetch).toHaveBeenCalledWith('https://matrix.test/_matrix/client/v3/login', {
      credentials: 'omit',
      method: 'POST'
    })
    expect(browserFetch).toHaveBeenCalledWith('https://matrix.test/_matrix/client/v3/login', {
      credentials: 'omit',
      method: 'POST'
    })
    expect(warnMock).toHaveBeenCalledTimes(2)
  })

  it('aggregates repeated native-fetch failures per host: warn once, then debug', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} } as Window & { __TAURI_INTERNALS__: unknown })
    const browserFetch = vi.fn().mockResolvedValue({ ok: true, status: 200 })
    vi.stubGlobal('fetch', browserFetch)
    ;(nativeFetch as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('url not allowed on the configured scope')
    )

    const runtimeFetch = getRuntimeAwareFetch()
    await runtimeFetch('https://matrix.test/_matrix/client/v3/login')
    await runtimeFetch('https://matrix.test/_matrix/client/v3/capabilities')
    await runtimeFetch('https://matrix.test/_matrix/client/v3/keys/query')

    expect(browserFetch).toHaveBeenCalledTimes(3)
    // 同一 host 的原生异常只 warn 1 次（首次）+ 1 次全局回退 warn = 2 条 WARN；
    // 其余 2 次降级为 debug，避免 /sync 与 presence 心跳把日志刷屏。
    expect(warnMock).toHaveBeenCalledTimes(2)
    expect(debugMock).toHaveBeenCalledTimes(2)
    expect(warnMock.mock.calls.some(([msg]) => String(msg).includes('同一 host 后续异常降为 debug'))).toBe(true)
  })

  it('warns once per distinct host when several hosts fail natively', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} } as Window & { __TAURI_INTERNALS__: unknown })
    const browserFetch = vi.fn().mockResolvedValue({ ok: true, status: 200 })
    vi.stubGlobal('fetch', browserFetch)
    ;(nativeFetch as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('scope denied'))

    const runtimeFetch = getRuntimeAwareFetch()
    await runtimeFetch('https://matrix.test/_matrix/client/v3/login')
    await runtimeFetch('https://hs.example.com/_matrix/client/v3/login')

    // 2 个不同 host 各 warn 1 次原生异常 + 各 1 次 host 级浏览器回退 warn = 4 条 WARN，0 条 debug
    expect(warnMock).toHaveBeenCalledTimes(4)
    expect(debugMock).not.toHaveBeenCalled()
  })

  it('treats 401 on the guest capability probe as expected and logs at debug', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} } as Window & { __TAURI_INTERNALS__: unknown })
    ;(nativeFetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      status: 401,
      headers: { get: () => null }
    })

    const runtimeFetch = getRuntimeAwareFetch()
    const response = await runtimeFetch('https://matrix.test/_matrix/client/v3/account/guest')

    expect(response.status).toBe(401)
    expect(warnMock).not.toHaveBeenCalled()
    expect(debugMock).toHaveBeenCalledTimes(1)
  })

  it('still warns on 401 outside the guest capability probe', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} } as Window & { __TAURI_INTERNALS__: unknown })
    ;(nativeFetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      status: 401,
      headers: { get: () => null }
    })

    const runtimeFetch = getRuntimeAwareFetch()
    await runtimeFetch('https://matrix.test/_matrix/client/v3/profile/@alice:matrix.test')

    expect(warnMock).toHaveBeenCalledTimes(1)
  })

  it('does not fall back to browser fetch when the request signal is aborted', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} } as Window & { __TAURI_INTERNALS__: unknown })
    const browserFetch = vi.fn().mockResolvedValue({ ok: true, status: 200 })
    vi.stubGlobal('fetch', browserFetch)

    const controller = new AbortController()
    // 模拟 Tauri RID 竞态：abort 触发 fetch_cancel 后 fetch_send 拿到失效的 rid
    ;(nativeFetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      controller.abort()
      throw new Error('resource id invalid')
    })

    const runtimeFetch = getRuntimeAwareFetch()
    await expect(
      runtimeFetch('https://matrix.test/_matrix/client/v3/sync', { signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' })

    expect(browserFetch).not.toHaveBeenCalled()
  })

  it('normalizes tauri "Request cancelled" errors to AbortError', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} } as Window & { __TAURI_INTERNALS__: unknown })
    const browserFetch = vi.fn().mockResolvedValue({ ok: true, status: 200 })
    vi.stubGlobal('fetch', browserFetch)

    const controller = new AbortController()
    controller.abort()
    ;(nativeFetch as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Request cancelled'))

    const runtimeFetch = getRuntimeAwareFetch()
    await expect(
      runtimeFetch('https://matrix.test/_matrix/client/v3/sync', { signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' })

    expect(browserFetch).not.toHaveBeenCalled()
  })

  it('stops browser fetch retries once the signal aborts mid-flight', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} } as Window & { __TAURI_INTERNALS__: unknown })

    const controller = new AbortController()
    const browserFetch = vi.fn().mockImplementation(async () => {
      controller.abort()
      throw new Error('Failed to fetch')
    })
    vi.stubGlobal('fetch', browserFetch)
    ;(nativeFetch as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('error sending request'))

    const runtimeFetch = getRuntimeAwareFetch()
    await expect(
      runtimeFetch('https://matrix.test/_matrix/client/v3/keys/query', {
        method: 'POST',
        signal: controller.signal
      })
    ).rejects.toMatchObject({ name: 'AbortError' })

    // 信号已中止，不得继续退避重试
    expect(browserFetch).toHaveBeenCalledTimes(1)
  })

  it('falls back to browser fetch and retries for genuine network failures without an abort signal', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} } as Window & { __TAURI_INTERNALS__: unknown })

    const browserFetch = vi
      .fn()
      .mockRejectedValueOnce(new Error('Failed to fetch'))
      .mockResolvedValue({ ok: true, status: 200 })
    vi.stubGlobal('fetch', browserFetch)
    // 真正的网络层错误（连接被拒 / 服务端不可达），不是 Tauri 取消错误
    ;(nativeFetch as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('error sending request for url (https://matrix.test/_matrix/client/v3/capabilities)')
    )

    const runtimeFetch = getRuntimeAwareFetch()
    const response = await runtimeFetch('https://matrix.test/_matrix/client/v3/capabilities')

    expect(response.ok).toBe(true)
    expect(browserFetch).toHaveBeenCalledTimes(2)
  })

  it('normalizes tauri "resource id invalid" to AbortError and never falls back, even without an explicit abort signal', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} } as Window & { __TAURI_INTERNALS__: unknown })
    const browserFetch = vi.fn().mockResolvedValue({ ok: true, status: 200 })
    vi.stubGlobal('fetch', browserFetch)
    // 真实 Tauri 报错格式：The resource id <rid> is invalid.
    ;(nativeFetch as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('The resource id 3191644895 is invalid.')
    )

    const runtimeFetch = getRuntimeAwareFetch()
    await expect(
      runtimeFetch('https://matrix.test/_matrix/client/unstable/org.matrix.simplified_msc3575/sync')
    ).rejects.toMatchObject({ name: 'AbortError' })

    // 不得回退浏览器 fetch / 不得重放 SDK 已放弃的 /sync 长轮询
    expect(browserFetch).not.toHaveBeenCalled()
  })

  it('preserves explicit credentials when provided', async () => {
    const browserFetch = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal('fetch', browserFetch)

    const runtimeFetch = getRuntimeAwareFetch()
    await runtimeFetch('http://localhost:28008/_matrix/client/v3/login', {
      credentials: 'include',
      method: 'POST'
    })

    expect(browserFetch).toHaveBeenCalledWith('http://localhost:28008/_matrix/client/v3/login', {
      credentials: 'include',
      method: 'POST'
    })
  })
})

describe('runtimeFetch 会话失效广播', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllGlobals()
    __resetRuntimeFetchWarningForTests()
  })

  const mockUnknownTokenResponse = () => ({
    ok: false,
    status: 401,
    headers: new Headers(),
    clone: () => ({ json: async () => ({ errcode: 'M_UNKNOWN_TOKEN' }) })
  })

  it('401 M_UNKNOWN_TOKEN 广播时携带请求所用的 access token', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} } as Window & { __TAURI_INTERNALS__: unknown })
    ;(nativeFetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(mockUnknownTokenResponse())

    const runtimeFetch = getRuntimeAwareFetch()
    await runtimeFetch('https://matrix.test/_matrix/client/v3/sync', {
      headers: { Authorization: 'Bearer old-token' }
    })

    await vi.waitFor(() => expect(emitMock).toHaveBeenCalled())
    expect(emitMock).toHaveBeenCalledWith(expect.anything(), { accessToken: 'old-token' })
  })

  it('缺少 Authorization 头时从 access_token 查询参数提取 token', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} } as Window & { __TAURI_INTERNALS__: unknown })
    ;(nativeFetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(mockUnknownTokenResponse())

    const runtimeFetch = getRuntimeAwareFetch()
    await runtimeFetch('https://matrix.test/_matrix/client/v3/sync?access_token=query-token')

    await vi.waitFor(() => expect(emitMock).toHaveBeenCalled())
    expect(emitMock).toHaveBeenCalledWith(expect.anything(), { accessToken: 'query-token' })
  })

  it('非 M_UNKNOWN_TOKEN 的 401 不触发会话失效', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} } as Window & { __TAURI_INTERNALS__: unknown })
    ;(nativeFetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      status: 401,
      headers: new Headers(),
      clone: () => ({ json: async () => ({ errcode: 'M_FORBIDDEN' }) })
    })

    const runtimeFetch = getRuntimeAwareFetch()
    await runtimeFetch('https://matrix.test/_matrix/client/v3/profile/@alice:matrix.test')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(emitMock).not.toHaveBeenCalled()
  })

  it('登录端点的 401 不触发会话失效', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} } as Window & { __TAURI_INTERNALS__: unknown })
    ;(nativeFetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(mockUnknownTokenResponse())

    const runtimeFetch = getRuntimeAwareFetch()
    await runtimeFetch('https://matrix.test/_matrix/client/v3/login', { method: 'POST' })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(emitMock).not.toHaveBeenCalled()
  })
})

describe('isExpectedNonSuccess', () => {
  it('把能力探测与权限结论视为预期结果', () => {
    expect(isExpectedNonSuccess('https://matrix.test/_matrix/vendor/v1/friends?limit=0', 400)).toBe(true)
    expect(isExpectedNonSuccess('https://matrix.test/_synapse/admin/v1/whoami', 403)).toBe(true)
    expect(isExpectedNonSuccess('https://matrix.test/_matrix/client/v3/account/guest', 401)).toBe(true)
    expect(isExpectedNonSuccess('https://matrix.test/_matrix/client/v3/presence/@a:b/status', 403)).toBe(true)
    expect(isExpectedNonSuccess('https://matrix.test/_matrix/client/v3/rooms/x/state', 404)).toBe(true)
  })

  it('真实失败仍然按异常处理', () => {
    expect(isExpectedNonSuccess('https://matrix.test/_matrix/client/v3/rooms/x/send', 400)).toBe(false)
    expect(isExpectedNonSuccess('https://matrix.test/_synapse/admin/v1/users', 403)).toBe(false)
    expect(isExpectedNonSuccess('https://matrix.test/_matrix/client/v3/sync', 500)).toBe(false)
  })
})

describe('runtimeFetch 观测指标与 fallback 语义（O-3）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllGlobals()
    __resetRuntimeFetchWarningForTests()
  })

  it('记录 nativeFetch 重试恢复指标并输出可追踪告警', async () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal('window', { __TAURI_INTERNALS__: {} } as Window & { __TAURI_INTERNALS__: unknown })
      const browserFetch = vi.fn().mockResolvedValue({ ok: true, status: 200 })
      vi.stubGlobal('fetch', browserFetch)
      ;(nativeFetch as unknown as ReturnType<typeof vi.fn>)
        .mockRejectedValueOnce(new Error('error sending request for url (https://matrix.test/_matrix/client/versions)'))
        .mockResolvedValueOnce({ ok: true, status: 200 })

      const runtimeFetch = getRuntimeAwareFetch()
      const promise = runtimeFetch('https://matrix.test/_matrix/client/versions')
      await vi.advanceTimersByTimeAsync(200)
      const response = await promise

      expect(response.ok).toBe(true)
      expect(browserFetch).not.toHaveBeenCalled()
      const snapshot = getRuntimeFetchMetrics()
      expect(snapshot.totals).toMatchObject({
        nativeAttempts: 2,
        nativeFailures: 1,
        nativeRetries: 1,
        nativeRetryRecoveries: 1,
        nativeExhausted: 0,
        browserFallbacks: 0
      })
      expect(snapshot.hosts['matrix.test']).toMatchObject({
        nativeAttempts: 2,
        nativeRetryRecoveries: 1
      })
      expect(warnMock.mock.calls.some(([msg]) => String(msg).includes('nativeFetch 瞬时失败后重试恢复'))).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('记录浏览器 fallback 成功指标与端点分类，并在告警中携带汇总计数', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} } as Window & { __TAURI_INTERNALS__: unknown })
    const browserFetch = vi.fn().mockResolvedValue({ ok: true, status: 200 })
    vi.stubGlobal('fetch', browserFetch)
    ;(nativeFetch as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('scope denied'))

    const runtimeFetch = getRuntimeAwareFetch()
    const response = await runtimeFetch('https://matrix.test/_matrix/client/v3/login')

    expect(response.ok).toBe(true)
    const snapshot = getRuntimeFetchMetrics()
    expect(snapshot.totals).toMatchObject({
      nativeAttempts: 1,
      nativeFailures: 1,
      nativeExhausted: 1,
      browserFallbacks: 1,
      browserFallbackSuccesses: 1,
      browserFallbackFailures: 0
    })
    expect(snapshot.hosts['matrix.test']).toMatchObject({
      browserFallbacks: 1,
      browserFallbackSuccesses: 1
    })
    expect(snapshot.hosts['matrix.test'].lastNativeError).toContain('scope denied')
    expect(warnMock.mock.calls.some(([msg]) => String(msg).includes('endpoint=matrix'))).toBe(true)
    expect(warnMock.mock.calls.some(([msg]) => String(msg).includes('fallbacks=1'))).toBe(true)

    expect(classifyFetchEndpoint('https://matrix.test/_matrix/vendor/v1/friends')).toBe('vendor')
    expect(classifyFetchEndpoint('https://matrix.test/_matrix/client/v3/sync')).toBe('matrix')
    expect(classifyFetchEndpoint('https://api.example.com/translate')).toBe('other')
  })

  it('浏览器 fallback 失败后按 host 冷却 60s，冷却期内跳过且不重复告警', async () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal('window', { __TAURI_INTERNALS__: {} } as Window & { __TAURI_INTERNALS__: unknown })
      const browserFetch = vi.fn().mockRejectedValue(new Error('CORS blocked'))
      vi.stubGlobal('fetch', browserFetch)
      ;(nativeFetch as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('scope denied'))

      const runtimeFetch = getRuntimeAwareFetch()
      await expect(runtimeFetch('https://matrix.test/_matrix/client/v3/sync')).rejects.toThrow('CORS blocked')
      expect(browserFetch).toHaveBeenCalledTimes(1)

      let snapshot = getRuntimeFetchMetrics()
      expect(snapshot.totals).toMatchObject({
        browserFallbacks: 1,
        browserFallbackFailures: 1,
        browserFallbackSkipped: 0
      })
      expect(snapshot.hosts['matrix.test'].lastFallbackError).toContain('CORS blocked')

      // 冷却期内再次请求：浏览器 fallback 直接跳过，仍返回原生错误
      await expect(runtimeFetch('https://matrix.test/_matrix/client/v3/sync')).rejects.toThrow('scope denied')
      expect(browserFetch).toHaveBeenCalledTimes(1)
      expect(getRuntimeFetchMetrics().totals.browserFallbackSkipped).toBe(1)

      // 冷却结束后恢复尝试
      await vi.advanceTimersByTimeAsync(60_000)
      await expect(runtimeFetch('https://matrix.test/_matrix/client/v3/sync')).rejects.toThrow('CORS blocked')
      expect(browserFetch).toHaveBeenCalledTimes(2)
      snapshot = getRuntimeFetchMetrics()
      expect(snapshot.totals.browserFallbacks).toBe(2)
      expect(warnMock.mock.calls.filter(([msg]) => String(msg).includes('浏览器 fallback 失败')).length).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('观测错误摘要脱敏 access_token 且不包含请求 URL 查询串', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} } as Window & { __TAURI_INTERNALS__: unknown })
    const browserFetch = vi.fn().mockResolvedValue({ ok: true, status: 200 })
    vi.stubGlobal('fetch', browserFetch)
    ;(nativeFetch as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('scope denied for https://matrix.test/_matrix/client/v3/sync?access_token=SECRET')
    )

    const runtimeFetch = getRuntimeAwareFetch()
    await runtimeFetch('https://matrix.test/_matrix/client/v3/sync?access_token=SECRET')

    const lastError = getRuntimeFetchMetrics().hosts['matrix.test'].lastNativeError ?? ''
    expect(lastError).not.toContain('SECRET')
    expect(lastError).toContain('access_token=***')
  })
})

describe('runtimeFetch 告警噪音', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllGlobals()
    __resetRuntimeFetchWarningForTests()
  })

  it('vendor 能力探测的 400 不再记为 WARN', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} } as Window & { __TAURI_INTERNALS__: unknown })
    ;(nativeFetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      status: 400,
      headers: new Headers()
    })

    const runtimeFetch = getRuntimeAwareFetch()
    await runtimeFetch('https://matrix.test/_matrix/vendor/v1/friends?limit=0')

    expect(warnMock).not.toHaveBeenCalled()
  })
})
