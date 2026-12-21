/**
 * resetEncryption live 用例夹具（Node 侧服务端取证 + 浏览器侧 SDK 操作）。
 *
 * 仅用于 e2e 验证 `resetEncryption` 重置后的服务端状态与恢复登录/解密链路，
 * 不进入生产代码；生产侧仍必须走 SDK / 服务层入口。
 */
import type { Page } from '@playwright/test'

const CLIENT_MODULE_PATH = '/src/services/matrix/MatrixClientService.ts'
const ENCRYPTION_COMPOSABLE_PATH = '/src/composables/encryption/useEncryption.ts'

const readFailure = async (response: Response): Promise<string> => {
  const text = await response.text().catch(() => '')
  return `HTTP ${response.status}${text ? `: ${text}` : ''}`
}

interface MatrixRequestOptions {
  method?: string
  accessToken?: string
  body?: string
}

/** 发一个服务端请求；404 时返回 `{ status: 404, data: null }` 便于断言「资源不存在」。 */
const matrixRequest = async <T>(
  homeserverUrl: string,
  path: string,
  options: MatrixRequestOptions = {}
): Promise<{ status: number; data: T | null }> => {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (options.accessToken) {
    headers.authorization = `Bearer ${options.accessToken}`
  }
  const response = await fetch(`${homeserverUrl}${path}`, {
    method: options.method ?? 'GET',
    headers,
    ...(options.body === undefined ? {} : { body: options.body })
  })
  if (response.status === 404) {
    return { status: 404, data: null }
  }
  if (!response.ok) {
    throw new Error(`Matrix 请求失败 ${path}: ${await readFailure(response)}`)
  }
  return { status: response.status, data: (await response.json()) as T }
}

export interface LiveCrossSigningPublicKeys {
  masterKey: string
  selfSigningKey: string
  userSigningKey: string
}

const pickFirstKey = (entry?: { keys?: Record<string, string> }): string => Object.values(entry?.keys ?? {})[0] ?? ''

/** 读取账号级交叉签名公钥（`POST /keys/query`），返回三把公钥字符串用于比对是否更换。 */
export const readLiveCrossSigningPublicKeys = async (
  homeserverUrl: string,
  accessToken: string,
  userId: string
): Promise<LiveCrossSigningPublicKeys> => {
  const { data } = await matrixRequest<{
    master_keys?: Record<string, { keys?: Record<string, string> }>
    self_signing_keys?: Record<string, { keys?: Record<string, string> }>
    user_signing_keys?: Record<string, { keys?: Record<string, string> }>
  }>(homeserverUrl, '/_matrix/client/v3/keys/query', {
    method: 'POST',
    accessToken,
    body: JSON.stringify({ device_keys: { [userId]: [] } })
  })
  return {
    masterKey: pickFirstKey(data?.master_keys?.[userId]),
    selfSigningKey: pickFirstKey(data?.self_signing_keys?.[userId]),
    userSigningKey: pickFirstKey(data?.user_signing_keys?.[userId])
  }
}

export interface LiveKeyBackupVersion {
  version: string
  algorithm?: string
  count?: number
  etag?: string
}

/** 读取当前密钥备份版本；无备份（404）返回 `null`。 */
export const readLiveKeyBackupVersion = async (
  homeserverUrl: string,
  accessToken: string
): Promise<LiveKeyBackupVersion | null> => {
  const { data } = await matrixRequest<Partial<LiveKeyBackupVersion>>(
    homeserverUrl,
    '/_matrix/client/v3/room_keys/version',
    { accessToken }
  )
  if (!data?.version) {
    return null
  }
  return {
    version: data.version,
    ...(data.algorithm === undefined ? {} : { algorithm: data.algorithm }),
    ...(data.count === undefined ? {} : { count: data.count }),
    ...(data.etag === undefined ? {} : { etag: data.etag })
  }
}

/** 指定密钥备份版本是否仍存在于服务端。 */
export const readLiveKeyBackupVersionExists = async (
  homeserverUrl: string,
  accessToken: string,
  version: string
): Promise<boolean> => {
  const { status } = await matrixRequest<unknown>(
    homeserverUrl,
    `/_matrix/client/v3/room_keys/version/${encodeURIComponent(version)}`,
    { accessToken }
  )
  return status !== 404
}

/** 读取用户 account_data 内容；不存在（404）返回 `null`。 */
export const readLiveAccountDataContent = async (
  homeserverUrl: string,
  accessToken: string,
  userId: string,
  type: string
): Promise<Record<string, unknown> | null> =>
  (
    await matrixRequest<Record<string, unknown>>(
      homeserverUrl,
      `/_matrix/client/v3/user/${encodeURIComponent(userId)}/account_data/${encodeURIComponent(type)}`,
      { accessToken }
    )
  ).data

/** 通过应用 SDK 创建加密房间（`initial_state` 写入 `m.room.encryption`），返回 roomId。 */
export const createEncryptedRoomViaClient = (page: Page, name: string): Promise<string> =>
  page.evaluate(
    async ({ clientPath, roomName }) => {
      const { matrixClientService } = (await import(/* @vite-ignore */ clientPath)) as {
        matrixClientService: {
          getClient: () => {
            createRoom: (options: Record<string, unknown>) => Promise<{ room_id?: string }>
            getRoom: (roomId: string) => {
              hasEncryptionStateEvent?: () => boolean
              isEncrypted?: () => boolean
            } | null
          } | null
        }
      }
      const client = matrixClientService.getClient()
      if (!client) throw new Error('客户端不可用')

      const res = await client.createRoom({
        name: roomName,
        preset: 'private_chat',
        visibility: 'private',
        initial_state: [
          {
            type: 'm.room.encryption',
            state_key: '',
            content: { algorithm: 'm.megolm.v1.aes-sha2' }
          }
        ]
      })
      const roomId = res?.room_id ?? ''
      if (!roomId) throw new Error('创建加密房间未返回 room_id')

      const deadline = Date.now() + 60_000
      while (Date.now() < deadline) {
        const room = client.getRoom(roomId)
        if (room?.hasEncryptionStateEvent?.() || room?.isEncrypted?.()) {
          return roomId
        }
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
      throw new Error('60s 内房间未进入加密状态')
    },
    { clientPath: CLIENT_MODULE_PATH, roomName: name }
  )

/** 客户端当前是否已同步到该房间。 */
export const clientHasRoom = (page: Page, roomId: string): Promise<boolean> =>
  page.evaluate(
    async ({ clientPath, targetRoomId }) => {
      const { matrixClientService } = (await import(/* @vite-ignore */ clientPath)) as {
        matrixClientService: {
          getClient: () => { getRoom: (roomId: string) => unknown } | null
        }
      }
      return Boolean(matrixClientService.getClient()?.getRoom(targetRoomId))
    },
    { clientPath: CLIENT_MODULE_PATH, targetRoomId: roomId }
  )

/**
 * 重新登录后同步与 E2EE 初始化均为异步：仅确认房间存在不足以加密发送，
 * 还需等待 `client.getCrypto()` 就绪且房间加密状态已知（否则 SDK 抛
 * 「This room is configured to use encryption, but your client does not support encryption」）。
 */
export const clientEncryptionReady = (page: Page, roomId: string): Promise<boolean> =>
  page.evaluate(
    async ({ clientPath, targetRoomId }) => {
      const { matrixClientService } = (await import(/* @vite-ignore */ clientPath)) as {
        matrixClientService: {
          getClient: () => {
            getCrypto: () => unknown
            getRoom: (roomId: string) => { hasEncryptionStateEvent?: () => boolean; isEncrypted?: () => boolean } | null
          } | null
        }
      }
      const client = matrixClientService.getClient()
      if (!client?.getCrypto?.()) return false
      const room = client.getRoom(targetRoomId)
      return Boolean(room && (room.hasEncryptionStateEvent?.() || room.isEncrypted?.()))
    },
    { clientPath: CLIENT_MODULE_PATH, targetRoomId: roomId }
  )

export interface EncryptedMessageHandle {
  eventId: string
  sessionId: string
}

/**
 * 发送一条加密消息并返回其 `eventId` 与 Megolm `session_id`。
 *
 * 只有发送方自己能在本地 timeline 上立刻读到 `wireContent.session_id`，
 * 后续用 `eventId` 精确定位事件读取 SDK 解密状态（同一 Megolm 会话可发多条消息，
 * 不能仅靠 session_id 定位到具体某条消息）。
 */
export const sendEncryptedMessage = (page: Page, roomId: string, marker: string): Promise<EncryptedMessageHandle> =>
  page.evaluate(
    async ({ clientPath, targetRoomId, text }: { clientPath: string; targetRoomId: string; text: string }) => {
      const { matrixClientService } = (await import(/* @vite-ignore */ clientPath)) as {
        matrixClientService: {
          getClient: () => {
            sendEvent: (
              roomId: string,
              eventType: string,
              content: Record<string, unknown>
            ) => Promise<{ event_id?: string }>
            getRoom: (roomId: string) => {
              getLiveTimeline?: () => {
                getEvents?: () => Array<{
                  getId?: () => string
                  getWireContent?: () => { session_id?: string }
                }>
              }
            } | null
          } | null
        }
      }
      const client = matrixClientService.getClient()
      if (!client) throw new Error('客户端不可用')

      const res = await client.sendEvent(targetRoomId, 'm.room.message', { msgtype: 'm.text', body: text })
      const eventId = res?.event_id ?? ''
      if (!eventId) throw new Error('发送未返回 event_id')

      const deadline = Date.now() + 30_000
      while (Date.now() < deadline) {
        const events = client.getRoom(targetRoomId)?.getLiveTimeline?.().getEvents?.() ?? []
        const event = events.find((ev) => ev.getId?.() === eventId)
        const sessionId = event?.getWireContent?.().session_id
        if (sessionId) return { eventId, sessionId }
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
      throw new Error('30s 内未能从本地 timeline 读到该消息的 session_id')
    },
    { clientPath: CLIENT_MODULE_PATH, targetRoomId: roomId, text: marker }
  )

export interface EventDecryptionState {
  found: boolean
  sessionId: string
  decryptionFailure: boolean | null
  body: string
  senderKey: string
}

/** 读取指定事件在本地 timeline 上的解密状态（判据取自 SDK，不取 DOM 文案）。 */
export const readEventDecryptionState = (page: Page, roomId: string, eventId: string): Promise<EventDecryptionState> =>
  page.evaluate(
    async ({
      clientPath,
      targetRoomId,
      targetEventId
    }: {
      clientPath: string
      targetRoomId: string
      targetEventId: string
    }) => {
      const { matrixClientService } = (await import(/* @vite-ignore */ clientPath)) as {
        matrixClientService: {
          getClient: () => {
            getRoom: (roomId: string) => {
              getLiveTimeline?: () => {
                getEvents?: () => Array<{
                  getId?: () => string
                  getWireContent?: () => { session_id?: string; sender_key?: string }
                  isDecryptionFailure?: () => boolean
                  getContent?: () => { body?: string }
                }>
              }
            } | null
          } | null
        }
      }
      const events = matrixClientService.getClient()?.getRoom(targetRoomId)?.getLiveTimeline?.().getEvents?.() ?? []
      const event = events.find((ev) => ev.getId?.() === targetEventId)
      if (!event) {
        return { found: false, sessionId: '', decryptionFailure: null, body: '', senderKey: '' }
      }
      return {
        found: true,
        sessionId: event.getWireContent?.().session_id ?? '',
        decryptionFailure: typeof event.isDecryptionFailure === 'function' ? event.isDecryptionFailure() : null,
        body: event.getContent?.().body ?? '',
        senderKey: event.getWireContent?.().sender_key ?? ''
      }
    },
    { clientPath: CLIENT_MODULE_PATH, targetRoomId: roomId, targetEventId: eventId }
  )

/** 走应用真实入口 `useEncryption().resetCrossSigning({ password })`，内部即 `resetEncryption`。 */
export const resetEncryptionViaApp = async (page: Page, password: string): Promise<void> => {
  await page.evaluate(
    async ({ modulePath, targetPassword }: { modulePath: string; targetPassword: string }) => {
      const { useEncryption } = (await import(/* @vite-ignore */ modulePath)) as {
        useEncryption: () => {
          resetCrossSigning: (authParams?: { password?: string }) => Promise<void>
        }
      }
      try {
        await useEncryption().resetCrossSigning({ password: targetPassword })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        throw new Error(`resetCrossSigning 失败: ${message}`)
      }
    },
    { modulePath: ENCRYPTION_COMPOSABLE_PATH, targetPassword: password }
  )
}
