#!/usr/bin/env node
/**
 * Task15 测试夹具种子（仅本地测试环境使用，可重复执行）。
 *
 * 行为：
 * - 在 T15_PREFIX（默认 T15-S0）下创建 6 类基线房间：群管理员房、非加密对照房、加密房、
 *   私密 DM、空间、空间子房；注册一个一次性 peer 账号 C。
 * - 全过程中只在内存持有 token / 口令 / 临时管理员会话，不写入输出、状态文件或仓库。
 * - 状态文件默认 `/tmp/task15-fixture-state.json`（可用 T15_STATE_FILE 覆盖，禁止放仓库内），
 *   记录临时账号与房间 ID，供 `scripts/task15-cleanup.mjs` 一键清理。
 * - 状态文件已存在时默认拒绝重跑；加 `--reset` 先按状态文件清理再重建。
 *
 * 运行：node scripts/task15-stage0-seed.mjs [--reset] [--help]
 */
import crypto from 'node:crypto'
import {
  applyCleanupPlan,
  createEphemeralAdmin,
  createFixtureContext,
  createFixtureState,
  deleteEphemeralAdmin,
  hasFixtureState,
  loadFixtureState,
  loginAsUser,
  matrixRequest,
  pg,
  registerTempUser,
  removeFixtureState,
  resolveStatePath,
  resolveUserToken,
  saveFixtureState,
  selectCleanupRooms,
  selectCleanupUsers
} from './lib/task15-fixture.mjs'

const USAGE = `用法: node scripts/task15-stage0-seed.mjs [--reset] [--help]

环境变量：
  T15_BASE          本地 homeserver 地址（默认 ${'http://127.0.0.1:8008'}）
  CDP_HOST/CDP_PORT Android WebView CDP（默认 127.0.0.1:9222）
  T15_USER_A/B      主测试账号（默认 Task15 基线 A/B）
  T15_PREFIX        房间名前缀（默认 T15-S0）
  T15_STATE_FILE    状态文件（默认 /tmp/task15-fixture-state.json，禁止放仓库内）
  T15_TOKEN_A       可选：直接提供 A 的有效 token（只读，不落盘；缺省走 Android CDP/DB 会话）
  T15_TOKEN_B       可选：直接提供 B 的有效 token（只读，不落盘）
  E2EE_PASSWORD     可选：一次性 peer 口令（未设置时使用运行时随机值）

选项：
  --reset  先按状态文件清理上一轮夹具，再重新准备
  --help   显示本帮助`

function createRoom(tokenA, base, body) {
  return matrixRequest(base, { method: 'POST', path: '/_matrix/client/v3/createRoom', token: tokenA, body })
}

async function invite(base, token, roomId, userId) {
  try {
    await matrixRequest(base, {
      method: 'POST',
      path: `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/invite`,
      token,
      body: { user_id: userId }
    })
  } catch (err) {
    if (err.data?.errcode !== 'M_FORBIDDEN') throw err
  }
}

async function join(base, token, roomId) {
  try {
    await matrixRequest(base, {
      method: 'POST',
      path: `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/join`,
      token,
      body: {}
    })
  } catch (err) {
    if (err.data?.errcode !== 'M_FORBIDDEN') throw err
  }
}

async function sendMessage(base, token, roomId, text, txnId) {
  await matrixRequest(base, {
    method: 'PUT',
    path: `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${encodeURIComponent(txnId)}`,
    token,
    body: { msgtype: 'm.text', body: text }
  })
}

async function resetFixture(statePath, ctx) {
  if (!hasFixtureState(statePath)) return { cleaned: false }
  const state = loadFixtureState(statePath)
  const protectedUsers = [ctx.userA, ctx.userB]
  const userSelection = selectCleanupUsers({
    candidates: state.tempUsers.map((entry) => ({ userId: entry.userId, source: 'state' })),
    protectedUsers
  })
  const roomSelection = selectCleanupRooms({
    candidates: Object.values(state.rooms).map((entry) => ({
      roomId: entry.roomId,
      name: entry.name,
      source: 'state'
    }))
  })
  const result = await applyCleanupPlan({
    base: ctx.base,
    plan: { users: userSelection.users, rooms: roomSelection.rooms }
  })
  if (result.failed.length > 0) {
    throw new Error(`--reset 清理未完成，已中止重建：${JSON.stringify(result.failed)}`)
  }
  removeFixtureState(statePath)
  return {
    cleaned: true,
    deletedRooms: result.deletedRooms.length + result.alreadyGoneRooms.length,
    deletedUsers: result.deletedUsers.length + result.alreadyGoneUsers.length
  }
}

async function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(USAGE)
    return
  }
  const reset = argv.includes('--reset')
  const ctx = createFixtureContext()
  const statePath = resolveStatePath()

  if (hasFixtureState(statePath) && !reset) {
    throw new Error(
      `状态文件已存在（${statePath}）。如需重建，请先运行 node scripts/task15-cleanup.mjs --apply，或加 --reset 自动清理后重建。`
    )
  }

  const resetSummary = reset ? await resetFixture(statePath, ctx) : { cleaned: false }
  const password = process.env.E2EE_PASSWORD ?? `${crypto.randomBytes(18).toString('base64url')}-Aa9!`
  const runId = `${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`
  const stamp = new Date().toISOString().slice(0, 10).replaceAll('-', '')

  let admin = null
  try {
    if (process.env.T15_TOKEN_B) {
      const whoB = await matrixRequest(ctx.base, {
        path: '/_matrix/client/v3/account/whoami',
        token: process.env.T15_TOKEN_B
      })
      if (whoB?.user_id !== ctx.userB) throw new Error('T15_TOKEN_B 不属于 USER_B')
    }
    const tokenA = process.env.T15_TOKEN_A
      ? process.env.T15_TOKEN_A
      : await resolveUserToken({ base: ctx.base, cdpUrl: ctx.cdpUrl, userId: ctx.userA })
    const whoA = await matrixRequest(ctx.base, { path: '/_matrix/client/v3/account/whoami', token: tokenA })
    if (whoA?.user_id !== ctx.userA) {
      throw new Error(`${process.env.T15_TOKEN_A ? 'T15_TOKEN_A' : 'token A'} 身份不匹配: ${whoA?.user_id}`)
    }

    admin = await createEphemeralAdmin({ base: ctx.base, namePrefix: 't15s0admin', role: 'super_admin' })
    const tokenB = process.env.T15_TOKEN_B ?? (await loginAsUser({ base: ctx.base, adminToken: admin.token, userId: ctx.userB }))
    const peer = await registerTempUser({ base: ctx.base, namePrefix: 't15s0peer', password })

    const state = createFixtureState({
      serverName: ctx.serverName,
      prefix: ctx.prefix,
      userA: ctx.userA,
      userB: ctx.userB
    })
    state.tempUsers.push({ userId: peer.userId, role: 'peer' })
    saveFixtureState(statePath, state)

    const recordRoom = (key, roomId, name, kind) => {
      state.rooms[key] = { roomId, name, kind }
      saveFixtureState(statePath, state)
    }

    // 1. 群管理员测试房：A 群主、B 管理员、C 普通成员，不加密
    const adminRoomName = `${ctx.prefix}-群管理员房-${stamp}`
    const adminRoom = await createRoom(tokenA, ctx.base, {
      name: adminRoomName,
      topic: 'Task15 基线：群主/管理员/普通成员三角色，非加密',
      preset: 'public_chat',
      visibility: 'private',
      ignore_duplicate_name: true,
      invite: [ctx.userB, peer.userId],
      power_level_content_override: {
        users: { [ctx.userA]: 100, [ctx.userB]: 50, [peer.userId]: 0 }
      }
    })
    await invite(ctx.base, tokenA, adminRoom.room_id, ctx.userB)
    if (tokenB) await join(ctx.base, tokenB, adminRoom.room_id)
    await join(ctx.base, peer.token, adminRoom.room_id)
    await sendMessage(ctx.base, tokenA, adminRoom.room_id, 'T15-S0 群管理员房基线消息（A 发送）', `t15-s0-admin-a-${runId}`)
    if (tokenB) {
      await sendMessage(ctx.base, tokenB, adminRoom.room_id, 'T15-S0 群管理员房基线消息（B 发送）', `t15-s0-admin-b-${runId}`)
    }
    recordRoom('adminRoom', adminRoom.room_id, adminRoomName, 'admin')

    // 2. 非加密对照房：A/B 双端
    const plainRoomName = `${ctx.prefix}-非加密对照房-${stamp}`
    const plainRoom = await createRoom(tokenA, ctx.base, {
      name: plainRoomName,
      topic: 'Task15 基线：普通非加密对照',
      preset: 'public_chat',
      visibility: 'private',
      ignore_duplicate_name: true,
      invite: [ctx.userB]
    })
    await invite(ctx.base, tokenA, plainRoom.room_id, ctx.userB)
    if (tokenB) await join(ctx.base, tokenB, plainRoom.room_id)
    await sendMessage(ctx.base, tokenA, plainRoom.room_id, 'T15-S0 非加密对照基线消息（A 发送）', `t15-s0-plain-a-${runId}`)
    if (tokenB) {
      await sendMessage(ctx.base, tokenB, plainRoom.room_id, 'T15-S0 非加密对照基线消息（B 发送）', `t15-s0-plain-b-${runId}`)
    }
    recordRoom('plainRoom', plainRoom.room_id, plainRoomName, 'plain')

    // 3. 加密共享房：A/B 双端，Megolm
    const encryptedRoomName = `${ctx.prefix}-加密房-${stamp}`
    const encryptedRoom = await createRoom(tokenA, ctx.base, {
      name: encryptedRoomName,
      topic: 'Task15 基线：Megolm 加密共享房',
      preset: 'public_chat',
      visibility: 'private',
      ignore_duplicate_name: true,
      invite: [ctx.userB],
      initial_state: [
        {
          type: 'm.room.encryption',
          state_key: '',
          content: { algorithm: 'm.megolm.v1.aes-sha2' }
        }
      ]
    })
    await invite(ctx.base, tokenA, encryptedRoom.room_id, ctx.userB)
    if (tokenB) await join(ctx.base, tokenB, encryptedRoom.room_id)
    recordRoom('encryptedRoom', encryptedRoom.room_id, encryptedRoomName, 'encrypted')

    // 4. 私密加密 DM：A/B，写 com.hula.privacy.is_private 与 m.direct
    const privateDmName = `${ctx.prefix}-私密DM-${stamp}`
    const privateDm = await createRoom(tokenA, ctx.base, {
      name: privateDmName,
      preset: 'trusted_private_chat',
      is_direct: true,
      ignore_duplicate_name: true,
      invite: [ctx.userB],
      initial_state: [
        {
          type: 'm.room.encryption',
          state_key: '',
          content: { algorithm: 'm.megolm.v1.aes-sha2' }
        },
        {
          type: 'com.hula.privacy',
          state_key: '',
          content: { action: 'block_screenshot', is_private: true }
        }
      ]
    })
    await invite(ctx.base, tokenA, privateDm.room_id, ctx.userB)
    if (tokenB) await join(ctx.base, tokenB, privateDm.room_id)
    for (const [uid, token, target] of [
      [ctx.userA, tokenA, ctx.userB],
      ...(tokenB ? [[ctx.userB, tokenB, ctx.userA]] : [])
    ]) {
      let direct = {}
      try {
        direct =
          (await matrixRequest(ctx.base, {
            path: `/_matrix/client/v3/user/${encodeURIComponent(uid)}/account_data/m.direct`,
            token
          })) ?? {}
      } catch {
        direct = {}
      }
      const list = Array.isArray(direct[target]) ? direct[target] : []
      if (!list.includes(privateDm.room_id)) list.push(privateDm.room_id)
      direct[target] = list
      await matrixRequest(ctx.base, {
        method: 'PUT',
        path: `/_matrix/client/v3/user/${encodeURIComponent(uid)}/account_data/m.direct`,
        token,
        body: direct
      })
    }
    recordRoom('privateDm', privateDm.room_id, privateDmName, 'privateDm')

    // 5. 空间 + 子房间：A 创建，B 受邀加入
    const spaceName = `${ctx.prefix}-空间-${stamp}`
    const space = await createRoom(tokenA, ctx.base, {
      name: spaceName,
      topic: 'Task15 基线：空间与子房间',
      creation_content: { type: 'm.space' },
      ignore_duplicate_name: true,
      preset: 'private_chat',
      invite: [ctx.userB]
    })
    await invite(ctx.base, tokenA, space.room_id, ctx.userB)
    if (tokenB) await join(ctx.base, tokenB, space.room_id)
    recordRoom('space', space.room_id, spaceName, 'space')

    const spaceChildName = `${ctx.prefix}-空间子房-${stamp}`
    const spaceChild = await createRoom(tokenA, ctx.base, {
      name: spaceChildName,
      topic: 'Task15 基线：空间子房间',
      ignore_duplicate_name: true,
      preset: 'private_chat',
      invite: [ctx.userB]
    })
    await invite(ctx.base, tokenA, spaceChild.room_id, ctx.userB)
    if (tokenB) await join(ctx.base, tokenB, spaceChild.room_id)
    recordRoom('spaceChild', spaceChild.room_id, spaceChildName, 'spaceChild')
    await matrixRequest(ctx.base, {
      method: 'PUT',
      path: `/_matrix/client/v3/rooms/${encodeURIComponent(space.room_id)}/state/m.space.child/${encodeURIComponent(spaceChild.room_id)}`,
      token: tokenA,
      body: { via: [ctx.serverName] }
    })

    const memberCount = (roomId) => {
      const quote = `'${roomId.replaceAll("'", "''")}'`
      return Number(pg(`select count(*) from room_memberships where room_id=${quote} and membership='join';`))
    }
    const spaceChildState = await matrixRequest(ctx.base, {
      path: `/_matrix/client/v3/rooms/${encodeURIComponent(space.room_id)}/state/m.space.child/${encodeURIComponent(spaceChild.room_id)}`,
      token: tokenA
    })

    const summary = {
      status: 'seeded',
      stateFile: statePath,
      reset: resetSummary,
      accounts: { A: ctx.userA, B: ctx.userB, C: peer.userId },
      rooms: state.rooms,
      checks: {
        adminRoomJoined: memberCount(adminRoom.room_id),
        plainRoomJoined: memberCount(plainRoom.room_id),
        encryptedRoomJoined: memberCount(encryptedRoom.room_id),
        privateDmJoined: memberCount(privateDm.room_id),
        spaceJoined: memberCount(space.room_id),
        spaceChildStateVia: spaceChildState?.via ?? null
      },
      cleanupCommand: `node scripts/task15-cleanup.mjs --apply`
    }
    console.log(JSON.stringify(summary, null, 2))
  } finally {
    if (admin) await deleteEphemeralAdmin({ base: ctx.base, admin })
  }
}

main().catch((err) => {
  console.error(`seed failed: ${err.message}`)
  process.exit(1)
})
