/**
 * 交叉签名健康状态分类（O-6）。
 *
 * `getCrossSigningStatus()` 只有三个布尔位，单独看 `publicKeysOnDevice` 会把
 * 「服务端还留着旧公钥、但本机和 4S 都没有私钥」误判为「交叉签名已建立」。
 * 这里把三个位收敛成互斥状态，供 Banner、设备管理与加密设置统一展示与引导：
 *
 * - `ready`：私钥本地可用且已存入 4S（可恢复、可验证设备）。
 * - `ready-local-only`：私钥本地可用但未入 4S（换设备/清缓存后不可恢复）。
 * - `restore-available`：本机无私钥但 4S 有私钥（可从安全密钥恢复，不能重置）。
 * - `keys-lost`：服务端有公钥，但本机与 4S 都没有私钥（需输入账号密码重置交叉签名）。
 * - `not-setup`：既无公钥也无私钥（从未建立过交叉签名）。
 * - `unknown`：尚无查询结果或查询失败。
 */
export type CrossSigningState =
  | 'ready'
  | 'ready-local-only'
  | 'restore-available'
  | 'keys-lost'
  | 'not-setup'
  | 'unknown'

export interface CrossSigningStatusLike {
  publicKeysOnDevice?: boolean
  privateKeysInSecretStorage?: boolean
  privateKeysCachedLocally?: boolean
}

/**
 * 把 SDK 的三个交叉签名布尔位收敛为单一互斥状态。
 * @param status `getCrossSigningStatus()` 的返回；`null`/`undefined` 表示尚未查到
 */
export function classifyCrossSigningState(status: CrossSigningStatusLike | null | undefined): CrossSigningState {
  if (!status) return 'unknown'

  const publicKeysOnDevice = status.publicKeysOnDevice === true
  const privateKeysInSecretStorage = status.privateKeysInSecretStorage === true
  const privateKeysCachedLocally = status.privateKeysCachedLocally === true

  if (privateKeysCachedLocally) {
    return privateKeysInSecretStorage ? 'ready' : 'ready-local-only'
  }
  if (privateKeysInSecretStorage) return 'restore-available'
  return publicKeysOnDevice ? 'keys-lost' : 'not-setup'
}

/**
 * 是否存在可用的交叉签名身份（私钥本地可用或可从 4S 恢复）。
 * @param state {@link classifyCrossSigningState} 的返回值
 */
export function isCrossSigningEstablished(state: CrossSigningState): boolean {
  return state === 'ready' || state === 'ready-local-only' || state === 'restore-available'
}

/**
 * 服务端有公钥但私钥已丢失：不能按「已建立」处理，也不能按「首次设置」处理。
 * @param state {@link classifyCrossSigningState} 的返回值
 */
export function isCrossSigningKeysLost(state: CrossSigningState): boolean {
  return state === 'keys-lost'
}
