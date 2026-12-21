package com.plugin.hula

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject

/**
 * 实时位置共享期间的前台定位服务。
 *
 * 退到后台后 WebView 的 JS 定时器与 navigator.geolocation 会被系统挂起，
 * 因此由原生前台服务按固定间隔持续采集位置，并通过本地广播交给插件缓存，
 * 前端轮询插件快照后仍走 Matrix SDK 服务层上报（原生侧不直接访问 Matrix API）。
 */
class LocationForegroundService : Service() {
    companion object {
        const val ACTION_START = "com.plugin.hula.action.START_LOCATION"
        const val ACTION_STOP = "com.plugin.hula.action.STOP_LOCATION"
        const val ACTION_LOCATION_UPDATE = "com.plugin.hula.action.LOCATION_UPDATE"
        const val ACTION_LOCATION_ERROR = "com.plugin.hula.action.LOCATION_ERROR"
        const val EXTRA_PAYLOAD = "payload"
        const val EXTRA_ERROR = "error"

        private const val CHANNEL_ID = "hula_location_sharing"
        private const val NOTIFICATION_ID = 10086
        private const val UPDATE_INTERVAL_MS = 5000L
        private const val UPDATE_MIN_DISTANCE_M = 0f
    }

    private var locationManager: LocationManager? = null
    private var locationListener: LocationListener? = null
    private var running = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopLocationUpdates()
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }
        ensureNotificationChannel()
        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("正在共享实时位置")
            .setContentText("位置将持续更新，直到你结束实时位置共享")
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .build()
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        } catch (e: Exception) {
            // Android 14+ 缺少定位权限或前台服务类型不匹配时会抛 SecurityException
            broadcastError("permission_denied")
            stopSelf()
            return START_NOT_STICKY
        }
        startLocationUpdates()
        // 隐私优先：用户结束共享后不应被系统自动重启继续定位
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        stopLocationUpdates()
        super.onDestroy()
    }

    private fun startLocationUpdates() {
        if (running) return
        if (!hasLocationPermission()) {
            broadcastError("permission_denied")
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return
        }
        val manager = getSystemService(Context.LOCATION_SERVICE) as? LocationManager
        if (manager == null) {
            broadcastError("location_services_disabled")
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return
        }
        val providers = manager.getProviders(true)
        val provider = when {
            providers.contains(LocationManager.GPS_PROVIDER) -> LocationManager.GPS_PROVIDER
            providers.contains(LocationManager.NETWORK_PROVIDER) -> LocationManager.NETWORK_PROVIDER
            else -> null
        }
        if (provider == null) {
            broadcastError("location_services_disabled")
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return
        }
        val listener = LocationListener { location -> broadcastLocation(location) }
        try {
            // 先用最近一次已知位置，避免等待首个定位回调
            manager.getLastKnownLocation(provider)?.let { broadcastLocation(it) }
            manager.requestLocationUpdates(
                provider,
                UPDATE_INTERVAL_MS,
                UPDATE_MIN_DISTANCE_M,
                listener,
                Looper.getMainLooper()
            )
        } catch (e: SecurityException) {
            broadcastError("permission_denied")
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return
        } catch (e: Exception) {
            broadcastError("position_unavailable")
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return
        }
        locationManager = manager
        locationListener = listener
        running = true
    }

    private fun stopLocationUpdates() {
        val listener = locationListener
        if (listener != null) {
            runCatching { locationManager?.removeUpdates(listener) }
        }
        locationListener = null
        locationManager = null
        running = false
    }

    private fun hasLocationPermission(): Boolean {
        val fine = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.ACCESS_FINE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED
        val coarse = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.ACCESS_COARSE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED
        return fine || coarse
    }

    private fun ensureNotificationChannel() {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "实时位置共享",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "共享实时位置时保持定位更新"
            setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
    }

    private fun broadcastLocation(location: Location) {
        val payload = JSONObject().apply {
            put("latitude", location.latitude)
            put("longitude", location.longitude)
            put("accuracy", if (location.hasAccuracy()) location.accuracy.toDouble() else 0.0)
            put("altitude", if (location.hasAltitude()) location.altitude else JSONObject.NULL)
            put("altitudeAccuracy", JSONObject.NULL)
            put("heading", if (location.hasBearing()) location.bearing.toDouble() else JSONObject.NULL)
            put("speed", if (location.hasSpeed()) location.speed.toDouble() else JSONObject.NULL)
            put("timestamp", location.time.toDouble())
        }
        val intent = Intent(ACTION_LOCATION_UPDATE).apply {
            setPackage(packageName)
            putExtra(EXTRA_PAYLOAD, payload.toString())
        }
        sendBroadcast(intent)
    }

    private fun broadcastError(code: String) {
        val intent = Intent(ACTION_LOCATION_ERROR).apply {
            setPackage(packageName)
            putExtra(EXTRA_ERROR, code)
        }
        sendBroadcast(intent)
    }
}
