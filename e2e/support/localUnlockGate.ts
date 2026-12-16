/// <reference types="node" />
import type { Page } from '@playwright/test'

/**
 * 关闭「设置本地解锁密码」门禁弹窗（`LocalUnlockDialog`）。
 *
 * ## 为什么所有浏览器态用例都需要它
 *
 * `App.vue` 在启动时调用 `useLocalUnlockGate().ensureReady()`：先探测安全存储后端，
 * 纯浏览器（Playwright / 真机 Chrome，没有 Tauri 密钥库）必然不可用 ⇒ 弹窗并**阻断启动**，
 * 直到用户点「稍后」或设置密码。表现是 splash 停在 0%、路由永不就绪、
 * 任何工作区选择器（`.message-list-page` 等）都等不到。
 *
 * 点「稍后」的代价是本次会话 crypto fail-closed（E2EE 不可用），但明文房间照常收发 ——
 * 这正是浏览器态用例的既定前提（需要 E2EE 的用例得走真实 Tauri 或设置解锁密码）。
 *
 * ## 为什么用 `dispatchEvent` 而不是 `click()`
 *
 * naive-ui 把弹窗 teleport 到 `n-modal-container`（实测尺寸 0×0，但仍留在 hit-test 链上），
 * Playwright 的 actionability 检查会一直超时。直接派发 click 可绕开命中判定，
 * 且该按钮没有依赖真实指针事件（不是拖拽/长按类交互）。
 *
 * @param page 目标页面
 * @param timeoutMs 等待弹窗出现的上限；弹窗不出现时静默返回 false（不拖慢正常用例）
 * @returns 是否真的点到了「稍后」
 */
export const dismissLocalUnlockDialog = async (page: Page, timeoutMs = 5_000): Promise<boolean> => {
  const skip = page.locator('[data-test="local-unlock-skip"]')
  const appeared = await skip
    .first()
    .waitFor({ state: 'attached', timeout: timeoutMs })
    .then(() => true)
    .catch(() => false)
  if (!appeared) return false
  await skip
    .first()
    .dispatchEvent('click')
    .catch(() => {})
  return true
}

/**
 * 设置本地解锁密码并提交，换取本次会话可用的 crypto。
 *
 * 与 {@link dismissLocalUnlockDialog} 的区别：
 * - 点「稍后」= `settle(false)`，crypto fail-closed，E2EE 用例必然失败；
 * - 提交密码 = `settle(true)`，crypto storageKey 进内存，rust crypto 可正常初始化。
 *
 * 因此需要加密房间的 live 用例必须走这条路径（`MATRIX_LIVE_LOCAL_UNLOCK_PASSWORD`）。
 * 与 skip 同理用 `dispatchEvent` 绕开 naive-ui teleport 容器的命中判定。
 *
 * @returns 是否真的完成了设置（弹窗未出现时返回 false，表示无需解锁）
 */
export const unlockLocalGateWithPassword = async (
  page: Page,
  password: string,
  timeoutMs = 5_000
): Promise<boolean> => {
  const input = page.locator('[data-test="local-unlock-input"] input')
  const appeared = await input
    .first()
    .waitFor({ state: 'visible', timeout: timeoutMs })
    .then(() => true)
    .catch(() => false)
  if (!appeared) return false

  await input.first().fill(password)
  await page.locator('[data-test="local-unlock-submit"]').first().dispatchEvent('click')
  // 设置成功后弹窗销毁；失败会留在原地并展示 local-unlock-error
  const settled = await input
    .first()
    .waitFor({ state: 'hidden', timeout: timeoutMs })
    .then(() => true)
    .catch(() => false)
  if (!settled) {
    const errorText = await page
      .locator('[data-test="local-unlock-error"]')
      .first()
      .textContent()
      .catch(() => null)
    throw new Error(`设置本地解锁密码失败: ${errorText ?? '未知错误'}`)
  }
  return true
}

/**
 * 在页面生命周期内**自动**点掉解锁门禁（init script + 轮询）。
 *
 * 与 {@link dismissLocalUnlockDialog} 的分工：
 * - 后者是「导航完成后等一次」，适用于 spec 自己控制 `goto` 之后要断言登录页/工作区的场景；
 * - 本函数装一次就永久生效，适用于 `bootstrapDesktopHarness` 这类**每个用例都必然遇到**
 *   同一个弹窗的 mock 会话（纯浏览器没有密钥库，弹窗 100% 出现）。
 *
 * 为什么要轮询而不是 MutationObserver 一次：App 启动与 crypto 初始化**两个阶段**都可能
 * 触发 `ensureReady()`，弹窗会二次出现（实测残留时 `input[type=password]` 会命中 2 个，
 * 把登录页用例判成 strict mode violation）。这里按「出现即点、消失后重新武装」处理。
 *
 * 轮询持续到页面关闭：UI 登录 + crypto 初始化可能远晚于启动 12s，提前停止会漏掉后续弹窗。
 * 测试页面的生命周期很短，常驻 400ms 定时器开销可忽略。
 */
/**
 * 与 {@link autoDismissLocalUnlockGate} 同构，但走「设置本地解锁密码」路径。
 *
 * 启用开关 `window.__TJG_AUTO_UNLOCK_ENABLED__` 由调用方在完成首次确定性设置后置为 true：
 * 首次弹窗仍由 {@link unlockLocalGateWithPassword} 处理（密码错误能立刻抛错），
 * 之后 crypto 初始化阶段再次弹出的门禁由本脚本静默完成，避免用例卡死在 splash。
 */
export const autoUnlockLocalGateWithPassword = async (page: Page, password: string): Promise<void> => {
  await page.addInitScript((unlockPassword: string) => {
    const INPUT_SELECTOR = '[data-test="local-unlock-input"] input'
    const SUBMIT_SELECTOR = '[data-test="local-unlock-submit"]'
    const ERROR_SELECTOR = '[data-test="local-unlock-error"]'
    const runtimeWindow = window as Window & { __TJG_AUTO_UNLOCK_ENABLED__?: boolean }
    let armed = true

    setInterval(() => {
      if (!runtimeWindow.__TJG_AUTO_UNLOCK_ENABLED__) return
      const input = document.querySelector(INPUT_SELECTOR)
      if (!(input instanceof HTMLInputElement)) {
        armed = true
        return
      }
      if (!armed || document.querySelector(ERROR_SELECTOR)) return
      const submit = document.querySelector(SUBMIT_SELECTOR)
      if (!(submit instanceof HTMLElement)) return
      armed = false
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(input, unlockPassword)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      submit.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    }, 400)
  }, password)
}

export const autoDismissLocalUnlockGate = async (page: Page): Promise<void> => {
  await page.addInitScript(() => {
    const SKIP_SELECTOR = '[data-test="local-unlock-skip"]'
    let armed = true

    setInterval(() => {
      const target = document.querySelector(SKIP_SELECTOR)
      if (!target) {
        armed = true
        return
      }
      if (!armed || !(target instanceof HTMLElement)) return
      armed = false
      // 与 dismissLocalUnlockDialog 同理：naive-ui 的 teleport 容器命中判定不过，
      // 直接派发事件绕开 actionability 检查。
      target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    }, 400)
  })
}
