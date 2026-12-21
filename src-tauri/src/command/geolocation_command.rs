use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeolocationPositionPayload {
    pub latitude: f64,
    pub longitude: f64,
    pub accuracy: f64,
    pub altitude: Option<f64>,
    pub altitude_accuracy: Option<f64>,
    pub heading: Option<f64>,
    pub speed: Option<f64>,
    pub timestamp: f64,
}

/// 原生持续定位的快照：最近一次位置或错误码，二者互斥（拿到位置会清空错误）。
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeolocationWatchSnapshot {
    pub position: Option<GeolocationPositionPayload>,
    pub error: Option<String>,
}

const DEFAULT_TIMEOUT_MS: u64 = 10_000;
const MIN_TIMEOUT_MS: u64 = 1_000;
const MAX_TIMEOUT_MS: u64 = 60_000;
const DEFAULT_AUTH_TIMEOUT_MS: u64 = 60_000;
const MIN_AUTH_TIMEOUT_MS: u64 = 5_000;
const MAX_AUTH_TIMEOUT_MS: u64 = 300_000;

fn resolve_timeout_ms(value: Option<u64>, default: u64, min: u64, max: u64) -> u64 {
    value.unwrap_or(default).clamp(min, max)
}

/// Apple 平台（macOS / iOS）定位：WKWebView 未实现 geolocation 委托，网页
/// `navigator.geolocation` 可能恒返回 PERMISSION_DENIED，改由 CoreLocation 在主线程完成授权与定位。
/// 授权等待与定位获取分开计时，避免系统授权弹窗占用定位超时时间。
/// 其他桌面平台/Android 不使用该命令（前端回退 navigator.geolocation）。
#[tauri::command]
pub async fn get_geolocation_position(
    app: tauri::AppHandle,
    timeout_ms: Option<u64>,
    auth_timeout_ms: Option<u64>,
) -> Result<GeolocationPositionPayload, String> {
    let timeout = resolve_timeout_ms(
        timeout_ms,
        DEFAULT_TIMEOUT_MS,
        MIN_TIMEOUT_MS,
        MAX_TIMEOUT_MS,
    );
    let auth_timeout = resolve_timeout_ms(
        auth_timeout_ms,
        DEFAULT_AUTH_TIMEOUT_MS,
        MIN_AUTH_TIMEOUT_MS,
        MAX_AUTH_TIMEOUT_MS,
    );
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    {
        apple::get_position(
            app,
            std::time::Duration::from_millis(timeout),
            std::time::Duration::from_millis(auth_timeout),
        )
        .await
    }
    #[cfg(not(any(target_os = "macos", target_os = "ios")))]
    {
        let _ = (app, timeout, auth_timeout);
        Err("unsupported".to_string())
    }
}

/// 启动原生持续定位（Apple 长驻 CLLocationManager / Android 前台定位服务）。
///
/// 退后台后 JS 定时器会被系统挂起，由原生侧持续采集位置并缓存快照，
/// 前端按固定间隔轮询 [get_geolocation_watch_snapshot] 后走 Matrix SDK 服务层上报。
#[tauri::command]
pub async fn start_geolocation_watch(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    {
        apple::start_watch(app).await
    }
    #[cfg(target_os = "android")]
    {
        android::start_watch(app).await
    }
    #[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "android")))]
    {
        let _ = app;
        Err("unsupported".to_string())
    }
}

/// 停止原生持续定位并清空快照。
#[tauri::command]
pub async fn stop_geolocation_watch(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    {
        apple::stop_watch(app).await
    }
    #[cfg(target_os = "android")]
    {
        android::stop_watch(app).await
    }
    #[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "android")))]
    {
        let _ = app;
        Err("unsupported".to_string())
    }
}

/// 读取原生持续定位缓存的最新位置或错误快照。
#[tauri::command]
pub async fn get_geolocation_watch_snapshot(
    app: tauri::AppHandle,
) -> Result<GeolocationWatchSnapshot, String> {
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    {
        let _ = app;
        Ok(apple::watch_snapshot())
    }
    #[cfg(target_os = "android")]
    {
        android::watch_snapshot(app).await
    }
    #[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "android")))]
    {
        let _ = app;
        Err("unsupported".to_string())
    }
}

#[cfg(target_os = "android")]
mod android {
    use super::{GeolocationPositionPayload, GeolocationWatchSnapshot};
    use tauri::AppHandle;
    use tauri_plugin_hula::{HulaExt, MobileGeolocationPosition};

    fn to_payload(position: MobileGeolocationPosition) -> GeolocationPositionPayload {
        GeolocationPositionPayload {
            latitude: position.latitude,
            longitude: position.longitude,
            accuracy: position.accuracy,
            altitude: position.altitude,
            altitude_accuracy: position.altitude_accuracy,
            heading: position.heading,
            speed: position.speed,
            timestamp: position.timestamp,
        }
    }

    // 插件命令依赖 Android 主线程回调，切到阻塞线程池等待；不占用 async worker。
    pub(super) async fn start_watch(app: AppHandle) -> Result<(), String> {
        tauri::async_runtime::spawn_blocking(move || app.hula().start_geolocation_updates())
            .await
            .map_err(|err| format!("start_geolocation_watch join error: {err}"))?
            .map_err(|err| err.to_string())
    }

    pub(super) async fn stop_watch(app: AppHandle) -> Result<(), String> {
        tauri::async_runtime::spawn_blocking(move || app.hula().stop_geolocation_updates())
            .await
            .map_err(|err| format!("stop_geolocation_watch join error: {err}"))?
            .map_err(|err| err.to_string())
    }

    pub(super) async fn watch_snapshot(app: AppHandle) -> Result<GeolocationWatchSnapshot, String> {
        let snapshot =
            tauri::async_runtime::spawn_blocking(move || app.hula().take_geolocation_snapshot())
                .await
                .map_err(|err| format!("get_geolocation_watch_snapshot join error: {err}"))?
                .map_err(|err| err.to_string())?;
        Ok(GeolocationWatchSnapshot {
            position: snapshot.position.map(to_payload),
            error: snapshot.error,
        })
    }
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
mod apple {
    use super::{GeolocationPositionPayload, GeolocationWatchSnapshot};
    use objc2::rc::Retained;
    use objc2::runtime::{NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{AnyThread, DefinedClass, define_class, msg_send};
    use objc2_core_location::{
        CLAuthorizationStatus, CLLocation, CLLocationManager, CLLocationManagerDelegate,
        kCLDistanceFilterNone, kCLLocationAccuracyBest,
    };
    use objc2_foundation::{NSArray, NSError};
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{LazyLock, Mutex};
    use std::time::Duration;
    use tauri::AppHandle;
    use tokio::sync::oneshot;

    type PositionResult = Result<GeolocationPositionPayload, String>;
    type AuthorizationResult = Result<(), String>;

    fn position_payload(location: &CLLocation) -> Option<GeolocationPositionPayload> {
        let coordinate = unsafe { location.coordinate() };
        let horizontal_accuracy = unsafe { location.horizontalAccuracy() };
        if !unsafe { coordinate.is_valid() } || horizontal_accuracy < 0.0 {
            // 无效定位（模拟器/无信号）不产出位置
            return None;
        }
        let timestamp = unsafe { location.timestamp() }.timeIntervalSince1970() * 1000.0;
        let altitude = unsafe { location.altitude() };
        let vertical_accuracy = unsafe { location.verticalAccuracy() };
        let speed = unsafe { location.speed() };
        let course = unsafe { location.course() };
        Some(GeolocationPositionPayload {
            latitude: coordinate.latitude,
            longitude: coordinate.longitude,
            accuracy: horizontal_accuracy,
            altitude: (vertical_accuracy >= 0.0).then_some(altitude),
            altitude_accuracy: (vertical_accuracy >= 0.0).then_some(vertical_accuracy),
            heading: (course >= 0.0).then_some(course),
            speed: (speed >= 0.0).then_some(speed),
            timestamp,
        })
    }

    struct DelegateState {
        auth_sender: Mutex<Option<oneshot::Sender<AuthorizationResult>>>,
        position_sender: Mutex<Option<oneshot::Sender<PositionResult>>>,
    }

    define_class! {
        #[unsafe(super(NSObject))]
        #[name = "TjgGeolocationDelegate"]
        #[ivars = DelegateState]
        struct GeolocationDelegate;

        unsafe impl NSObjectProtocol for GeolocationDelegate {}

        unsafe impl CLLocationManagerDelegate for GeolocationDelegate {
            #[unsafe(method(locationManagerDidChangeAuthorization:))]
            unsafe fn did_change_authorization(&self, manager: &CLLocationManager) {
                match unsafe { manager.authorizationStatus() } {
                    CLAuthorizationStatus::AuthorizedWhenInUse
                    | CLAuthorizationStatus::AuthorizedAlways => {
                        self.resolve_authorization(Ok(()));
                        unsafe { manager.startUpdatingLocation() };
                    }
                    CLAuthorizationStatus::Denied | CLAuthorizationStatus::Restricted => {
                        self.fail("permission_denied");
                    }
                    _ => {}
                }
            }

            #[unsafe(method(locationManager:didUpdateLocations:))]
            unsafe fn did_update_locations(
                &self,
                manager: &CLLocationManager,
                locations: &NSArray<CLLocation>,
            ) {
                let Some(location) = locations.lastObject() else {
                    return;
                };
                let Some(payload) = position_payload(&location) else {
                    // 无效定位（模拟器/无信号）继续等待下一次回调，由超时兜底
                    return;
                };
                unsafe { manager.stopUpdatingLocation() };
                self.complete_position(Ok(payload));
            }

            #[unsafe(method(locationManager:didFailWithError:))]
            unsafe fn did_fail(&self, manager: &CLLocationManager, error: &NSError) {
                unsafe { manager.stopUpdatingLocation() };
                let code = match error.code() {
                    1 => "permission_denied",
                    _ => "position_unavailable",
                };
                self.fail(code);
            }
        }
    }

    impl GeolocationDelegate {
        fn new(
            auth_sender: oneshot::Sender<AuthorizationResult>,
            position_sender: oneshot::Sender<PositionResult>,
        ) -> Retained<Self> {
            let this = Self::alloc().set_ivars(DelegateState {
                auth_sender: Mutex::new(Some(auth_sender)),
                position_sender: Mutex::new(Some(position_sender)),
            });
            unsafe { msg_send![super(this), init] }
        }

        fn resolve_authorization(&self, result: AuthorizationResult) {
            let sender = self
                .ivars()
                .auth_sender
                .lock()
                .ok()
                .and_then(|mut guard| guard.take());
            if let Some(tx) = sender {
                let _ = tx.send(result);
            }
        }

        fn complete_position(&self, result: PositionResult) {
            let sender = self
                .ivars()
                .position_sender
                .lock()
                .ok()
                .and_then(|mut guard| guard.take());
            if let Some(tx) = sender {
                let _ = tx.send(result);
            }
        }

        fn fail(&self, code: &str) {
            self.resolve_authorization(Err(code.to_string()));
            self.complete_position(Err(code.to_string()));
        }
    }

    type KeepAlive = (Retained<CLLocationManager>, Retained<GeolocationDelegate>);

    // CoreLocation 对象必须在主线程持有与释放，主线程调度闭包无法跨线程搬运它们，
    // 因此在主线程 TLS 中按请求 id 暂存，完成/超时后再回到主线程清理。
    thread_local! {
        static MAIN_THREAD_HOLDERS: RefCell<HashMap<u64, KeepAlive>> = RefCell::new(HashMap::new());
    }
    static NEXT_REQUEST_ID: AtomicU64 = AtomicU64::new(1);

    fn configure_manager(
        auth_tx: oneshot::Sender<AuthorizationResult>,
        position_tx: oneshot::Sender<PositionResult>,
    ) -> Result<KeepAlive, String> {
        let services_enabled = unsafe { CLLocationManager::locationServicesEnabled_class() };
        if !services_enabled {
            return Err("location_services_disabled".to_string());
        }
        let manager = unsafe { CLLocationManager::new() };
        let delegate = GeolocationDelegate::new(auth_tx, position_tx);
        unsafe {
            manager.setDesiredAccuracy(kCLLocationAccuracyBest);
            manager.setDistanceFilter(kCLDistanceFilterNone);
            manager.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        }
        match unsafe { manager.authorizationStatus() } {
            CLAuthorizationStatus::NotDetermined => unsafe {
                manager.requestWhenInUseAuthorization();
            },
            CLAuthorizationStatus::Denied | CLAuthorizationStatus::Restricted => {
                delegate.fail("permission_denied");
            }
            _ => {
                delegate.resolve_authorization(Ok(()));
                unsafe { manager.startUpdatingLocation() };
            }
        }
        Ok((manager, delegate))
    }

    pub(super) async fn get_position(
        app: AppHandle,
        timeout: Duration,
        auth_timeout: Duration,
    ) -> PositionResult {
        let request_id = NEXT_REQUEST_ID.fetch_add(1, Ordering::Relaxed);
        let (position_tx, position_rx) = oneshot::channel::<PositionResult>();
        let (auth_tx, auth_rx) = oneshot::channel::<AuthorizationResult>();
        let (ready_tx, ready_rx) = oneshot::channel::<Result<(), String>>();
        app.clone()
            .run_on_main_thread(move || {
                let setup = configure_manager(auth_tx, position_tx);
                match setup {
                    Ok(keepalive) => {
                        MAIN_THREAD_HOLDERS.with(|holders| {
                            holders.borrow_mut().insert(request_id, keepalive);
                        });
                        let _ = ready_tx.send(Ok(()));
                    }
                    Err(code) => {
                        let _ = ready_tx.send(Err(code));
                    }
                }
            })
            .map_err(|err| format!("main thread dispatch failed: {err}"))?;

        let result = match ready_rx.await {
            Ok(Ok(())) => match tokio::time::timeout(auth_timeout, auth_rx).await {
                Ok(Ok(Ok(()))) => match tokio::time::timeout(timeout, position_rx).await {
                    Ok(Ok(result)) => result,
                    Ok(Err(_)) => Err("position_unavailable".to_string()),
                    Err(_) => Err("timeout".to_string()),
                },
                Ok(Ok(Err(code))) => Err(code),
                Ok(Err(_)) => Err("position_unavailable".to_string()),
                Err(_) => Err("timeout".to_string()),
            },
            Ok(Err(code)) => Err(code),
            Err(_) => Err("position_unavailable".to_string()),
        };

        let _ = app.run_on_main_thread(move || {
            let removed =
                MAIN_THREAD_HOLDERS.with(|holders| holders.borrow_mut().remove(&request_id));
            if let Some((manager, _delegate)) = removed {
                unsafe {
                    manager.stopUpdatingLocation();
                    manager.setDelegate(None);
                }
            }
        });

        result
    }

    // ==== 持续定位（实时位置共享）：长驻 manager + 快照 ====

    struct WatchState {
        position: Option<GeolocationPositionPayload>,
        error: Option<String>,
    }

    static WATCH_STATE: LazyLock<Mutex<WatchState>> = LazyLock::new(|| {
        Mutex::new(WatchState {
            position: None,
            error: None,
        })
    });

    fn set_watch_error(code: Option<&str>) {
        if let Ok(mut state) = WATCH_STATE.lock() {
            state.error = code.map(str::to_string);
        }
    }

    fn reset_watch_state() {
        if let Ok(mut state) = WATCH_STATE.lock() {
            state.position = None;
            state.error = None;
        }
    }

    fn publish_watch_position(payload: GeolocationPositionPayload) {
        if let Ok(mut state) = WATCH_STATE.lock() {
            state.position = Some(payload);
            state.error = None;
        }
    }

    struct WatchDelegateIvars;

    define_class! {
        #[unsafe(super(NSObject))]
        #[name = "TjgGeolocationWatchDelegate"]
        #[ivars = WatchDelegateIvars]
        struct GeolocationWatchDelegate;

        unsafe impl NSObjectProtocol for GeolocationWatchDelegate {}

        unsafe impl CLLocationManagerDelegate for GeolocationWatchDelegate {
            #[unsafe(method(locationManagerDidChangeAuthorization:))]
            unsafe fn did_change_authorization(&self, manager: &CLLocationManager) {
                match unsafe { manager.authorizationStatus() } {
                    CLAuthorizationStatus::AuthorizedWhenInUse
                    | CLAuthorizationStatus::AuthorizedAlways => {
                        set_watch_error(None);
                        unsafe { manager.startUpdatingLocation() };
                    }
                    CLAuthorizationStatus::Denied | CLAuthorizationStatus::Restricted => {
                        unsafe { manager.stopUpdatingLocation() };
                        set_watch_error(Some("permission_denied"));
                    }
                    _ => {}
                }
            }

            #[unsafe(method(locationManager:didUpdateLocations:))]
            unsafe fn did_update_locations(
                &self,
                _manager: &CLLocationManager,
                locations: &NSArray<CLLocation>,
            ) {
                let Some(location) = locations.lastObject() else {
                    return;
                };
                let Some(payload) = position_payload(&location) else {
                    return;
                };
                publish_watch_position(payload);
            }

            #[unsafe(method(locationManager:didFailWithError:))]
            unsafe fn did_fail(&self, manager: &CLLocationManager, error: &NSError) {
                let code = match error.code() {
                    1 => {
                        unsafe { manager.stopUpdatingLocation() };
                        "permission_denied"
                    }
                    // kCLErrorLocationUnknown 等瞬时失败：保持监听，等待后续回调
                    _ => "position_unavailable",
                };
                set_watch_error(Some(code));
            }
        }
    }

    impl GeolocationWatchDelegate {
        fn new() -> Retained<Self> {
            let this = Self::alloc().set_ivars(WatchDelegateIvars);
            unsafe { msg_send![super(this), init] }
        }
    }

    type WatchKeepAlive = (
        Retained<CLLocationManager>,
        Retained<GeolocationWatchDelegate>,
    );

    // 持续定位 manager 同样只能在主线程持有与释放；实时位置共享期间常驻，
    // 退后台后依靠 location 后台模式继续回调写入 WATCH_STATE。
    thread_local! {
        static MAIN_THREAD_WATCH: RefCell<Option<WatchKeepAlive>> = RefCell::new(None);
    }

    fn clear_watch_on_main_thread() {
        MAIN_THREAD_WATCH.with(|slot| {
            if let Some((manager, _delegate)) = slot.borrow_mut().take() {
                unsafe {
                    manager.stopUpdatingLocation();
                    manager.setDelegate(None);
                }
            }
        });
    }

    fn configure_watch_on_main_thread() {
        clear_watch_on_main_thread();
        reset_watch_state();
        if !unsafe { CLLocationManager::locationServicesEnabled_class() } {
            set_watch_error(Some("location_services_disabled"));
            return;
        }
        let manager = unsafe { CLLocationManager::new() };
        let delegate = GeolocationWatchDelegate::new();
        unsafe {
            manager.setDesiredAccuracy(kCLLocationAccuracyBest);
            manager.setDistanceFilter(kCLDistanceFilterNone);
            manager.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        }
        #[cfg(target_os = "ios")]
        unsafe {
            // 后台持续定位：要求 Info.plist 声明 UIBackgroundModes=location，
            // 关闭系统自动暂停，并展示后台定位指示条（仅 when-in-use 授权时必须开启）。
            manager.setAllowsBackgroundLocationUpdates(true);
            manager.setPausesLocationUpdatesAutomatically(false);
            manager.setShowsBackgroundLocationIndicator(true);
        }
        match unsafe { manager.authorizationStatus() } {
            CLAuthorizationStatus::NotDetermined => unsafe {
                manager.requestWhenInUseAuthorization();
            },
            CLAuthorizationStatus::Denied | CLAuthorizationStatus::Restricted => {
                set_watch_error(Some("permission_denied"));
            }
            _ => unsafe {
                manager.startUpdatingLocation();
            },
        }
        MAIN_THREAD_WATCH.with(|slot| {
            *slot.borrow_mut() = Some((manager, delegate));
        });
    }

    pub(super) async fn start_watch(app: AppHandle) -> Result<(), String> {
        let (ready_tx, ready_rx) = oneshot::channel::<()>();
        app.run_on_main_thread(move || {
            configure_watch_on_main_thread();
            let _ = ready_tx.send(());
        })
        .map_err(|err| format!("main thread dispatch failed: {err}"))?;
        let _ = ready_rx.await;
        Ok(())
    }

    pub(super) async fn stop_watch(app: AppHandle) -> Result<(), String> {
        let (ready_tx, ready_rx) = oneshot::channel::<()>();
        app.run_on_main_thread(move || {
            clear_watch_on_main_thread();
            reset_watch_state();
            let _ = ready_tx.send(());
        })
        .map_err(|err| format!("main thread dispatch failed: {err}"))?;
        let _ = ready_rx.await;
        Ok(())
    }

    pub(super) fn watch_snapshot() -> GeolocationWatchSnapshot {
        WATCH_STATE
            .lock()
            .map(|state| GeolocationWatchSnapshot {
                position: state.position.clone(),
                error: state.error.clone(),
            })
            .unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn geolocation_timeouts_resolve_independently() {
        assert_eq!(
            resolve_timeout_ms(None, DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS),
            10_000
        );
        assert_eq!(
            resolve_timeout_ms(
                None,
                DEFAULT_AUTH_TIMEOUT_MS,
                MIN_AUTH_TIMEOUT_MS,
                MAX_AUTH_TIMEOUT_MS
            ),
            60_000
        );
        assert_eq!(
            resolve_timeout_ms(
                Some(8_000),
                DEFAULT_TIMEOUT_MS,
                MIN_TIMEOUT_MS,
                MAX_TIMEOUT_MS
            ),
            8_000
        );
        assert_eq!(
            resolve_timeout_ms(
                Some(120_000),
                DEFAULT_AUTH_TIMEOUT_MS,
                MIN_AUTH_TIMEOUT_MS,
                MAX_AUTH_TIMEOUT_MS
            ),
            120_000
        );
        assert_eq!(
            resolve_timeout_ms(Some(1), DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS),
            1_000
        );
        assert_eq!(
            resolve_timeout_ms(
                Some(999_999),
                DEFAULT_AUTH_TIMEOUT_MS,
                MIN_AUTH_TIMEOUT_MS,
                MAX_AUTH_TIMEOUT_MS
            ),
            300_000
        );
    }

    #[test]
    fn geolocation_watch_snapshot_defaults_to_empty() {
        let snapshot = GeolocationWatchSnapshot::default();
        assert!(snapshot.position.is_none());
        assert!(snapshot.error.is_none());
    }
}
