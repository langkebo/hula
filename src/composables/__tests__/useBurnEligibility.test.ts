import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

const privacy = {
  loading: ref(false),
  peer: ref<string | null>('@peer:test'),
  memberCount: ref(2),
  isMutualFriend: ref(true),
  isPrivate: ref(true),
  needsUpgrade: ref(false),
  encrypted: ref(true),
  refresh: vi.fn()
}

vi.mock('@/composables/secretChat/useRoomPrivacy', () => ({
  useRoomPrivacy: () => privacy
}))

const { useBurnEligibility } = await import('../useBurnEligibility')

type PrivacyOverrides = {
  loading?: boolean
  peer?: string | null
  memberCount?: number
  isMutualFriend?: boolean
  isPrivate?: boolean
  needsUpgrade?: boolean
  encrypted?: boolean
}

function reset(overrides: PrivacyOverrides = {}) {
  privacy.loading.value = overrides.loading ?? false
  privacy.peer.value = overrides.peer === undefined ? '@peer:test' : overrides.peer
  privacy.memberCount.value = overrides.memberCount ?? 2
  privacy.isMutualFriend.value = overrides.isMutualFriend ?? true
  privacy.isPrivate.value = overrides.isPrivate ?? true
  privacy.needsUpgrade.value = overrides.needsUpgrade ?? false
  privacy.encrypted.value = overrides.encrypted ?? true
}

describe('useBurnEligibility', () => {
  beforeEach(() => reset())

  it('好友双人私密加密 1:1 房间可用', () => {
    const { eligible, reason } = useBurnEligibility(ref('!room:test'))
    expect(eligible.value).toBe(true)
    expect(reason.value).toBe('ok')
  })

  it('K-38：双人私密好友房不要求是好友记录的 dm_room_id', () => {
    // 服务端 方案 A 不要求 direct room；门禁只看是否互为好友
    const { eligible } = useBurnEligibility(ref('!private-not-dm-flag:test'))
    expect(eligible.value).toBe(true)
  })

  it('加载中不给出错误提示', () => {
    reset({ loading: true })
    const { eligible, reason, hintKey } = useBurnEligibility('!room:test')
    expect(eligible.value).toBe(false)
    expect(reason.value).toBe('checking')
    expect(hintKey.value).toBe('chat.burn.eligibility.checking')
  })

  it('非 1:1 房间不可用', () => {
    reset({ peer: null })
    const { reason } = useBurnEligibility('!room:test')
    expect(reason.value).toBe('not-1v1')
  })

  it('成员数不为 2 时不可用', () => {
    reset({ memberCount: 3 })
    const { reason } = useBurnEligibility('!room:test')
    expect(reason.value).toBe('member-count')
  })

  it('非互为好友时不可用（单向好友关系不放行）', () => {
    reset({ isMutualFriend: false })
    const { reason } = useBurnEligibility('!room:test')
    expect(reason.value).toBe('not-friend')
  })

  it('未开启私密会话时不可用', () => {
    reset({ isPrivate: false })
    const { reason } = useBurnEligibility('!room:test')
    expect(reason.value).toBe('not-private')
  })

  it('历史房间待升级时不可用', () => {
    reset({ needsUpgrade: true })
    const { reason } = useBurnEligibility('!room:test')
    expect(reason.value).toBe('needs-upgrade')
  })

  it('未端到端加密时不可用', () => {
    reset({ encrypted: false })
    const { reason, hintKey } = useBurnEligibility('!room:test')
    expect(reason.value).toBe('not-encrypted')
    expect(hintKey.value).toBe('chat.burn.eligibility.not_encrypted')
  })
})
