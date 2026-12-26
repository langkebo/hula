#!/usr/bin/env node
/**
 * Task15 测试夹具清理（仅本地测试环境使用，默认 dry-run）。
 *
 * 清理范围：
 * - 状态文件（默认 `/tmp/task15-fixture-state.json`）中记录的临时账号与房间；
 * - 按默认临时前缀规则（`^@t15(?:s\d|p\d|o\d)`）从本地 DB 发现的临时账号（可用 `--no-discover-users` 关闭）；
 * - 上述临时账号创建的房间；
 * - 显式 `--user` / `--room` / `--room-prefix` 指定的目标。
 *
 * 安全约束：
 * - 主测试账号 A/B 与 `T15_PROTECT_USERS` 永不进入清理列表；非临时前缀账号仅记录为 skipped；
 * - 默认不执行任何写操作，需 `--apply`；对已删除目标幂等（404 视为已清理）；
 * - 输出仅含账号/房间 ID、计数与错误摘要，不含 token、口令、恢复密钥。
 *
 * 运行：node scripts/task15-cleanup.mjs [--apply] [--room <id>]... [--room-prefix <prefix>]...
 *        [--user <id>]... [--user-pattern <regex>] [--no-discover-users] [--state <path>] [--help]
 */
import {
  applyCleanupPlan,
  countExistingRooms,
  countExistingUsers,
  createFixtureContext,
  discoverRoomsByCreatorsFromDb,
  discoverRoomsByPrefixFromDb,
  discoverTempUsersFromDb,
  hasFixtureState,
  isFixtureStateEmpty,
  loadFixtureState,
  parseCliArgs,
  pruneStateAfterCleanup,
  redactValue,
  removeFixtureState,
  resolveStatePath,
  saveFixtureState,
  selectCleanupRooms,
  selectCleanupUsers,
  DEFAULT_TEMP_USER_PATTERN
} from './lib/task15-fixture.mjs'

const USAGE = `用法: node scripts/task15-cleanup.mjs [选项]

选项：
  --apply                 实际执行删除（默认 dry-run，仅输出计划）
  --room <roomId>         显式指定待清理房间（可重复）
  --room-prefix <prefix>  按房间名前缀从本地 DB 发现待清理房间（可重复）
  --user <userId>         显式指定待清理临时账号（须匹配临时前缀规则，可重复）
  --user-pattern <regex>  临时账号匹配规则（默认 ${DEFAULT_TEMP_USER_PATTERN}）
  --no-discover-users     不按默认规则从 DB 发现临时账号（仅清理状态文件与显式目标）
  --state <path>          状态文件路径（默认 T15_STATE_FILE 或 /tmp/task15-fixture-state.json）
  --help                  显示本帮助

环境变量：
  T15_USER_A / T15_USER_B  受保护主测试账号
  T15_PROTECT_USERS        额外受保护账号（逗号分隔）
  T15_BASE                 本地 homeserver 地址（默认 http://127.0.0.1:8008）`

async function main() {
  const { flags, lists } = parseCliArgs(process.argv.slice(2), {
    repeatable: ['room', 'room-prefix', 'user'],
    booleans: ['apply', 'no-discover-users', 'help']
  })
  if (flags.help || flags.h) {
    console.log(USAGE)
    return
  }
  const apply = Boolean(flags.apply)
  const ctx = createFixtureContext()
  const statePath = flags.state ? resolveStatePath({ ...process.env, T15_STATE_FILE: String(flags.state) }) : resolveStatePath()
  const state = hasFixtureState(statePath) ? loadFixtureState(statePath) : null

  const protectedUsers = [
    ctx.userA,
    ctx.userB,
    ...(process.env.T15_PROTECT_USERS ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
  ]

  const discoverUsers = !flags['no-discover-users']
  const userPattern = typeof flags['user-pattern'] === 'string' ? flags['user-pattern'] : DEFAULT_TEMP_USER_PATTERN

  const userCandidates = [
    ...(state?.tempUsers ?? []).map((entry) => ({ userId: entry.userId, source: 'state' })),
    ...(lists.user ?? []).map((userId) => ({ userId, source: 'explicit' })),
    ...(discoverUsers
      ? discoverTempUsersFromDb(userPattern).map((userId) => ({ userId, source: 'pattern' }))
      : [])
  ]
  const userSelection = selectCleanupUsers({ candidates: userCandidates, protectedUsers, userPattern })

  const roomCandidates = [
    ...Object.values(state?.rooms ?? {}).map((entry) => ({
      roomId: entry.roomId,
      name: entry.name,
      source: 'state'
    })),
    ...(lists.room ?? []).map((roomId) => ({ roomId, name: '', source: 'explicit' })),
    ...(lists['room-prefix'] ?? []).flatMap((prefix) =>
      discoverRoomsByPrefixFromDb(prefix).map((room) => ({
        roomId: room.roomId,
        name: room.name,
        source: `prefix:${prefix}`
      }))
    ),
    ...discoverRoomsByCreatorsFromDb(userSelection.users.map((entry) => entry.userId)).map((room) => ({
      roomId: room.roomId,
      name: room.name,
      source: 'creator'
    }))
  ]
  const roomSelection = selectCleanupRooms({ candidates: roomCandidates })

  const plan = { users: userSelection.users, rooms: roomSelection.rooms }
  const summary = {
    mode: apply ? 'apply' : 'dry-run',
    stateFile: statePath,
    stateFound: Boolean(state),
    targets: {
      users: plan.users,
      rooms: plan.rooms
    },
    skipped: [...userSelection.skipped, ...roomSelection.skipped],
    result: null,
    remaining: null,
    stateFileRemoved: false,
    hint: apply ? null : '当前为 dry-run，未修改任何数据；确认后加 --apply 执行清理。'
  }

  if (apply) {
    const result = await applyCleanupPlan({ base: ctx.base, plan })
    summary.result = result

    if (state) {
      const next = pruneStateAfterCleanup(state, result)
      if (isFixtureStateEmpty(next)) {
        removeFixtureState(statePath)
        summary.stateFileRemoved = true
      } else {
        saveFixtureState(statePath, next)
      }
    }

    summary.remaining = {
      users: countExistingUsers(plan.users.map((entry) => entry.userId)),
      rooms: countExistingRooms(plan.rooms.map((entry) => entry.roomId))
    }
  }

  console.log(JSON.stringify(redactValue(summary), null, 2))
  if (summary.result?.failed?.length > 0) {
    process.exitCode = 1
  }
}

main().catch((err) => {
  console.error(`cleanup failed: ${err.message}`)
  process.exit(1)
})
