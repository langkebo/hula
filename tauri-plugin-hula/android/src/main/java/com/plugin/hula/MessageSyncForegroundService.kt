package com.plugin.hula

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat

/**
 * 登录期间的消息同步保活前台服务。
 *
 * Android 会把退到后台的应用降级（App Standby / Doze / 冻结进程），
 * WebView 里的 Matrix Sliding Sync 长轮询与重连定时器随之停摆，导致后台收不到新消息，
 * 也就不会触发前端基于同步事件派发的系统通知。
 *
 * 该服务只做「进程保活 + 常驻低优先级通知」，不访问 Matrix 协议：
 * 所有同步、解密、通知判定仍在前端 SDK 服务层完成。登录进入主界面时启动，退出登录时停止。
 */
class MessageSyncForegroundService : Service() {
    companion object {
        const val ACTION_START = "com.plugin.hula.action.START_MESSAGE_SYNC"
        const val ACTION_STOP = "com.plugin.hula.action.STOP_MESSAGE_SYNC"

        private const val CHANNEL_ID = "hula_message_sync"
        private const val FALLBACK_CHANNEL_ID = "hula_message_sync_fallback"
        private const val NOTIFICATION_ID = 10087
    }

    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            releaseWakeLock()
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }

        // D-01：startForeground 必须紧跟命令入口执行。系统对 startForegroundService 有
        // 5~10 秒超时约束，channel 创建或通知构建若抛异常/耗时，服务会在进入前台前被销毁并
        // 以 ForegroundServiceDidNotStartInTimeException 崩溃。通知构建整体降级兜底，绝不阻塞 startForeground。
        runCatching { ensureNotificationChannel(CHANNEL_ID, "消息同步", "登录期间在后台保持消息同步") }
        var foregroundStarted = startForegroundSafely(buildNotificationSafely(CHANNEL_ID))

        if (!foregroundStarted) {
            // OEM（部分 MIUI/Android 定制系统）可能对首个渠道或常驻通知样式校验失败；
            // 建立独立兜底渠道并用最小通知重试一次，避免首次 startForeground 失败导致进程被系统销毁。
            runCatching {
                ensureNotificationChannel(FALLBACK_CHANNEL_ID, "后台运行", "保持后台任务运行")
            }
            foregroundStarted = startForegroundSafely(buildMinimalNotification(FALLBACK_CHANNEL_ID))
        }

        if (!foregroundStarted) {
            // 应用不在前台等系统限制下 startForeground 会抛异常
            //（如 ForegroundServiceStartNotAllowedException）；无法进入前台时停止服务释放唤醒锁，
            // 由前端在回到前台后重新启动。
            releaseWakeLock()
            stopSelf()
            return START_NOT_STICKY
        }

        // 熄屏后 CPU 会进入休眠，WebView 的同步长轮询与重连定时器随之停摆；
        // 持有一个 PARTIAL_WAKE_LOCK 让同步在后台/熄屏期间继续运行，停止保活时释放。
        acquireWakeLock()

        // 系统回收进程后尝试恢复保活；若用户已退出登录，前端会在启动后调用停止命令清理。
        return START_STICKY
    }

    override fun onDestroy() {
        releaseWakeLock()
        super.onDestroy()
    }

    private fun acquireWakeLock() {
        if (wakeLock?.isHeld == true) return
        val powerManager = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
        try {
            wakeLock = powerManager.newWakeLock(
                PowerManager.PARTIAL_WAKE_LOCK,
                "hula:messageSync"
            ).apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (e: SecurityException) {
            wakeLock = null
        }
    }

    private fun releaseWakeLock() {
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: RuntimeException) {
        } finally {
            wakeLock = null
        }
    }

    private fun startForegroundSafely(notification: android.app.Notification): Boolean {
        return runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        }.isSuccess
    }

    private fun ensureNotificationChannel(channelId: String, name: String, description: String) {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        if (manager.getNotificationChannel(channelId) != null) return
        val channel = NotificationChannel(
            channelId,
            name,
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            this.description = description
            setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
    }

    /** 构建常驻通知；任何异常降级到最小可用通知，保证 startForeground 能拿到合法 Notification。 */
    private fun buildNotificationSafely(channelId: String): android.app.Notification {
        return runCatching {
            NotificationCompat.Builder(this, channelId)
                .setContentTitle("天机阁正在运行")
                .setContentText("保持后台消息同步，及时接收新消息")
                .setSmallIcon(android.R.drawable.ic_dialog_email)
                .setOngoing(true)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setContentIntent(buildLaunchIntent())
                .build()
        }.getOrElse {
            buildMinimalNotification(channelId)
        }
    }

    private fun buildMinimalNotification(channelId: String): android.app.Notification {
        return NotificationCompat.Builder(this, channelId)
            .setContentTitle("天机阁正在运行")
            .setSmallIcon(android.R.drawable.ic_dialog_email)
            .setOngoing(true)
            .build()
    }

    private fun buildLaunchIntent(): PendingIntent? {
        val launchIntent = packageManager.getLaunchIntentForPackage(packageName) ?: return null
        launchIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        return PendingIntent.getActivity(this, 0, launchIntent, flags)
    }
}
