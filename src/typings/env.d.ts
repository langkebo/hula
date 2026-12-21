/// <reference types="vite/client" />
interface ImportMetaEnv {
  /** 后端项目地址 */
  readonly VITE_SERVICE_URL: string
  /** 客户端项目地址 */
  readonly VITE_PC_URL: string
  /** 项目名称 */
  readonly VITE_APP_NAME: string
  /** Matrix Homeserver 地址 */
  readonly VITE_HOMESERVER_URL: string
  /** Matrix Identity Server 地址 */
  readonly VITE_IDENTITY_SERVER_URL?: string
  /** TrendRadar MCP 服务地址（F-4：默认 127.0.0.1:3333，生产构建可覆盖） */
  readonly VITE_TRENDRADAR_API_URL?: string
  /** giteeToken */
  readonly VITE_GITEE_TOKEN: string
  /** Prometheus Pushgateway / ingest endpoint */
  readonly VITE_PROMETHEUS_ENDPOINT?: string
  /** Tauri 构建目标平台（darwin/windows/linux/android/ios），由 envPrefix 放行 TAURI_ENV_ 后注入 */
  readonly TAURI_ENV_PLATFORM?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

declare const __APP_VERSION__: string

declare module '*.vue' {
  import { defineComponent } from 'vue'
  const Component: ReturnType<typeof defineComponent>
  export default component
}
