// 桌面端依赖
#[cfg(desktop)]
mod desktops;
use crate::common::files_meta::get_files_meta;
use crate::common::init::CustomInit;
#[cfg(desktop)]
use common_cmd::audio;
#[cfg(desktop)]
use common_cmd::default_window_icon;
#[cfg(target_os = "windows")]
use common_cmd::get_windows_scale_info;
#[cfg(target_os = "macos")]
use common_cmd::hide_title_bar_buttons;
#[cfg(desktop)]
use common_cmd::screenshot;
#[cfg(desktop)]
use common_cmd::set_height;
#[cfg(target_os = "macos")]
use common_cmd::set_macos_traffic_lights_spacing;
#[cfg(target_os = "macos")]
use common_cmd::set_window_level_above_menubar;
#[cfg(target_os = "macos")]
use common_cmd::set_window_movable;
#[cfg(target_os = "macos")]
use common_cmd::show_title_bar_buttons;
#[cfg(target_os = "macos")]
use desktops::app_event;
#[cfg(desktop)]
use desktops::common_cmd;
#[cfg(desktop)]
use desktops::directory_scanner;
#[cfg(desktop)]
use desktops::init;
#[cfg(desktop)]
use desktops::tray;
#[cfg(desktop)]
use desktops::tray::update_tray_menu_labels;
#[cfg(desktop)]
use desktops::video_thumbnail::get_video_thumbnail;
#[cfg(desktop)]
use desktops::window_payload::get_window_payload;
#[cfg(desktop)]
use desktops::window_payload::push_window_payload;
#[cfg(desktop)]
use directory_scanner::cancel_directory_scan;
#[cfg(desktop)]
use directory_scanner::get_directory_usage_info_with_progress;
#[cfg(desktop)]
use init::DesktopCustomInit;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use std::time::Instant;
use tauri_plugin_fs::FsExt;
pub mod command;
pub mod common;
pub mod configuration;
pub mod error;
pub mod pojo;
pub mod repository;
pub mod service;
pub mod timeout_config;
pub mod utils;
mod vo;
#[cfg(target_os = "ios")]
mod webview_helper;

use crate::command::app_state_command::is_app_state_ready;
use crate::command::config_command::get_config;
#[cfg(any(target_os = "macos", target_os = "ios"))]
use crate::command::geolocation_command::get_geolocation_position;
#[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
use crate::command::geolocation_command::{
    get_geolocation_watch_snapshot, start_geolocation_watch, stop_geolocation_watch,
};
use crate::command::room_member_command::cursor_page_room_members;
use crate::command::room_member_command::update_my_room_info;
use crate::command::secure_storage::check_secure_storage_available;
use crate::command::secure_storage::delete_secret;
use crate::command::secure_storage::get_secret;
use crate::command::secure_storage::session_secret_decrypt;
use crate::command::secure_storage::session_secret_encrypt;
use crate::command::secure_storage::set_secret;
use crate::command::setting_command::get_settings;
use crate::command::setting_command::update_settings;
use crate::command::user_command::remove_tokens;
use crate::configuration::Settings;
use crate::configuration::get_configuration;
use crate::error::CommonError;
use sea_orm::DatabaseConnection;
use serde::Deserialize;
use serde::Serialize;

// 移动端依赖
#[cfg(mobile)]
mod mobiles;
#[cfg(target_os = "ios")]
use mobiles::ios::badge::request_ios_badge_authorization;
#[cfg(target_os = "ios")]
use mobiles::ios::badge::set_ios_badge;
#[cfg(target_os = "ios")]
use mobiles::ios::trigger_haptic_feedback;
#[cfg(mobile)]
use mobiles::splash;

#[derive(Debug)]
pub struct AppData {
    db_conn: Arc<RwLock<DatabaseConnection>>,
    user_info: Arc<Mutex<UserInfo>>,
    pub config: Arc<RwLock<Settings>>,
    frontend_task: Mutex<bool>,
    backend_task: Mutex<bool>,
    pub write_lock: Arc<Mutex<()>>,
    pub stream_tasks: Arc<Mutex<std::collections::HashMap<String, tokio::task::JoinHandle<()>>>>,
}

pub(crate) static APP_STATE_READY: AtomicBool = AtomicBool::new(false);

pub fn get_secure_storage_service_name() -> String {
    if let Ok(profile_dir) = std::env::var("TJG_PROFILE_DIR")
        && !profile_dir.is_empty()
    {
        use std::collections::hash_map::DefaultHasher;
        use std::hash::{Hash, Hasher};
        let mut hasher = DefaultHasher::new();
        profile_dir.hash(&mut hasher);
        let hash = hasher.finish();
        return format!("hula-secure-storage-{:08x}", hash);
    }
    "hula-secure-storage".to_string()
}

use crate::command::chat_history_command::query_chat_history;
use crate::command::contact_command::list_contacts_command;
use crate::command::database_command::{migrate_user_database, switch_user_database};
use crate::command::file_manager_command::debug_message_stats;
use crate::command::file_manager_command::get_navigation_items;
use crate::command::file_manager_command::query_files;
use crate::command::message_command::delete_message;
use crate::command::message_command::delete_messages;
use crate::command::message_command::delete_room_messages;
use crate::command::message_command::page_msg;
use crate::command::message_command::save_msg;
use crate::command::message_command::send_msg;
use crate::command::message_command::update_message_recall_status;
use crate::command::message_mark_command::save_message_mark;
use crate::command::oauth_command::OauthServerState;
use crate::command::oauth_command::start_oauth_server;

use tauri::AppHandle;
use tauri::Emitter;
#[cfg(desktop)]
use tauri::Listener;
use tauri::Manager;
use tokio::sync::Mutex;
use tokio::sync::RwLock;

pub fn run() {
    #[cfg(desktop)]
    {
        if let Err(e) = setup_desktop() {
            tracing::error!("Failed to setup desktop application: {}", e);
            std::process::exit(1);
        }
    }
    #[cfg(mobile)]
    {
        setup_mobile();
    }
}

#[cfg(desktop)]
fn setup_desktop() -> Result<(), CommonError> {
    // 创建一个缓存实例
    // let cache: Cache<String, String> = Cache::builder()
    //     // Time to idle (TTI):  30 minutes
    //     .time_to_idle(Duration::from_secs(30 * 60))
    //     // Create the cache.
    //     .build();
    tauri::Builder::default()
        .init_plugin()
        .init_webwindow_event()
        .init_window_event()
        .setup(move |app| {
            common_setup(app.handle().clone())?;
            Ok(())
        })
        .invoke_handler(get_invoke_handlers())
        .on_webview_event(move |webview_label, event| {
            tracing::debug!(
                "[LIFECYCLE] WebView event for {:?}: {:?}",
                webview_label,
                event
            );
        })
        .build(tauri::generate_context!())
        .map_err(|e| {
            CommonError::RequestError(format!("Failed to build tauri application: {}", e))
        })?
        .run(|app_handle, event| {
            match &event {
                tauri::RunEvent::WebviewEvent { label, event, .. } => {
                    tracing::debug!("[LIFECYCLE] WebView event for {}: {:?}", label, event);
                }
                tauri::RunEvent::Resumed => {
                    tracing::info!("[LIFECYCLE] System resumed from sleep, notifying frontend");
                    if let Err(e) = app_handle.emit("system-resumed", ()) {
                        tracing::warn!("Failed to emit system-resumed event: {}", e);
                    }
                }
                tauri::RunEvent::Exit => {
                    tracing::info!("[LIFECYCLE] Application exiting, cleaning up");
                }
                _ => {}
            }

            #[cfg(target_os = "macos")]
            app_event::handle_app_event(app_handle, event);
        });
    Ok(())
}

// 异步初始化应用数据
async fn initialize_app_data(
    app_handle: tauri::AppHandle,
) -> Result<
    (
        Arc<RwLock<DatabaseConnection>>,
        Arc<Mutex<UserInfo>>,
        Arc<RwLock<Settings>>,
    ),
    CommonError,
> {
    use tracing::info;

    let init_started_at = Instant::now();

    // 加载配置
    let config_started_at = Instant::now();
    let configuration = Arc::new(RwLock::new(
        get_configuration(&app_handle)
            .map_err(|e| anyhow::anyhow!("Failed to load configuration: {}", e))?,
    ));
    info!(
        "Startup stage completed: configuration loaded in {} ms",
        config_started_at.elapsed().as_millis()
    );

    // K-48：冷启动按活跃用户标记打开对应的用户库。
    // 否则只能打开默认库 `db.sqlite`，其残留的历史账号 token 会在门禁阶段
    // 被 native `get_user_tokens` 返回，与 localStorage 中的当前账号不一致。
    let active_uid = crate::configuration::read_active_user_uid(&app_handle);
    if let Some(uid) = active_uid.as_deref() {
        info!("[SESSION] Active user marker resolved: {}", uid);
    } else {
        info!("[SESSION] No active user marker, falling back to default database");
    }

    // 初始化数据库连接
    let db_started_at = Instant::now();
    let db: Arc<RwLock<DatabaseConnection>> = Arc::new(RwLock::new(
        configuration
            .read()
            .await
            .database
            .connection_string(&app_handle, active_uid.as_deref())
            .await?,
    ));
    info!(
        "Startup stage completed: database connected in {} ms",
        db_started_at.elapsed().as_millis()
    );

    // 数据库迁移（C-02：有待执行迁移时先做快照，迁移失败中止启动）
    let migration_started_at = Instant::now();
    let db_path = configuration
        .read()
        .await
        .database
        .database_path(&app_handle, active_uid.as_deref())?;
    let migration_snapshot = run_database_migrations(&*db.read().await, &db_path).await?;
    if let Some(snapshot) = migration_snapshot {
        info!(
            "Startup stage completed: database migration in {} ms (pre-migration snapshot: {:?})",
            migration_started_at.elapsed().as_millis(),
            snapshot
        );
    } else {
        info!(
            "Startup stage completed: database migration in {} ms (no pending migrations)",
            migration_started_at.elapsed().as_millis()
        );
    }

    let profile_name = std::env::var("TJG_PROFILE_DIR").unwrap_or_default();

    // D2-R：把上次登录用户回填到内存态。
    //
    // 历史缺陷：这里恒用 `Default::default()`（空），而 `get_user_tokens` 命令只读内存，
    // 于是**冷启动后原生路径永远「无会话」**——设备实测 `invoke('get_user_tokens')`
    // 返回 `{uid:null, token:""}`，虽然 secure_store（Android Keystore）读写都正常。
    // 前端只能靠 `tjg:session:web-fallback=1` 的 localStorage 兜底才不丢登录态。
    let mut initial_user = UserInfo {
        token: String::new(),
        refresh_token: String::new(),
        uid: String::new(),
        profile_name,
    };
    {
        let conn = db.read().await;
        if let Some(uid) = active_uid.as_deref() {
            // 有活跃用户标记时只读该用户自己库中的凭证：
            // 未解锁导致 token 无法解密时保持 uid、凭证为空，绝不回退默认库里的旧账号。
            initial_user.uid = uid.to_string();
            match crate::service::user_service::UserService::get_tokens(&*conn, uid).await {
                Ok(Some((token, refresh_token))) if !token.is_empty() => {
                    info!(
                        "[SESSION] Restored persisted session for active user {}",
                        uid
                    );
                    initial_user.token = token;
                    initial_user.refresh_token = refresh_token;
                }
                Ok(_) => info!(
                    "[SESSION] No decryptable persisted token for active user {}, waiting for unlock",
                    uid
                ),
                Err(e) => tracing::warn!(
                    "[SESSION] Failed to restore persisted session for active user {}: {}",
                    uid,
                    e
                ),
            }
        } else {
            match crate::repository::im_user_repository::get_last_active_user_tokens(&*conn).await {
                Ok(Some((uid, token, refresh_token))) => {
                    info!("[SESSION] Restored persisted session for {}", uid);
                    initial_user.uid = uid;
                    initial_user.token = token;
                    initial_user.refresh_token = refresh_token;
                }
                Ok(None) => info!("[SESSION] No persisted session found"),
                Err(e) => tracing::warn!("[SESSION] Failed to restore persisted session: {}", e),
            }
        }
    }
    let user_info = Arc::new(Mutex::new(initial_user));

    info!(
        "Startup stage completed: app data initialization finished in {} ms",
        init_started_at.elapsed().as_millis()
    );

    Ok((db, user_info, configuration))
}

/// 执行数据库迁移（C-02）。
///
/// 存在待执行迁移时，先落一份迁移前快照，再执行迁移；迁移失败返回错误并中止启动，
/// 避免应用带着半迁移的数据库继续运行。成功时返回快照路径（无待执行迁移则为 `None`）。
async fn run_database_migrations(
    db: &DatabaseConnection,
    db_path: &std::path::Path,
) -> Result<Option<std::path::PathBuf>, CommonError> {
    use migration::Migrator;
    use migration::MigratorTrait;

    let pending_migrations = Migrator::get_pending_migrations(db)
        .await
        .map_err(|e| anyhow::anyhow!("Failed to inspect pending database migrations: {}", e))?;

    let snapshot = if pending_migrations.is_empty() {
        None
    } else {
        let snapshot = crate::configuration::create_pre_migration_snapshot(db, db_path).await?;
        tracing::info!(
            "Database migration: {} pending migration(s), pre-migration snapshot at {:?}",
            pending_migrations.len(),
            snapshot
        );
        Some(snapshot)
    };

    Migrator::up(db, None).await.map_err(|e| {
        let hint = snapshot
            .as_ref()
            .map(|path| format!("; pre-migration snapshot kept at {:?}", path))
            .unwrap_or_default();
        anyhow::anyhow!(
            "Database migration failed: {}{}. Startup aborted to avoid running on a partially migrated database.",
            e,
            hint
        )
    })?;

    Ok(snapshot)
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct UserInfo {
    pub token: String,
    pub refresh_token: String,
    pub uid: String,
    pub profile_name: String,
}

pub async fn build_request_client() -> Result<reqwest::Client, CommonError> {
    let client = reqwest::Client::builder()
        .build()
        .map_err(|e| anyhow::anyhow!("Reqwest client error: {}", e))?;
    Ok(client)
}

#[allow(dead_code)]
/// 处理退出登录时的窗口管理逻辑
///
/// 该函数会：
/// - 关闭除 login/tray 外的大部分窗口
/// - 隐藏但保留 capture/checkupdate 窗口
/// - 优雅地处理窗口关闭过程中的错误
#[cfg(desktop)]
pub async fn handle_logout_windows(app_handle: &tauri::AppHandle) {
    tracing::info!("[LOGOUT] Starting to close windows and preserve capture/checkupdate windows");

    let all_windows = app_handle.webview_windows();
    tracing::info!("[LOGOUT] Found {} windows", all_windows.len());

    // 收集需要关闭的窗口和需要隐藏的窗口
    let mut windows_to_close = Vec::new();
    let mut windows_to_hide = Vec::new();

    for (label, window) in all_windows {
        match label.as_str() {
            // 这些窗口完全不处理
            "login" | "tray" => {
                tracing::info!("[LOGOUT] Skipping window: {}", label);
            }
            // 这些窗口只隐藏，不销毁
            "capture" | "checkupdate" => {
                tracing::info!("[LOGOUT] Marking window for preservation: {}", label);
                windows_to_hide.push((label, window));
            }
            // 其他窗口需要关闭
            _ => {
                tracing::info!("[LOGOUT] Marking window for closure: {}", label);
                windows_to_close.push((label, window));
            }
        }
    }

    // 先隐藏需要保持的窗口
    for (label, window) in windows_to_hide {
        tracing::info!("[LOGOUT] Hiding window (preserving): {}", label);
        if let Err(e) = window.hide() {
            tracing::warn!("[LOGOUT] Failed to hide window {}: {}", label, e);
        }
    }

    // 逐个关闭窗口，添加小延迟以避免并发关闭导致的错误
    for (label, window) in windows_to_close {
        tracing::info!("[LOGOUT] Closing window: {}", label);

        // 先隐藏窗口，减少用户感知的延迟
        let _ = window.hide();

        // 添加小延迟，让窗口有时间处理正在进行的操作
        // tokio::time::sleep(tokio::time::Duration::from_millis(200)).await;

        match window.destroy() {
            Ok(_) => {
                tracing::info!("[LOGOUT] Successfully closed window: {}", label);
            }
            Err(error) => {
                // 检查窗口是否还存在
                if app_handle.get_webview_window(&label).is_none() {
                    tracing::info!(
                        "[LOGOUT] Window {} no longer exists, skipping closure",
                        label
                    );
                } else {
                    tracing::warn!(
                        "[LOGOUT] Warning when closing window {}: {} (this is usually normal)",
                        label,
                        error
                    );
                }
            }
        }
    }

    tracing::info!(
        "[LOGOUT] Logout completed - windows closed and capture/checkupdate windows preserved"
    );
}

// 设置登出事件监听器
#[cfg(desktop)]
fn setup_logout_listener(app_handle: tauri::AppHandle) {
    let app_handle_clone = app_handle.clone();
    app_handle.listen("logout", move |_event| {
        let app_handle = app_handle_clone.clone();
        tauri::async_runtime::spawn(async move {
            handle_logout_windows(&app_handle).await;
        });
    });
}

#[cfg(mobile)]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
fn setup_mobile() {
    // 初始化 rustls 加密提供者（ring）
    // F-5：启动期关键初始化，失败即 panic 是 by-design（无加密提供者则所有 TLS 均不可用，
    // 应用无法正常工作）。此处保留 expect 并给出明确错误信息，而非静默降级。
    rustls::crypto::ring::default_provider()
        .install_default()
        .expect("Failed to install rustls crypto provider");

    // 注意：Android 端的原生 splash 已改为 no-op（Tauri 2.x 不初始化
    // ndk_context，且应用层无法访问 run_on_android_context / RuntimeHandle），
    // 因此 splash::show() 在 Android 上不会触发任何 JNI 调用，App 可正常启动。

    // 创建一个缓存实例
    // let cache: Cache<String, String> = Cache::builder()
    //     // Time to idle (TTI):  30 minutes
    //     .time_to_idle(Duration::from_secs(30 * 60))
    //     // Create the cache.
    //     .build();

    let builder = tauri::Builder::default().init_plugin();
    // D-36：iOS WebContent 被 JSC/WebKit 终止（如 PAC_EXCEPTION）时显式记录并重载，
    // 避免仅依赖 Wry 默认处理而丢失诊断信息；根因在 WebKit 引擎层，此处为应用侧恢复兜底。
    #[cfg(target_os = "ios")]
    let builder = builder.on_web_content_process_terminate(|webview| {
        use std::sync::atomic::{AtomicU32, Ordering as AtomicOrdering};
        static TERMINATION_COUNT: AtomicU32 = AtomicU32::new(0);
        let count = TERMINATION_COUNT
            .fetch_add(1, AtomicOrdering::SeqCst)
            .saturating_add(1);
        tracing::error!(
            "[D-36] iOS WebContent process terminated (count={}), reloading webview={}",
            count,
            webview.label()
        );
        if let Err(e) = webview.reload() {
            tracing::error!(
                "[D-36] Failed to reload after WebContent termination: {}",
                e
            );
        }
    });

    let app = match builder
        .setup(move |app| {
            let app_handle = app.handle().clone();
            // Android 上为 no-op（见上方说明），iOS 调用原生 C 函数，桌面无操作
            splash::show();
            #[cfg(target_os = "ios")]
            {
                if let Some(webview_window) = app_handle.get_webview_window("mobile-home") {
                    webview_helper::initialize_keyboard_adjustment(&webview_window);
                } else {
                    tracing::warn!("Mobile home webview window not found during setup");
                }
            }
            common_setup(app_handle)?;
            tracing::info!("Mobile application setup completed successfully");
            Ok(())
        })
        .invoke_handler(get_invoke_handlers())
        .build(tauri::generate_context!())
    {
        Ok(app) => app,
        Err(e) => {
            tracing::log::error!("Failed to run mobile application: {}", e);
            std::process::exit(1);
        }
    };

    // 移动端冷启动阶段（Activity 初始切换）tao 会误发一次 WindowEvent::Suspended，
    // 之后既没有 Resumed 也没有真正的后台停留；若直接转发 system-backgrounded，
    // 前端会把整个前台会话误判为后台（应用内提示条 G4 永不出现、L-01 前台抑制失效）。
    // 启动 5 秒内的 Suspended 视为冷启动噪声忽略；真实退后台发生在启动完成之后。
    let mobile_started_at = std::time::Instant::now();
    app.run(move |app_handle, event| {
        // 移动端（Android/iOS）tao 的 Resume 在 tauri-runtime-wry 中映射为
        // RunEvent::WindowEvent(WindowEvent::Resumed)，而不是桌面端的 RunEvent::Resumed；
        // 两者都接住并转发 system-resumed，否则前端（权限状态刷新、Matrix 重连等）
        // 收不到恢复事件，只能重启页面才能刷新状态。
        let resumed = matches!(
            event,
            tauri::RunEvent::Resumed
                | tauri::RunEvent::WindowEvent {
                    event: tauri::WindowEvent::Resumed,
                    ..
                }
        );
        if resumed {
            tracing::info!("[LIFECYCLE] System resumed from background, notifying frontend");
            if let Err(e) = app_handle.emit("system-resumed", ()) {
                tracing::warn!("Failed to emit system-resumed event: {}", e);
            }
            return;
        }

        // Android onPause / iOS 退后台在 tao 中映射为 WindowEvent::Suspended。
        // 前端据此判定应用已不在前台：不再抑制系统通知，后台普通消息也会提醒。
        let backgrounded = matches!(
            event,
            tauri::RunEvent::WindowEvent {
                event: tauri::WindowEvent::Suspended,
                ..
            }
        );
        if backgrounded {
            if mobile_started_at.elapsed() < std::time::Duration::from_secs(5) {
                tracing::info!("[LIFECYCLE] Ignore Suspended during cold start");
                return;
            }
            tracing::info!("[LIFECYCLE] System backgrounded, notifying frontend");
            if let Err(e) = app_handle.emit("system-backgrounded", ()) {
                tracing::warn!("Failed to emit system-backgrounded event: {}", e);
            }
        }
    });
}

// 公共的 setup 函数
fn common_setup(app_handle: AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let setup_started_at = Instant::now();
    APP_STATE_READY.store(false, Ordering::SeqCst);

    // 进程边界标记：日志跨重启追加写入，写满 10MB 后会轮转为 logs_<时间戳>.log。
    // 记录 pid / 版本 / 日志目录后，排障时才能区分「新进程启动」与「旧文件被轮转」，
    // 避免把轮转误判为历史日志被截断。
    let log_dir = app_handle
        .path()
        .app_log_dir()
        .map(|dir| dir.display().to_string())
        .unwrap_or_else(|_| "<unavailable>".to_string());
    tracing::info!(
        "[LOG] process start: pid={} version={} log_dir={}",
        std::process::id(),
        app_handle.package_info().version,
        log_dir
    );
    tracing::info!("Startup stage started: common setup");

    let scope = app_handle.fs_scope();
    if let Err(e) = scope.allow_directory("configuration", false) {
        tracing::warn!("Failed to allow configuration directory: {}", e);
    }

    // D2：移动端进程没有 HOME（或 HOME=/），主密钥与 secure storage 的
    // 文件 fallback 必须落到应用私有数据目录，否则只能写临时目录甚至失败。
    if let Ok(dir) = app_handle.path().app_data_dir() {
        tracing::info!("[STORAGE] App data dir resolved: {}", dir.display());
        crate::utils::crypto::init_app_data_dir(dir);
    } else {
        tracing::warn!("[STORAGE] App data dir unavailable, encrypted storage will fall back");
    }

    // D2：Android 上没有 keyring 后端，secure storage 的原生后端改为
    // Android Keystore（经本地插件 tauri-plugin-hula 调用），这里注入 AppHandle。
    #[cfg(target_os = "android")]
    crate::utils::android_keystore::init(app_handle.clone());

    #[cfg(desktop)]
    setup_logout_listener(app_handle.clone());

    let profile_dir = std::env::var("TJG_PROFILE_DIR").unwrap_or_default();
    if !profile_dir.is_empty() {
        tracing::info!("[PROFILE] Running with profile directory: {}", profile_dir);
    } else {
        tracing::info!("[PROFILE] Running with default profile");
    }

    // Start homeserver health check for desktop builds
    #[cfg(desktop)]
    {
        let app_handle_clone = app_handle.clone();
        tauri::async_runtime::spawn(async move {
            start_homeserver_health_check(app_handle_clone).await;
        });
    }

    app_handle.manage(OauthServerState::default());

    #[cfg(desktop)]
    tray::create_tray(&app_handle)?;

    let init_handle = app_handle.clone();
    tauri::async_runtime::spawn(async move {
        let async_started_at = Instant::now();
        tracing::info!("Startup stage started: async app data initialization");

        match initialize_app_data(init_handle.clone()).await {
            Ok((db, user_info, settings)) => {
                init_handle.manage(AppData {
                    db_conn: db,
                    user_info,
                    config: settings,
                    frontend_task: Mutex::new(false),
                    // 后端任务默认完成
                    backend_task: Mutex::new(true),
                    write_lock: Arc::new(Mutex::new(())),
                    stream_tasks: Arc::new(Mutex::new(std::collections::HashMap::new())),
                });
                APP_STATE_READY.store(true, Ordering::SeqCst);
                tracing::info!(
                    "Startup stage completed: app state ready in {} ms",
                    async_started_at.elapsed().as_millis()
                );

                if let Err(e) = init_handle.emit("app-state-ready", ()) {
                    tracing::warn!("Failed to emit app-state-ready event: {}", e);
                }
            }
            Err(e) => {
                tracing::error!(
                    "Failed to initialize application data asynchronously: {}",
                    e
                );
                // C-02：启动失败必须让用户看到原因，而不是窗口闪退后再无信息
                #[cfg(desktop)]
                show_startup_failure_dialog(&init_handle, &e.to_string());
                init_handle.exit(1);
            }
        }
    });

    tracing::info!(
        "Startup stage completed: common setup returned in {} ms",
        setup_started_at.elapsed().as_millis()
    );
    Ok(())
}

/// 启动失败提示框（C-02）。
///
/// 数据库迁移或初始化失败时进程会立即退出，此时前端尚未可用，只能由原生对话框
/// 把失败原因和快照位置告知用户；文案保持英文以符合 Rust 侧禁用中文字面量的约定。
#[cfg(desktop)]
fn show_startup_failure_dialog(app_handle: &AppHandle, detail: &str) {
    use tauri_plugin_dialog::DialogExt;
    use tauri_plugin_dialog::MessageDialogKind;

    let message = format!(
        "The application could not start because local data initialization failed.\n\n{}\n\nYour database and any pre-migration snapshot were kept for recovery. Please contact support.",
        detail
    );
    app_handle
        .dialog()
        .message(message)
        .title("TJg startup failed")
        .kind(MessageDialogKind::Error)
        .blocking_show();
}

// 公共的命令处理器函数
fn get_invoke_handlers() -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static
{
    use crate::command::admin_command::check_admin_status;
    use crate::command::ai_command::ai_message_cancel_stream;
    use crate::command::ai_command::check_openclaw_installation;
    use crate::command::asset_command::allow_asset_path;
    use crate::command::external_url_command::open_external_url;
    use crate::command::markdown_command::get_readme_html;
    use crate::command::markdown_command::parse_markdown;
    #[cfg(mobile)]
    use crate::command::set_complete;
    #[cfg(mobile)]
    use crate::command::take_notification_tap;
    use crate::command::upload_command::copy_file_to_app_scope;
    use crate::command::upload_command::upload_file_put;
    use crate::command::user_command::begin_token_refresh;
    use crate::command::user_command::finish_token_refresh;
    use crate::command::user_command::get_user_tokens;
    use crate::command::user_command::save_user_info;
    use crate::command::user_command::update_token;
    use crate::command::user_command::update_user_last_opt_time;
    #[cfg(target_os = "android")]
    use crate::command::{start_message_keep_alive, stop_message_keep_alive};
    #[cfg(target_os = "ios")]
    use crate::mobiles::keyboard::set_webview_keyboard_adjustment;
    #[cfg(mobile)]
    use crate::mobiles::splash::hide_splash_screen;

    tauri::generate_handler![
        // 桌面端特定命令
        #[cfg(desktop)]
        default_window_icon,
        #[cfg(desktop)]
        screenshot,
        #[cfg(desktop)]
        audio,
        #[cfg(desktop)]
        set_height,
        #[cfg(desktop)]
        get_video_thumbnail,
        #[cfg(target_os = "macos")]
        hide_title_bar_buttons,
        #[cfg(target_os = "macos")]
        show_title_bar_buttons,
        #[cfg(target_os = "macos")]
        set_macos_traffic_lights_spacing,
        #[cfg(target_os = "macos")]
        set_window_level_above_menubar,
        #[cfg(target_os = "macos")]
        set_window_movable,
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        get_geolocation_position,
        #[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
        start_geolocation_watch,
        #[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
        stop_geolocation_watch,
        #[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
        get_geolocation_watch_snapshot,
        #[cfg(desktop)]
        push_window_payload,
        #[cfg(desktop)]
        get_window_payload,
        #[cfg(desktop)]
        update_tray_menu_labels,
        #[cfg(desktop)]
        crate::desktops::cas_login::open_cas_login_window,
        get_files_meta,
        #[cfg(desktop)]
        get_directory_usage_info_with_progress,
        #[cfg(desktop)]
        cancel_directory_scan,
        #[cfg(target_os = "windows")]
        get_windows_scale_info,
        // 通用命令（桌面端和移动端都支持）
        save_user_info,
        get_user_tokens,
        update_token,
        begin_token_refresh,
        finish_token_refresh,
        remove_tokens,
        update_user_last_opt_time,
        update_my_room_info,
        cursor_page_room_members,
        list_contacts_command,
        page_msg,
        send_msg,
        save_msg,
        delete_message,
        delete_messages,
        delete_room_messages,
        update_message_recall_status,
        save_message_mark,
        // 聊天历史相关命令
        query_chat_history,
        // 文件管理相关命令
        query_files,
        get_navigation_items,
        debug_message_stats,
        get_settings,
        update_settings,
        // AI 相关命令
        ai_message_cancel_stream,
        check_openclaw_installation,
        // OAuth
        start_oauth_server,
        // Markdown 相关命令
        parse_markdown,
        get_readme_html,
        upload_file_put,
        copy_file_to_app_scope,
        #[cfg(mobile)]
        set_complete,
        #[cfg(mobile)]
        hide_splash_screen,
        #[cfg(mobile)]
        take_notification_tap,
        #[cfg(target_os = "android")]
        start_message_keep_alive,
        #[cfg(target_os = "android")]
        stop_message_keep_alive,
        #[cfg(target_os = "ios")]
        set_ios_badge,
        #[cfg(target_os = "ios")]
        trigger_haptic_feedback,
        #[cfg(target_os = "ios")]
        request_ios_badge_authorization,
        #[cfg(target_os = "ios")]
        set_webview_keyboard_adjustment,
        is_app_state_ready,
        switch_user_database,
        migrate_user_database,
        check_admin_status,
        allow_asset_path,
        open_external_url,
        get_config,
        get_secret,
        set_secret,
        delete_secret,
        check_secure_storage_available,
        session_secret_encrypt,
        session_secret_decrypt,
    ]
}

#[cfg(desktop)]
async fn start_homeserver_health_check(app_handle: AppHandle) {
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::time::Duration;

    static FAILURE_COUNT: AtomicU32 = AtomicU32::new(0);

    loop {
        // 指数退避：60s → 120s → 240s → ... 最大 600s（10分钟）
        let failures = FAILURE_COUNT.load(Ordering::SeqCst);
        let backoff_secs = (60u64 * 2u64.pow(failures.min(4))).min(600);
        tokio::time::sleep(Duration::from_secs(backoff_secs)).await;

        let hs_url = {
            if let Some(state) = app_handle.try_state::<crate::AppData>() {
                let config = state.config.read().await;
                config.backend.base_url.clone()
            } else {
                continue;
            }
        };

        let health_url = format!("{}/_matrix/client/versions", hs_url.trim_end_matches('/'));

        // 自签名开发环境：仅 debug 构建 + 本地开发目标（回环 / .test / .localhost / .local）
        // 放宽 TLS 校验，远程 homeserver 始终强制校验证书。
        let client = match crate::common::http_client::builder_for(&health_url)
            .timeout(Duration::from_secs(10))
            .build()
        {
            Ok(client) => client,
            Err(e) => {
                tracing::error!(
                    "[HEALTH] Failed to create health check HTTP client: {:?}",
                    e
                );
                continue;
            }
        };

        match client.get(&health_url).send().await {
            Ok(response) if response.status().is_success() => {
                let prev_failures = FAILURE_COUNT.swap(0, Ordering::SeqCst);
                if prev_failures > 0 {
                    tracing::info!(
                        "[HEALTH] Homeserver recovered after {} consecutive failures",
                        prev_failures
                    );
                }
            }
            Ok(response) => {
                let count = FAILURE_COUNT.fetch_add(1, Ordering::SeqCst) + 1;
                // 前 3 次 WARN，之后降为 DEBUG 避免日志噪音
                if count <= 3 {
                    tracing::warn!(
                        "[HEALTH] Homeserver returned status {} (failure #{})",
                        response.status(),
                        count
                    );
                } else {
                    tracing::debug!(
                        "[HEALTH] Homeserver returned status {} (failure #{})",
                        response.status(),
                        count
                    );
                }
            }
            Err(e) => {
                let count = FAILURE_COUNT.fetch_add(1, Ordering::SeqCst) + 1;
                // Debug 而非 Display：reqwest 的 Display 只有一行，会把
                // 「CertificateError → invalid peer certificate」这类 source chain 吞掉
                if count <= 3 {
                    tracing::warn!(
                        "[HEALTH] Homeserver health check failed (failure #{}): {:?}",
                        count,
                        e
                    );
                } else {
                    tracing::debug!(
                        "[HEALTH] Homeserver health check failed (failure #{}): {:?}",
                        count,
                        e
                    );
                }
            }
        }
    }
}
