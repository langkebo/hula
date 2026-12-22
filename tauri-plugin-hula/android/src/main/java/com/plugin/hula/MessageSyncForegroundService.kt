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

        ensureNotificationChannel()
        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("天机阁正在运行")
            .setContentText("保持后台消息同步，及时接收新消息")
            .setSmallIcon(android.R.drawable.ic_dialog_email)
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(buildLaunchIntent())
            .build()

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        } catch (e: Exception) {
            // Android 14+ 前台服务类型声明缺失或系统限制时会抛 SecurityException，
            // 保活失败不应导致应用崩溃，WebView 本身仍在运行。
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

    private fun ensureNotificationChannel() {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "消息同步",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "登录期间在后台保持消息同步"
            setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
    }

    private fun buildLaunchIntent(): PendingIntent? {
        val launchIntent = packageManager.getLaunchIntentForPackage(packageName) ?: return null
        launchIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        return PendingIntent.getActivity(this, 0, launchIntent, flags)
    }
}
