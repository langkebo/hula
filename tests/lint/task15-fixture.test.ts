import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createFixtureState,
  DEFAULT_TEMP_USER_PATTERN,
  findInvalidEvidenceStatuses,
  findSensitiveLeaks,
  hasFixtureState,
  isFixtureStateEmpty,
  isTempUserId,
  loadFixtureState,
  normalizeEvidenceFields,
  normalizeFixtureState,
  parseCliArgs,
  pruneStateAfterCleanup,
  redactString,
  redactValue,
  removeFixtureState,
  renderEvidenceRecord,
  renderEvidenceReport,
  renderEvidenceTemplate,
  resolveStatePath,
  saveFixtureState,
  selectCleanupRooms,
  selectCleanupUsers
} from '../../scripts/lib/task15-fixture.mjs'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 't15-fixture-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('task15-fixture: 脱敏', () => {
  it('redactString 屏蔽 Bearer、syt_、JWT 与键值密钥', () => {
    expect(redactString('Authorization: Bearer abcdefghijklmnop')).toBe('Authorization: Bearer [REDACTED]')
    expect(redactString('token=syt_abcdefghijk')).toBe('token=syt_[REDACTED]')
    expect(redactString('access_token=AAAABBBBCCCC')).toBe('access_token=[REDACTED]')
    expect(redactString('jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJl')).toBe('jwt [REDACTED_JWT]')
  })

  it('redactString 不误伤普通文本', () => {
    const text = '状态：observed；已输入恢复密钥并在设置页确认，密码输入错误提示正常。'
    expect(redactString(text)).toBe(text)
  })

  it('redactValue 递归脱敏敏感字段且不修改原对象', () => {
    const input = {
      userId: '@t15s0peer:matrix.test',
      access_token: 'secret-token-value',
      nested: { password: 'p@ssw0rd', recoveryKey: 'ABCD-EFGH-IJKL', note: 'Bearer abcdefghijk' }
    }
    const result = redactValue(input)
    expect(result).toEqual({
      userId: '@t15s0peer:matrix.test',
      access_token: '[REDACTED]',
      nested: { password: '[REDACTED]', recoveryKey: '[REDACTED]', note: 'Bearer [REDACTED]' }
    })
    expect(input.access_token).toBe('secret-token-value')
  })

  it('findSensitiveLeaks 识别常见密钥形态且不回显密文', () => {
    const leaks = findSensitiveLeaks(
      ['Bearer abcdefghijklmnop', 'syt_abcdefghijk', 'password: hunter2', 'ABCD-EFGH-IJKL-MNOP-QRST-UVWX'].join('\n')
    )
    expect(leaks.map((item: { kind: string }) => item.kind)).toEqual([
      'bearer-token',
      'matrix-access-token',
      'key-value-secret',
      'recovery-key'
    ])
    expect(JSON.stringify(leaks)).not.toContain('hunter2')
  })

  it('findSensitiveLeaks 放行已脱敏与普通说明文本', () => {
    const text = ['Bearer [REDACTED]', 'access_token=[REDACTED]', '状态：blocked；密码框提示正常，口令不落盘'].join(
      '\n'
    )
    expect(findSensitiveLeaks(text)).toEqual([])
  })
})

describe('task15-fixture: 状态文件', () => {
  it('resolveStatePath 默认 /tmp，拒绝仓库内路径', () => {
    expect(resolveStatePath({})).toBe('/tmp/task15-fixture-state.json')
    expect(resolveStatePath({ T15_STATE_FILE: '/tmp/custom-state.json' })).toBe('/tmp/custom-state.json')
    expect(() => resolveStatePath({ T15_STATE_FILE: path.join(process.cwd(), 'state.json') })).toThrow('不得放在仓库内')
  })

  it('状态文件保存/读取往返一致且权限为 0600', () => {
    const file = path.join(makeTempDir(), 'state.json')
    expect(hasFixtureState(file)).toBe(false)
    const state = createFixtureState({ prefix: 'T15-S0', userA: '@a:matrix.test', userB: '@b:matrix.test' })
    state.tempUsers.push({ userId: '@t15s0peer123:matrix.test', role: 'peer' })
    state.rooms.adminRoom = { roomId: '!room1:matrix.test', name: 'T15-S0-群管理员房', kind: 'admin' }
    saveFixtureState(file, state)
    expect(hasFixtureState(file)).toBe(true)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    const loaded = loadFixtureState(file)
    expect(loaded?.tempUsers).toEqual([{ userId: '@t15s0peer123:matrix.test', role: 'peer' }])
    expect(loaded?.rooms.adminRoom.roomId).toBe('!room1:matrix.test')
    expect(loaded?.accounts).toEqual({ A: '@a:matrix.test', B: '@b:matrix.test' })
    removeFixtureState(file)
    expect(hasFixtureState(file)).toBe(false)
    expect(loadFixtureState(file)).toBeNull()
  })

  it('saveFixtureState 拒绝包含疑似密钥的状态内容', () => {
    const file = path.join(makeTempDir(), 'state.json')
    const state = createFixtureState({ userA: '@a:matrix.test', userB: '@b:matrix.test' })
    state.rooms.bad = { roomId: '!bad:matrix.test', name: 'password: hunter2secret', kind: 'room' }
    expect(() => saveFixtureState(file, state)).toThrow('疑似密钥')
  })

  it('normalizeFixtureState 校验版本与必需字段', () => {
    const valid = createFixtureState({ userA: '@a:matrix.test', userB: '@b:matrix.test' })
    expect(normalizeFixtureState(valid).version).toBe(1)
    expect(() => normalizeFixtureState({ ...valid, version: 2 })).toThrow('版本不支持')
    expect(() => normalizeFixtureState({ ...valid, accounts: { A: '@a:matrix.test' } })).toThrow('账号字段非法')
    expect(() => normalizeFixtureState({ ...valid, rooms: { bad: { roomId: 'not-room' } } })).toThrow('房间条目非法')
  })
})

describe('task15-fixture: 清理目标筛选', () => {
  it('默认临时账号规则匹配 t15s0/t15p0x/t15oN，不匹配历史未知账号', () => {
    expect(isTempUserId('@t15s0peermy1hy8zf9773:matrix.test')).toBe(true)
    expect(isTempUserId('@t15p01adminmy1iuxhb:matrix.test')).toBe(true)
    expect(isTempUserId('@t15o2adminabc:matrix.test')).toBe(true)
    expect(isTempUserId('@t15peer:matrix.test')).toBe(false)
    expect(isTempUserId('@t15peer2:matrix.test')).toBe(false)
    expect(isTempUserId('@s04dmain4e77ec:matrix.test')).toBe(false)
    expect(isTempUserId('@t15s0peer:matrix.test', '^@fix')).toBe(false)
    expect(DEFAULT_TEMP_USER_PATTERN).toBe('^@t15(?:s\\d|p\\d|o\\d)')
  })

  it('selectCleanupUsers 保护主账号、跳过非临时账号、去重并保留来源', () => {
    const result = selectCleanupUsers({
      candidates: [
        { userId: '@s04dmain4e77ec:matrix.test', source: 'explicit' },
        { userId: '@t15s0peerabc:matrix.test', source: 'state' },
        { userId: '@t15s0peerabc:matrix.test', source: 'pattern' },
        { userId: '@t15p02peerxyz:matrix.test', source: 'pattern' },
        { userId: '@testuser2:matrix.test', source: 'explicit' },
        { userId: 'bad-id', source: 'explicit' }
      ],
      protectedUsers: ['@r28v06791ym:matrix.test', '@s04dmain4e77ec:matrix.test']
    })
    expect(result.users).toEqual([
      { userId: '@t15s0peerabc:matrix.test', source: 'state' },
      { userId: '@t15p02peerxyz:matrix.test', source: 'pattern' }
    ])
    expect(result.skipped).toEqual([
      { kind: 'user', id: '@s04dmain4e77ec:matrix.test', reason: 'protected', source: 'explicit' },
      { kind: 'user', id: '@testuser2:matrix.test', reason: 'not-temp-user', source: 'explicit' },
      { kind: 'user', id: 'bad-id', reason: 'invalid-user-id', source: 'explicit' }
    ])
  })

  it('selectCleanupRooms 校验房间 ID、去重并跳过受保护房间', () => {
    const result = selectCleanupRooms({
      candidates: [
        { roomId: '!room1:matrix.test', name: 'T15-S0-加密房', source: 'state' },
        { roomId: '!room1:matrix.test', name: 'dup', source: 'prefix:T15-S0-' },
        { roomId: '!keep:matrix.test', name: 'keep', source: 'explicit' },
        { roomId: 'T15-S0-name', name: '', source: 'prefix:T15-S0-' }
      ],
      protectedRooms: ['!keep:matrix.test']
    })
    expect(result.rooms).toEqual([{ roomId: '!room1:matrix.test', name: 'T15-S0-加密房', source: 'state' }])
    expect(result.skipped).toEqual([
      { kind: 'room', id: '!keep:matrix.test', reason: 'protected', source: 'explicit' },
      { kind: 'room', id: 'T15-S0-name', reason: 'invalid-room-id', source: 'prefix:T15-S0-' }
    ])
  })

  it('pruneStateAfterCleanup 移除已清理条目并在清空时标记为空状态', () => {
    const state = createFixtureState({ userA: '@a:matrix.test', userB: '@b:matrix.test' })
    state.tempUsers.push({ userId: '@t15s0peer1:matrix.test', role: 'peer' })
    state.tempUsers.push({ userId: '@t15s0peer2:matrix.test', role: 'peer' })
    state.rooms.r1 = { roomId: '!r1:matrix.test', name: 'r1', kind: 'plain' }
    state.rooms.r2 = { roomId: '!r2:matrix.test', name: 'r2', kind: 'plain' }
    const next = pruneStateAfterCleanup(state, {
      deletedRooms: ['!r1:matrix.test'],
      alreadyGoneRooms: [],
      deletedUsers: [],
      alreadyGoneUsers: ['@t15s0peer1:matrix.test']
    })
    expect(Object.keys(next.rooms)).toEqual(['r2'])
    expect(next.tempUsers).toEqual([{ userId: '@t15s0peer2:matrix.test', role: 'peer' }])
    expect(isFixtureStateEmpty(next)).toBe(false)
    const empty = pruneStateAfterCleanup(next, {
      deletedRooms: ['!r2:matrix.test'],
      alreadyGoneRooms: [],
      deletedUsers: ['@t15s0peer2:matrix.test'],
      alreadyGoneUsers: []
    })
    expect(isFixtureStateEmpty(empty)).toBe(true)
  })
})

describe('task15-fixture: 参数解析与证据模板', () => {
  it('parseCliArgs 支持布尔、键值、等号与可重复参数', () => {
    const parsed = parseCliArgs(
      [
        '--apply',
        '--room',
        '!a:matrix.test',
        '--room=!b:matrix.test',
        '--no-discover-users',
        'check',
        '--state',
        '/tmp/s.json'
      ],
      { repeatable: ['room'], booleans: ['apply', 'no-discover-users'] }
    )
    expect(parsed.flags).toEqual({ apply: true, 'no-discover-users': true, state: '/tmp/s.json' })
    expect(parsed.lists.room).toEqual(['!a:matrix.test', '!b:matrix.test'])
    expect(parsed.positionals).toEqual(['check'])
  })

  it('normalizeEvidenceFields 校验状态与必填字段', () => {
    const base = {
      id: 'T15-O5-1',
      precondition: '本地 homeserver 可用',
      steps: ['步骤一', '步骤二'],
      actual: '观察到预期结果',
      evidence: '/tmp/脱敏摘要.json',
      status: 'observed'
    }
    expect(normalizeEvidenceFields(base).steps).toEqual(['步骤一', '步骤二'])
    expect(() => normalizeEvidenceFields({ ...base, status: 'pass' })).toThrow('证据状态非法')
    expect(() => normalizeEvidenceFields({ ...base, steps: [] })).toThrow('缺少操作步骤')
    expect(() => normalizeEvidenceFields({ ...base, evidence: '' })).toThrow('缺少证据位置')
  })

  it('renderEvidenceRecord 自动脱敏并对 blocked 输出解阻条件', () => {
    const markdown = renderEvidenceRecord({
      id: 'T15-O5-2',
      precondition: '设备已登录',
      steps: '打开设置页\n点击验证',
      actual: 'token=syt_abcdefghijk 被自动脱敏',
      evidence: 'logs/redacted.txt',
      status: 'blocked',
      unblock: '等待设备恢复登录态'
    })
    expect(markdown).toContain('### T15-O5-2')
    expect(markdown).toContain('1. 打开设置页')
    expect(markdown).toContain('- 状态：blocked')
    expect(markdown).toContain('- 解阻条件：等待设备恢复登录态')
    expect(markdown).not.toContain('syt_abcdefghijk')
    expect(markdown).toContain('token=syt_[REDACTED]')
  })

  it('renderEvidenceReport 生成统一报告并拒绝含残余密钥的记录', () => {
    const markdown = renderEvidenceReport({
      title: 'T15 测试报告',
      date: '2026-12-25',
      records: [
        {
          id: 'CASE-1',
          precondition: '本地服务可用',
          steps: ['执行清理脚本'],
          actual: '剩余 0',
          evidence: 'cleanup 输出摘要',
          status: 'observed'
        }
      ]
    })
    expect(markdown).toContain('# T15 测试报告')
    expect(markdown).toContain('> 日期：2026-12-25')
    expect(markdown).toContain('- 状态：observed')
    expect(findSensitiveLeaks(markdown)).toEqual([])
    expect(() => renderEvidenceReport({ title: '空报告', records: [] })).toThrow('至少需要一条')
    expect(() =>
      renderEvidenceReport({
        title: '泄漏报告',
        records: [
          {
            id: 'CASE-2',
            precondition: '前置',
            steps: ['步骤'],
            actual: '实际',
            evidence: '证据',
            status: 'observed',
            notes: 'ABCD-EFGH-IJKL-MNOP-QRST-UVWX'
          }
        ]
      })
    ).toThrow('疑似密钥')
  })

  it('renderEvidenceTemplate 与状态值校验保持一致', () => {
    const template = renderEvidenceTemplate()
    expect(template).toContain('- 状态：observed | blocked | not-run')
    expect(findInvalidEvidenceStatuses(template)).toEqual([])
    expect(findInvalidEvidenceStatuses('- 状态：observed\n- 状态：pass\n- 状态：blocked')).toEqual([
      { line: 2, value: 'pass' }
    ])
  })
})
