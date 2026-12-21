import type { MatrixClient } from '@/services/matrix/sdk'

export interface MatrixTokenExchangeResult {
  user_id: string
  access_token: string
  device_id: string
  refresh_token?: string
}

/**
 * 通过 SDK `OidcManager.token` 将 OIDC access token 交换为 Matrix access token。
 *
 * SDK .10 的 `OidcManager.token` 已透传 `oidc_access_token` / `oidc_refresh_token`（R1），
 * 但通用 `OidcTokenResponse` 类型未声明 token-exchange 响应里的 `user_id` / `device_id`，需在边界校验。
 */
export async function exchangeOidcTokenForMatrixToken(
  client: MatrixClient,
  oidcAccessToken: string,
  oidcRefreshToken?: string
): Promise<MatrixTokenExchangeResult> {
  const tokenRequest: {
    grant_type: string
    oidc_access_token: string
    oidc_refresh_token?: string
  } = {
    grant_type: 'urn:matrix:oidc:grant-type:token-exchange',
    oidc_access_token: oidcAccessToken
  }
  if (oidcRefreshToken !== undefined) {
    tokenRequest.oidc_refresh_token = oidcRefreshToken
  }

  const tokenResponse = await client.getOidcManager().token(tokenRequest)
  const exchanged = tokenResponse as typeof tokenResponse & {
    user_id?: string
    device_id?: string
  }
  if (!exchanged.user_id || !exchanged.device_id) {
    throw new Error('OIDC token-exchange response missing user_id or device_id')
  }

  const result: MatrixTokenExchangeResult = {
    user_id: exchanged.user_id,
    access_token: exchanged.access_token,
    device_id: exchanged.device_id
  }
  if (exchanged.refresh_token !== undefined) {
    result.refresh_token = exchanged.refresh_token
  }
  return result
}
