package com.plugin.hula

import android.Manifest
import android.app.Activity
import android.app.ActivityManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Process
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.webkit.WebView
import androidx.core.content.ContextCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import app.tauri.plugin.Invoke
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@InvokeArg
class PingArgs {
  var value: String? = null
}

/**
 * Android Keystore 加解密参数（D2）。
 *
 * keyring 3.x 没有 Android 后端，secure storage 只能退化为 master-key 加密文件；
 * 这里提供系统密钥库（AndroidKeyStore）保护的 AES/GCM 加解密，作为原生后端。
 */
@InvokeArg
class KeystoreEncryptArgs {
  var plaintext: String? = null
}

@InvokeArg
class KeystoreDecryptArgs {
  var payload: String? = null
}

@TauriPlugin
class ExamplePlugin(private val activity: Activity): Plugin(activity) {
    private val implementation = Example()

    companion object {
        private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
        private const val KEY_ALIAS = "hula-secure-store-v1"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val GCM_TAG_BITS = 128
        private const val GCM_IV_BYTES = 12

        // 与 tauri-plugin-notification Android 端 TauriNotificationManager 中的 Intent extra 键保持一致
        private const val NOTIFICATION_ID_EXTRA = "NotificationId"
        private const val NOTIFICATION_ACTION_EXTRA = "NotificationUserAction"
    }

    /** 已捕获过点击的 Intent 引用，避免 webview 重建等场景重复上报同一次点击 */
    private var lastCapturedIntent: Intent? = null
    private var pendingNotificationId: Int? = null
    private var pendingNotificationActionId: String? = null

    /** 前台定位服务广播的最新位置快照（JSON 字符串）与错误码 */
    private var latestLocationJson: String? = null
    private var latestLocationError: String? = null
    private var locationReceiverRegistered = false

    /**
     * 接收前台定位服务的广播。
     *
     * 原生服务只负责采集位置并写入进程内快照，前端通过 [takeGeolocationSnapshot]
     * 轮询读取后再走 Matrix SDK 服务层上报。
     */
    private val locationReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            when (intent?.action) {
                LocationForegroundService.ACTION_LOCATION_UPDATE -> {
                    val payload = intent.getStringExtra(LocationForegroundService.EXTRA_PAYLOAD)
                    if (payload != null) {
                        synchronized(this@ExamplePlugin) {
                            latestLocationJson = payload
                            latestLocationError = null
                        }
                    }
                }
                LocationForegroundService.ACTION_LOCATION_ERROR -> {
                    val error = intent.getStringExtra(LocationForegroundService.EXTRA_ERROR)
                    synchronized(this@ExamplePlugin) {
                        latestLocationError = error ?: "position_unavailable"
                    }
                }
            }
        }
    }

    override fun load(webView: WebView) {
        super.load(webView)
        captureNotificationTap(activity.intent)
        registerLocationReceiver()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        captureNotificationTap(intent)
    }

    override fun onDestroy() {
        unregisterLocationReceiver()
        super.onDestroy()
    }

    private fun registerLocationReceiver() {
        if (locationReceiverRegistered) return
        val filter = IntentFilter().apply {
            addAction(LocationForegroundService.ACTION_LOCATION_UPDATE)
            addAction(LocationForegroundService.ACTION_LOCATION_ERROR)
        }
        ContextCompat.registerReceiver(
            activity.applicationContext,
            locationReceiver,
            filter,
            ContextCompat.RECEIVER_NOT_EXPORTED
        )
        locationReceiverRegistered = true
    }

    private fun unregisterLocationReceiver() {
        if (!locationReceiverRegistered) return
        runCatching { activity.applicationContext.unregisterReceiver(locationReceiver) }
        locationReceiverRegistered = false
    }

    /** 启动前台定位服务；无定位权限时记录 permission_denied 由快照返回给前端。 */
    @Command
    @Synchronized
    fun startGeolocationUpdates(invoke: Invoke) {
        val fine = ContextCompat.checkSelfPermission(
            activity,
            Manifest.permission.ACCESS_FINE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED
        val coarse = ContextCompat.checkSelfPermission(
            activity,
            Manifest.permission.ACCESS_COARSE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED
        if (!fine && !coarse) {
            latestLocationJson = null
            latestLocationError = "permission_denied"
            invoke.resolve(JSObject())
            return
        }
        latestLocationError = null
        val started = runCatching {
            val intent = Intent(activity, LocationForegroundService::class.java).apply {
                action = LocationForegroundService.ACTION_START
            }
            ContextCompat.startForegroundService(activity, intent)
        }
        if (started.isFailure) {
            latestLocationError = "position_unavailable"
        }
        invoke.resolve(JSObject())
    }

    /** 停止前台定位服务并清空位置快照。 */
    @Command
    @Synchronized
    fun stopGeolocationUpdates(invoke: Invoke) {
        runCatching {
            activity.stopService(Intent(activity, LocationForegroundService::class.java))
        }
        latestLocationJson = null
        latestLocationError = null
        invoke.resolve(JSObject())
    }

    /**
     * 启动消息同步保活前台服务（登录进入主界面后调用）。
     *
     * D-01：应用不在前台（如通知权限弹窗刚关闭、应用已退后台）时调用
     * `startForegroundService`，Android 12+ 会在 `Service.startForeground` 抛
     * `ForegroundServiceStartNotAllowedException`；服务在 `startForeground` 成功前被销毁，
     * 系统再补抛 `ForegroundServiceDidNotStartInTimeException` 导致进程崩溃。
     * 这里在原生侧先判定前台状态，非前台直接返回 `started=false`，由前端回前台后（system-resumed）重试。
     */
    @Command
    @Synchronized
    fun startMessageKeepAlive(invoke: Invoke) {
        val ret = JSObject()
        if (!isAppInForeground()) {
            ret.put("started", false)
            ret.put("reason", "background")
            invoke.resolve(ret)
            return
        }
        val started = runCatching {
            val intent = Intent(activity, MessageSyncForegroundService::class.java).apply {
                action = MessageSyncForegroundService.ACTION_START
            }
            ContextCompat.startForegroundService(activity, intent)
        }
        ret.put("started", started.isSuccess)
        if (started.isFailure) {
            started.exceptionOrNull()?.let { ret.put("reason", it.javaClass.simpleName) }
        }
        invoke.resolve(ret)
    }

    /** 应用是否处于前台（有 resumed 的 Activity）；无法判定时保守返回 false，避免触发 FGS 限制崩溃。 */
    private fun isAppInForeground(): Boolean {
        if (activity.isFinishing || activity.isDestroyed) return false
        val am = activity.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return false
        val processInfo = am.runningAppProcesses?.firstOrNull { it.pid == Process.myPid() } ?: return false
        return processInfo.importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
    }

    /** 停止消息同步保活前台服务（退出登录时调用）。 */
    @Command
    @Synchronized
    fun stopMessageKeepAlive(invoke: Invoke) {
        runCatching {
            activity.stopService(Intent(activity, MessageSyncForegroundService::class.java))
        }
        invoke.resolve(JSObject())
    }

    /** 返回前台定位服务最近一次位置或错误。 */
    @Command
    @Synchronized
    fun takeGeolocationSnapshot(invoke: Invoke) {
        val ret = JSObject()
        val payload = latestLocationJson
        if (payload != null) {
            runCatching { ret.put("position", JSObject(payload)) }
        }
        latestLocationError?.let { ret.put("error", it) }
        invoke.resolve(ret)
    }

    /**
     * 从通知点击产生的 Intent 中捕获通知 ID 与动作（K-46）。
     *
     * 通知插件的点击事件载荷里 `notification` 恒为 null（Android 端 `sourceJson` 未落到
     * `NotificationData`），JS 侧拿不到 `extra.roomId`。这里直接读 Activity Intent 上的
     * `NotificationId` / `NotificationUserAction`（主启动 Intent 同样会被冷启动读取），
     * 由前端据通知 ID 反查会话。
     */
    @Synchronized
    private fun captureNotificationTap(intent: Intent?) {
        if (intent == null || intent.action != Intent.ACTION_MAIN) {
            return
        }
        if (intent === lastCapturedIntent) {
            return
        }
        val notificationId = intent.getIntExtra(NOTIFICATION_ID_EXTRA, Int.MIN_VALUE)
        if (notificationId == Int.MIN_VALUE) {
            return
        }
        lastCapturedIntent = intent
        pendingNotificationId = notificationId
        pendingNotificationActionId = intent.getStringExtra(NOTIFICATION_ACTION_EXTRA)
    }

    /** 取走并清空原生侧待处理的系统通知点击事件。 */
    @Command
    fun takeNotificationTap(invoke: Invoke) {
        val ret = JSObject()
        synchronized(this) {
            val notificationId = pendingNotificationId
            if (notificationId != null) {
                ret.put("notificationId", notificationId)
                pendingNotificationActionId?.let { ret.put("actionId", it) }
                pendingNotificationId = null
                pendingNotificationActionId = null
            }
        }
        invoke.resolve(ret)
    }

    @Command
    fun ping(invoke: Invoke) {
        val args = invoke.parseArgs(PingArgs::class.java)

        val ret = JSObject()
        ret.put("value", implementation.pong(args.value ?: "default value :("))
        invoke.resolve(ret)
    }

    /**
     * 用 Android Keystore 中的 AES 密钥加密，返回 base64(iv || ciphertext)。
     *
     * IV 由系统在每次 ENCRYPT_MODE 初始化时随机生成，随密文一起返回，
     * 解密侧据此重建 GCMParameterSpec。
     */
    @Command
    fun keystoreEncrypt(invoke: Invoke) {
        val args = invoke.parseArgs(KeystoreEncryptArgs::class.java)
        val plaintext = args.plaintext
        if (plaintext == null) {
            invoke.reject("plaintext is required")
            return
        }
        try {
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, obtainSecretKey())
            val iv = cipher.iv
            val ciphertext = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
            val combined = ByteArray(iv.size + ciphertext.size)
            System.arraycopy(iv, 0, combined, 0, iv.size)
            System.arraycopy(ciphertext, 0, combined, iv.size, ciphertext.size)

            val ret = JSObject()
            ret.put("payload", Base64.encodeToString(combined, Base64.NO_WRAP))
            invoke.resolve(ret)
        } catch (e: Exception) {
            invoke.reject("android keystore encrypt failed: ${e.message}")
        }
    }

    /** 解密 [keystoreEncrypt] 产出的 base64(iv || ciphertext)，返回明文。 */
    @Command
    fun keystoreDecrypt(invoke: Invoke) {
        val args = invoke.parseArgs(KeystoreDecryptArgs::class.java)
        val payload = args.payload
        if (payload == null) {
            invoke.reject("payload is required")
            return
        }
        try {
            val combined = Base64.decode(payload, Base64.NO_WRAP)
            if (combined.size <= GCM_IV_BYTES) {
                invoke.reject("android keystore payload is too short")
                return
            }
            val iv = combined.copyOfRange(0, GCM_IV_BYTES)
            val ciphertext = combined.copyOfRange(GCM_IV_BYTES, combined.size)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, obtainSecretKey(), GCMParameterSpec(GCM_TAG_BITS, iv))
            val plaintext = cipher.doFinal(ciphertext)

            val ret = JSObject()
            ret.put("payload", String(plaintext, Charsets.UTF_8))
            invoke.resolve(ret)
        } catch (e: Exception) {
            invoke.reject("android keystore decrypt failed: ${e.message}")
        }
    }

    /** 取出（必要时生成）Keystore 中的 AES-256 密钥。 */
    @Synchronized
    private fun obtainSecretKey(): SecretKey {
        val keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
        (keyStore.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }

        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
        generator.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return generator.generateKey()
    }
}
