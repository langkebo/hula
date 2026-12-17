import { describe, expect, it } from 'vitest'
import { getErrorAction, isRecoverableError, translateMatrixError } from '../matrixErrorTranslator'

describe('matrixErrorTranslator', () => {
  it('translates M_FORBIDDEN', () => {
    const result = translateMatrixError({ errcode: 'M_FORBIDDEN' })
    expect(result.userMessage).toBe('error.matrix.forbidden')
    expect(result.recoverable).toBe(false)
  })

  it('translates login M_FORBIDDEN as invalid credentials', () => {
    const result = translateMatrixError({ errcode: 'M_FORBIDDEN' }, { context: 'login' })
    expect(result.userMessage).toBe('error.matrix.invalid_credentials')
    expect(result.recoverable).toBe(false)
  })

  it('translates M_UNKNOWN_TOKEN with relogin action', () => {
    const result = translateMatrixError({ errcode: 'M_UNKNOWN_TOKEN' })
    expect(result.action).toBe('relogin')
    expect(result.level).toBe('dialog')
  })

  it('translates M_LIMIT_EXCEEDED with retry_after_ms', () => {
    const result = translateMatrixError({ errcode: 'M_LIMIT_EXCEEDED', retry_after_ms: 3000 })
    expect(result.retryAfterMs).toBe(3000)
    expect(result.action).toBe('retry')
  })

  it('translates network errors', () => {
    const result = translateMatrixError(new TypeError('Failed to fetch'))
    expect(result.action).toBe('check_network')
    expect(result.recoverable).toBe(true)
  })

  it('translates HTTP 429 status', () => {
    const result = translateMatrixError({ httpStatus: 429 })
    expect(result.action).toBe('retry')
  })

  it('translates HTTP 503 as server unavailable', () => {
    const result = translateMatrixError({ httpStatus: 503 })
    expect(result.userMessage).toBe('error.matrix.server_unavailable')
  })

  it('returns unknown for unrecognized errors', () => {
    const result = translateMatrixError({ some: 'random error' })
    expect(result.userMessage).toBe('error.matrix.unknown')
  })

  it('returns unknown for null/undefined', () => {
    expect(translateMatrixError(null).userMessage).toBe('error.matrix.unknown')
    expect(translateMatrixError(undefined).userMessage).toBe('error.matrix.unknown')
  })

  it('isRecoverableError works correctly', () => {
    expect(isRecoverableError({ errcode: 'M_LIMIT_EXCEEDED' })).toBe(true)
    expect(isRecoverableError({ errcode: 'M_FORBIDDEN' })).toBe(false)
  })

  it('getErrorAction works correctly', () => {
    expect(getErrorAction({ errcode: 'M_UNKNOWN_TOKEN' })).toBe('relogin')
    expect(getErrorAction({ errcode: 'M_NOT_FOUND' })).toBe('none')
  })

  it('translates friend-specific errors', () => {
    expect(translateMatrixError({ errcode: 'FRIEND_ALREADY_EXISTS' }).userMessage).toBe('error.matrix.friend_exists')
    expect(translateMatrixError({ errcode: 'FRIEND_REQUEST_PENDING' }).userMessage).toBe('error.matrix.friend_pending')
  })

  it('translates burn after read direct-room restriction (K-38 legacy)', () => {
    const result = translateMatrixError({
      errcode: 'M_FORBIDDEN',
      error: 'burn_after_read_requires_direct_room'
    })
    expect(result.userMessage).toBe('error.matrix.burn_requires_direct_room')
    expect(result.level).toBe('toast')
    expect(result.recoverable).toBe(false)
    expect(result.action).toBe('none')
  })

  it.each([
    ['burn_after_read_requires_two_members', 'error.matrix.burn_requires_two_members'],
    ['burn_after_read_requires_unique_peer', 'error.matrix.burn_requires_unique_peer'],
    ['burn_after_read_requires_private_room', 'error.matrix.burn_requires_private_room'],
    ['burn_after_read_requires_mutual_friend', 'error.matrix.burn_requires_mutual_friend'],
    ['burn_after_read_requires_encryption', 'error.matrix.burn_requires_encryption']
  ])('translates burn after read reason %s (K-38)', (serverCode, i18nKey) => {
    const result = translateMatrixError({ errcode: 'M_FORBIDDEN', error: serverCode })
    expect(result.userMessage).toBe(i18nKey)
    expect(result.recoverable).toBe(false)
    expect(result.action).toBe('none')
  })

  it('detects burn after read reason from SDK data.error / JSON message (K-38)', () => {
    const fromData = translateMatrixError({
      errcode: 'M_FORBIDDEN',
      message: '[403] Forbidden',
      data: { errcode: 'M_FORBIDDEN', error: 'burn_after_read_requires_mutual_friend' }
    })
    expect(fromData.userMessage).toBe('error.matrix.burn_requires_mutual_friend')

    const fromMessage = new Error(
      'MatrixError: [403] {"errcode":"M_FORBIDDEN","error":"burn_after_read_requires_encryption"}'
    )
    expect(translateMatrixError(fromMessage).userMessage).toBe('error.matrix.burn_requires_encryption')
  })
})
