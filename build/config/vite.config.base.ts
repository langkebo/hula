import path from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import UnoCSS from '@unocss/vite'
import vue from '@vitejs/plugin-vue'
import vueJsx from '@vitejs/plugin-vue-jsx'
import { visualizer } from 'rollup-plugin-visualizer'
import AutoImport from 'unplugin-auto-import/vite'
import type { Plugin, UserConfig } from 'vite'
import compression from 'vite-plugin-compression'
import packageJson from '../../package.json' with { type: 'json' }
import { cspNoncePlugin } from '../plugins/vite-plugin-csp-nonce.ts'
import { createCodeSplittingGroups } from './chunks.ts'
import { createSdkAliases } from './sdk-aliases.ts'

/**
 * 把 package.json 的版本号注入 index.html 的 `<meta name="app-version">`。
 *
 * ⚠️ 不用 `define: { __APP_VERSION__ }`：实测 Vite 8 在 **dev** 下不应用项目级 define
 * （同仓的 `__TJG_MOBILE_BUILD__` 在 dev 下也仍是原文），只有 build 生效 ⇒ 开发态与
 * 生产态读到的版本号会不一致。`transformIndexHtml` 在 dev/build/preview 三条路径都执行。
 */
const appVersionPlugin = (): Plugin => ({
  name: 'tjg-app-version',
  transformIndexHtml(html) {
    const tag = `<meta name="app-version" content="${packageJson.version}" />`
    return html.includes('</head>') ? html.replace('</head>', `  ${tag}\n  </head>`) : `${tag}\n${html}`
  }
})

// SDK 去 link 化（2026-08-09）：matrix-js-sdk 以 tarball（file:vendor/matrix-js-sdk.tgz）
// 安装进 node_modules，构建不再依赖仓库外 sibling 目录。alias 配置已抽取到 sdk-aliases.ts，
// 使用 `pnpm check:sdk-aliases` 可自动校验别名路径在 SDK 升级后是否仍然有效。
const sdkPackageRoot = path.join(fileURLToPath(new URL('../../', import.meta.url)), 'node_modules', 'matrix-js-sdk')

// 构建产物分析 / 预压缩均为按需开关：`pnpm analyze` 生命周期事件或显式环境变量开启。
const enableBundleAnalyze = process.env.BUNDLE_ANALYZE === '1' || process.env.npm_lifecycle_event === 'analyze'
const enableAssetCompression = process.env.COMPRESS_ASSETS === '1'

export const baseConfig: UserConfig = {
  // Tauri CLI 在构建进程注入 TAURI_ENV_PLATFORM（darwin/windows/linux/android/ios），
  // 默认 envPrefix 只暴露 VITE_ 前缀，生产产物里 import.meta.env.TAURI_ENV_PLATFORM
  // 会被折叠成 undefined（macOS 原生定位判定失效），故显式放行 TAURI_ENV_ 前缀。
  envPrefix: ['VITE_', 'TAURI_ENV_'],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('../../src', import.meta.url)),
      '#': fileURLToPath(new URL('../../src/mobile', import.meta.url)),
      '~': fileURLToPath(new URL('../../', import.meta.url)),
      'stream-monaco': fileURLToPath(new URL('../empty-module.js', import.meta.url)),
      'monaco-editor': fileURLToPath(new URL('../empty-module.js', import.meta.url)),
      ...createSdkAliases(sdkPackageRoot)
    }
  },
  css: {
    preprocessorOptions: {
      scss: {
        additionalData: '@use "@/styles/scss/global/variable.scss" as *;'
      }
    }
  },
  plugins: [
    vue(),
    vueJsx(),
    UnoCSS(),
    AutoImport({
      imports: [
        'vue',
        'vue-router',
        'pinia',
        { 'naive-ui': ['useDialog', 'useMessage', 'useNotification', 'useLoadingBar', 'useModal'] },
        { '@/utils/CssUtils': ['cssVar', 'getCssVar'] }
      ],
      dts: 'src/typings/auto-imports.d.ts'
    }),
    // 分析报告默认不产出，避免每次构建都在 dist 写入 ~3MB 的 stats.html；
    // 需要时执行 `pnpm analyze` 或设置 BUNDLE_ANALYZE=1。
    ...(enableBundleAnalyze
      ? [
          visualizer({
            open: false,
            gzipSize: true,
            brotliSize: true,
            filename: 'dist/stats.html'
          })
        ]
      : []),
    // 预压缩资源（.br/.gz）仅用于 Web 服务端直出场景；Tauri 直接嵌入 dist 不使用，
    // 默认关闭可将 dist 文件数减少约 700 个。Web 部署时设置 COMPRESS_ASSETS=1 开启。
    ...(enableAssetCompression
      ? [
          compression({
            algorithm: 'brotliCompress',
            ext: '.br',
            threshold: 1024,
            deleteOriginFile: false
          }),
          compression({
            algorithm: 'gzip',
            ext: '.gz',
            threshold: 1024,
            deleteOriginFile: false
          })
        ]
      : []),
    cspNoncePlugin(),
    appVersionPlugin()
  ],
  worker: {
    format: 'es',
    rolldownOptions: {
      // worker 子构建独立读取该配置，不会继承 build.rolldownOptions；同步关闭耗时统计告警。
      checks: {
        bundlerTimings: false
      }
    }
  },
  build: {
    target: ['chrome90', 'edge90', 'firefox90', 'safari15'],
    cssCodeSplit: true,
    minify: 'esbuild',
    // 重型依赖（vue-office-pdf 约 2.8 MB、matrix-sdk / vendor 约 1.3 MB 等）均为按需加载的
    // 独立 chunk，单 chunk 500 kB 阈值会产生常驻告警；提升到覆盖现有最大 chunk 的 3000 kB。
    chunkSizeWarningLimit: 3000,
    reportCompressedSize: false,
    modulePreload: {
      polyfill: true,
      resolveDependencies: (_filename, deps) => {
        const heavyChunks = ['shiki-core', 'shiki-themes', 'shiki-langs', 'shiki-engine', 'three', 'vue-office']
        return deps.filter((dep) => {
          if (heavyChunks.some((chunk) => dep.includes(chunk))) {
            return false
          }
          return true
        })
      }
    },
    sourcemap: false,
    rolldownOptions: {
      // 构建耗时统计仅用于性能分析，常规构建关闭以避免输出冗余的 PLUGIN_TIMINGS 告警。
      checks: {
        bundlerTimings: false,
        // 现有 store/service 存在跨 chunk 的既有循环依赖（保留以维持模块初始化顺序），
        // avoidRedundantChunkLoads 无法折叠时产生的提示对产物无影响，关闭该告警避免构建噪声。
        ineffectiveChunkOptimization: false
      },
      output: {
        chunkFileNames: 'static/js/[name]-[hash].js',
        entryFileNames: 'static/js/[name]-[hash].js',
        assetFileNames: 'static/[ext]/[name]-[hash].[ext]',
        // 用 rolldown 原生分组替代 manualChunks：后者是 Rollup 兼容层，分组顺序按
        // 模块发现顺序且递归吸收依赖，无法保证 capture 窗口不加载 Matrix 栈。
        codeSplitting: {
          groups: createCodeSplittingGroups()
        }
      }
    }
  },
  optimizeDeps: {
    // 注意：matrix-js-sdk 经 vite alias 指向包内 TS 源码（见 resolve.alias 注释），
    // 若加入 include，Vite 预打包会改写 import 路径并绕过 alias，且其 lib 产物中
    // logger 访问 process.env 在浏览器/Worker 下会失败。因此必须 exclude，
    // 让 Vite 直接按源码路径即时转换。
    // 'events' 必须 include：SDK 源码 typed-event-emitter.ts 对 Node builtin events
    // 做值导入（import { EventEmitter }），tarball 模式下 SDK 位于 node_modules 内，
    // Vite 不会对 excluded 包的 CJS 依赖做运行时发现优化，不预打包就会以裸 CJS
    // 直发浏览器，报 "does not provide an export named 'EventEmitter'"（2026-08-09
    // 登录页白屏事故）。同理 include SDK src 直接值导入的其余 CJS 包：
    // loglevel / content-type / matrix-events-sdk / matrix-widget-api / sdp-transform。
    // 这些都是独立小包，include 不影响 SDK 的 alias 编译链。
    // '@tauri-apps/api/*' 子路径必须 include：webviewWindow 是静态导入，但其内部传递
    // 依赖 @tauri-apps/api/webview 初始依赖扫描抓不到，运行时"迟到发现"会触发 Vite
    // 重新预构建 + 整页 reload，在 reload 竞态里出现 "Importing a module script failed."
    // （2026-08-09 调试日志复现）。预打包所有子路径后不再有运行时发现，消除该竞态。
    // 'qrcode' 必须 include：它是 CJS 包，且只在二维码弹窗/页面里以动态 import 引入，
    // 静态扫描发现不了，运行时首次打开会触发重新预构建 + 整页 reload。
    include: [
      'vue',
      'vue-router',
      'pinia',
      '@vueuse/core',
      'naive-ui',
      'dayjs',
      'es-toolkit',
      'dompurify',
      'mitt',
      'qrcode',
      'events',
      'loglevel',
      'content-type',
      'matrix-events-sdk',
      'matrix-widget-api',
      'sdp-transform',
      '@tauri-apps/api',
      '@tauri-apps/api/webviewWindow',
      '@tauri-apps/api/webview',
      '@tauri-apps/api/core',
      '@tauri-apps/api/event',
      '@tauri-apps/api/path',
      '@tauri-apps/api/window',
      '@tauri-apps/api/app',
      '@tauri-apps/api/dpi',
      '@tauri-apps/api/tray'
    ],
    exclude: [
      'matrix-js-sdk',
      '@matrix-org/matrix-sdk-crypto-wasm',
      'three',
      '@vue-office/docx',
      '@vue-office/excel',
      '@vue-office/pdf',
      '@vue-office/pptx',
      'shiki',
      'markstream-vue'
    ]
  },
  clearScreen: false,
  server: {
    host: '0.0.0.0',
    strictPort: true,
    fs: {
      // SDK 去 link 化后源码经 node_modules 解析，无需再放行仓库外 sibling 目录
      allow: [fileURLToPath(new URL('../../', import.meta.url))]
    },
    proxy: {
      '/_matrix': {
        target: process.env.VITE_HOMESERVER_URL || 'http://localhost:8008',
        changeOrigin: true,
        secure: false
      },
      '/_synapse': {
        target: process.env.VITE_HOMESERVER_URL || 'http://localhost:8008',
        changeOrigin: true,
        secure: false
      },
      '/.well-known/matrix': {
        target: process.env.VITE_HOMESERVER_URL || 'http://localhost:8008',
        changeOrigin: true,
        secure: false
      }
    },
    watch: {
      ignored: ['**/src-tauri/**']
    }
  },
  preview: {
    headers: {
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'X-XSS-Protection': '1; mode=block',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()'
    }
  }
}
