#[cfg(not(target_os = "android"))]
use keyring::Entry;
use std::collections::hash_map::DefaultHasher;
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::PathBuf;
#[cfg(not(target_os = "android"))]
use std::sync::OnceLock;
#[cfg(not(target_os = "android"))]
use std::sync::atomic::{AtomicBool, Ordering};
use tracing::{debug, error, info, warn};

// 复用 crypto.rs 的 master-key 加密能力
use crate::utils::crypto;
#[cfg(not(target_os = "android"))]
use crate::utils::keychain_policy::{keychain_access_allowed, log_keychain_skipped};

#[cfg(not(target_os = "android"))]
static SERVICE_NAME: OnceLock<String> = OnceLock::new();

#[cfg(not(target_os = "android"))]
fn get_service_name() -> &'static str {
    SERVICE_NAME.get_or_init(|| {
        if let Ok(profile_dir) = std::env::var("TJG_PROFILE_DIR")
            && !profile_dir.is_empty()
        {
            let mut hasher = DefaultHasher::new();
            profile_dir.hash(&mut hasher);
            let hash = hasher.finish();
            return format!("hula-secure-storage-{:08x}", hash);
        }
        "hula-secure-storage".to_string()
    })
}

/// 获取 secure storage 文件 fallback 目录路径
///
/// 文件 fallback 用于 keychain 不可用（macOS dev 模式）或移动端无 HOME
/// （Android/iOS）的场景，根目录由 `crypto::storage_root()` 统一解析（D2）。
fn get_fallback_dir() -> Option<PathBuf> {
    Some(crypto::storage_root().join(".tjg").join("secure-storage"))
}

/// 根据 key 生成文件 fallback 路径
///
/// 使用 hash(key) 作为文件名，避免 key 中包含路径分隔符导致文件路径异常。
fn get_fallback_path(key: &str) -> Option<PathBuf> {
    let dir = get_fallback_dir()?;
    let mut hasher = DefaultHasher::new();
    key.hash(&mut hasher);
    let hash = hasher.finish();
    Some(dir.join(format!("{:016x}.enc", hash)))
}

/// 从文件 fallback 读取加密的 secret
fn load_from_fallback(key: &str) -> Option<String> {
    let path = get_fallback_path(key)?;
    let encrypted = match fs::read_to_string(&path) {
        Ok(content) => content,
        Err(_) => return None,
    };
    // 解密失败不能静默吞掉：意味着主密钥变化或文件损坏，必须留下可诊断的告警，
    // 且**不得**顺手删除文件（可能是可恢复的既有数据）。
    match crypto::decrypt(encrypted.trim()) {
        Ok(decrypted) => {
            debug!("Loaded secret from file fallback for key '{}'", key);
            Some(decrypted)
        }
        Err(e) => {
            warn!(
                "Failed to decrypt fallback secret for key '{}' (master key changed or file corrupted): {:?}",
                key, e
            );
            None
        }
    }
}

/// 是否存在「像既有密文、但当前主密钥无法解密」的 fallback 文件。
///
/// 只有这种文件才意味着用当前主密钥覆盖会造成不可逆的数据丢失；
/// 损坏的垃圾内容（例如上次写坏的文件）不算，仍允许被覆盖修复。
fn fallback_has_undecryptable_ciphertext() -> bool {
    let Some(dir) = get_fallback_dir() else {
        return false;
    };
    let Ok(entries) = fs::read_dir(&dir) else {
        return false;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("enc") {
            continue;
        }
        let Ok(content) = fs::read_to_string(&path) else {
            continue;
        };
        if !crypto::looks_like_ciphertext(&content) {
            continue;
        }
        if crypto::decrypt(content.trim()).is_err() {
            return true;
        }
    }
    false
}

/// P-05：写 fallback 前的主密钥可信度门禁。
///
/// 钥匙串条目「存在但本次不可访问」时会生成一个独立的新主密钥；用它覆盖既有密文
/// 会让旧数据永久不可解密。这种情况下返回 false（`fallback` 明确不可用），
/// 由上层把 `available=false` 透出给 UI（提示签名应用或设置本地解锁）。
fn fallback_write_allowed() -> bool {
    if crypto::fallback_master_key_trusted() {
        return true;
    }
    if fallback_has_undecryptable_ciphertext() {
        warn!(
            "Master key is untrusted (keyring entry inaccessible) and existing fallback ciphertext \
             cannot be decrypted by it: refusing to write, so the old data stays recoverable"
        );
        return false;
    }
    warn!(
        "Master key is untrusted (keyring entry inaccessible) but no existing ciphertext is at \
         risk: writing fallback with the independent new key"
    );
    true
}

/// 将 secret 加密后写入文件 fallback
///
/// 写后验证契约：写入成功后必须读回并比较，确保内容真正落盘且可解密。
/// 返回 true 仅当写后验证通过（读回值 == 写入值）。
/// 返回 false 表示任何阶段失败：路径不可计算、目录创建失败、加密失败、
/// 文件写入失败、主密钥不可信（见 `fallback_write_allowed`）、或写后读回验证失败。
fn save_to_fallback(key: &str, value: &str) -> bool {
    if !fallback_write_allowed() {
        return false;
    }

    let Some(path) = get_fallback_path(key) else {
        warn!("Cannot determine fallback path for key '{}'", key);
        return false;
    };

    if let Some(parent) = path.parent() {
        if let Err(e) = fs::create_dir_all(parent) {
            warn!("Failed to create fallback directory: {:?}", e);
            return false;
        }
    }

    let encrypted = match crypto::encrypt(value) {
        Ok(enc) => enc,
        Err(e) => {
            warn!("Failed to encrypt secret for fallback: {:?}", e);
            return false;
        }
    };

    if let Err(e) = fs::write(&path, &encrypted) {
        warn!("Failed to write fallback file for key '{}': {:?}", key, e);
        return false;
    }

    // 设置文件权限为 0600（仅所有者可读写）
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Err(e) = fs::set_permissions(&path, fs::Permissions::from_mode(0o600)) {
            warn!("Failed to set fallback file permissions: {:?}", e);
            // 权限设置失败不视为整体失败，文件已写入
        }
    }

    // 写后验证：读回并比较，确保内容真正落盘且加密-解密往返一致。
    // 这消除了"路径存在即成功"的伪判定——文件存在不代表内容正确。
    match load_from_fallback(key) {
        Some(loaded) if loaded == value => {
            debug!(
                "Fallback write verified (read-back matches) for key '{}'",
                key
            );
            true
        }
        Some(other) => {
            warn!(
                "Fallback read-back mismatch for key '{}': expected len {}, got len {}. \
                 File may be corrupted or encryption key changed.",
                key,
                value.len(),
                other.len()
            );
            // 清理损坏的文件，避免下次读取返回错误数据
            let _ = fs::remove_file(&path);
            false
        }
        None => {
            warn!(
                "Fallback read-back failed for key '{}': load returned None after write. \
                 File may not have been flushed to disk.",
                key
            );
            let _ = fs::remove_file(&path);
            false
        }
    }
}

/// 删除文件 fallback 中的 secret
fn delete_from_fallback(key: &str) {
    if let Some(path) = get_fallback_path(key) {
        match fs::remove_file(&path) {
            Ok(()) => debug!("Deleted fallback file for key '{}'", key),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                debug!("No fallback file to delete for key '{}'", key)
            }
            Err(e) => warn!("Failed to delete fallback file for key '{}': {:?}", key, e),
        }
    }
}

/// 探测文件 fallback 是否真正可写（写-读-删往返验证）。
///
/// 用于 `is_available()`：不能仅凭路径可计算判定可用，
/// 必须实际尝试一次写入+读回+删除来验证目录可创建、文件可写入、加密可往返。
fn test_fallback_writable() -> bool {
    let probe_key = "__hula_probe_writable__";
    let probe_value = "probe";
    let ok = save_to_fallback(probe_key, probe_value);
    if ok {
        delete_from_fallback(probe_key);
    }
    ok
}

/// 原生后端探测结果（P-05）。
///
/// 必须区分「写成功」与「写后可读回」：macOS 未签名开发构建会出现
/// `set_password` 成功但新 Entry 读不到的 ACL 现象。此时原生后端**不可用**
/// （不能把 secret 当作已托管），但也不应把整个 secure store 判死 ——
/// 由文件 fallback 接管，并标记为降级（`degraded`）而不是 `available=false`。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct NativeProbe {
    /// 写入是否成功
    pub written: bool,
    /// 写入后读回是否一致（只有它为 true 才算真正可用）
    pub verified: bool,
}

impl NativeProbe {
    /// 只有「写入并读取成功」才算原生后端可用。
    pub(crate) fn available(self) -> bool {
        self.verified
    }

    /// 写入成功但回读失败：降级（交由 fallback 接管），不是整体不可用。
    pub(crate) fn is_degraded(self) -> bool {
        self.written && !self.verified
    }
}

/// 探测 keychain 是否真正可写（写-读-删往返验证）。
///
/// 用于 `is_available()`：`Entry::new(...).is_ok()` 几乎恒为 true，不能作为
/// keychain 可用性依据（会导致可用性误报）。必须实际尝试一次写入+读回+删除来验证，
/// 与 `test_fallback_writable` 对齐。
///
/// macOS dev 模式下常见 `set_password` 返回 Ok 但用新 Entry 读取返回 `NoEntry`
/// （ACL 不匹配），该情形报告为 `written && !verified`（降级），由 fallback 接管。
#[cfg(not(target_os = "android"))]
static KEYCHAIN_PROBE_DEGRADED_WARNED: AtomicBool = AtomicBool::new(false);

#[cfg(not(target_os = "android"))]
fn test_keychain_writable() -> NativeProbe {
    if !keychain_access_allowed() {
        log_keychain_skipped();
        return NativeProbe::default();
    }

    let probe_key = "__hula_probe_keychain_writable__";
    let probe_value = "probe";
    let service = get_service_name();

    let entry = match Entry::new(service, probe_key) {
        Ok(entry) => entry,
        Err(_) => return NativeProbe::default(),
    };

    if entry.set_password(probe_value).is_err() {
        // 写入失败时也尽力清理可能残留的条目
        let _ = entry.delete_credential();
        return NativeProbe::default();
    }

    // 用 NEW Entry 实例读回验证，模拟 SecureStore::get 的真实读取路径。
    let verified = match Entry::new(service, probe_key) {
        Ok(v_entry) => matches!(v_entry.get_password(), Ok(ref v) if v == probe_value),
        Err(_) => false,
    };

    // 清理探测条目（无论验证结果如何）
    let _ = entry.delete_credential();

    let probe = NativeProbe {
        written: true,
        verified,
    };
    if probe.is_degraded() && !KEYCHAIN_PROBE_DEGRADED_WARNED.swap(true, Ordering::Relaxed) {
        warn!(
            "[SECURE_STORE] Keychain probe wrote but could not read back (likely macOS dev ACL): \
             native backend is degraded, encrypted-file fallback will be used"
        );
    }
    probe
}

// ===== 平台原生后端抽象 =====
//
// 桌面/iOS：系统钥匙串（keyring）。
// Android：keyring 没有实现，改用 Android Keystore 加密后落盘，见下方实现。

#[cfg(not(target_os = "android"))]
fn native_get(key: &str) -> Option<String> {
    if !keychain_access_allowed() {
        log_keychain_skipped();
        return None;
    }

    let entry = match Entry::new(get_service_name(), key) {
        Ok(entry) => entry,
        Err(e) => {
            warn!("[SECURE_STORE] Failed to create keyring entry: {:?}", e);
            return None;
        }
    };

    match entry.get_password() {
        Ok(password) => {
            debug!("[SECURE_STORE] Read secret from keychain for key '{}'", key);
            Some(password)
        }
        Err(keyring::Error::NoEntry) => {
            debug!(
                "[SECURE_STORE] No keychain entry for key '{}', trying file fallback",
                key
            );
            None
        }
        Err(keyring::Error::Ambiguous(_)) => {
            warn!(
                "[SECURE_STORE] Ambiguous keychain entries for key '{}', trying file fallback",
                key
            );
            None
        }
        Err(e) => {
            warn!(
                "[SECURE_STORE] Keychain read failed for key '{}': {:?}. Falling back to file storage",
                key, e
            );
            None
        }
    }
}

#[cfg(not(target_os = "android"))]
fn native_set(key: &str, value: &str) -> bool {
    if !keychain_access_allowed() {
        log_keychain_skipped();
        return false;
    }

    let entry = match Entry::new(get_service_name(), key) {
        Ok(entry) => entry,
        Err(e) => {
            warn!("[SECURE_STORE] Failed to create keyring entry: {:?}", e);
            return false;
        }
    };

    if let Err(e) = entry.set_password(value) {
        warn!("[SECURE_STORE] Failed to save secret to keychain: {:?}", e);
        return false;
    }

    // 用 NEW Entry 读回验证：macOS dev 模式下 set 成功但读不到是已知问题，
    // 不验证会让上层误判 secret 已托管。
    let verified = Entry::new(get_service_name(), key)
        .ok()
        .and_then(|entry| entry.get_password().ok())
        .is_some_and(|stored| stored == value);
    if !verified {
        if crypto::keychain_verification_failure_is_expected(cfg!(debug_assertions), cfg!(desktop))
        {
            debug!(
                "[SECURE_STORE] Keychain write could not be verified for key '{}' (dev mode ACL), using file fallback",
                key
            );
        } else {
            warn!(
                "[SECURE_STORE] Keychain write could not be verified for key '{}'",
                key
            );
        }
    }
    verified
}

#[cfg(not(target_os = "android"))]
fn native_delete(key: &str) {
    if !keychain_access_allowed() {
        log_keychain_skipped();
        return;
    }

    match Entry::new(get_service_name(), key) {
        Ok(entry) => match entry.delete_credential() {
            Ok(()) => debug!("[SECURE_STORE] Deleted keychain entry for key '{}'", key),
            Err(keyring::Error::NoEntry) => {
                debug!(
                    "[SECURE_STORE] No keychain entry to delete for key '{}'",
                    key
                )
            }
            Err(e) => warn!(
                "[SECURE_STORE] Failed to delete keychain entry for key '{}': {:?}",
                key, e
            ),
        },
        Err(e) => warn!("[SECURE_STORE] Failed to create keyring entry: {:?}", e),
    }
}

#[cfg(not(target_os = "android"))]
fn test_native_writable() -> NativeProbe {
    test_keychain_writable()
}

/// Android Keystore 加密文件的目录（与 keyring 的 service 隔离，互不覆盖）。
#[cfg(target_os = "android")]
fn get_keystore_dir() -> Option<PathBuf> {
    Some(
        crypto::storage_root()
            .join(".tjg")
            .join("secure-storage-keystore"),
    )
}

/// 根据 key 生成 Keystore 加密文件路径（与文件 fallback 相同的 hash 规则）。
#[cfg(target_os = "android")]
fn get_keystore_path(key: &str) -> Option<PathBuf> {
    let dir = get_keystore_dir()?;
    let mut hasher = DefaultHasher::new();
    key.hash(&mut hasher);
    Some(dir.join(format!("{:016x}.ks", hasher.finish())))
}

/// 读取并解密 Keystore 保护的文件。
#[cfg(target_os = "android")]
fn load_from_keystore(key: &str) -> Option<String> {
    let path = get_keystore_path(key)?;
    let payload = fs::read_to_string(&path).ok()?;
    match crate::utils::android_keystore::decrypt(payload.trim()) {
        Some(decrypted) => {
            debug!(
                "[SECURE_STORE] Read secret from Android keystore for key '{}'",
                key
            );
            Some(decrypted)
        }
        None => {
            warn!(
                "[SECURE_STORE] Failed to decrypt Android keystore payload for key '{}'",
                key
            );
            None
        }
    }
}

/// 用 Android Keystore 加密后落盘，并做写后读回验证。
#[cfg(target_os = "android")]
fn save_to_keystore(key: &str, value: &str) -> bool {
    let Some(path) = get_keystore_path(key) else {
        warn!(
            "[SECURE_STORE] Cannot determine keystore path for key '{}'",
            key
        );
        return false;
    };

    if let Some(parent) = path.parent() {
        if let Err(e) = fs::create_dir_all(parent) {
            warn!(
                "[SECURE_STORE] Failed to create keystore directory: {:?}",
                e
            );
            return false;
        }
    }

    let Some(encrypted) = crate::utils::android_keystore::encrypt(value) else {
        warn!(
            "[SECURE_STORE] Failed to encrypt secret with Android keystore for key '{}'",
            key
        );
        return false;
    };

    if let Err(e) = fs::write(&path, &encrypted) {
        warn!(
            "[SECURE_STORE] Failed to write keystore file for key '{}': {:?}",
            key, e
        );
        return false;
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Err(e) = fs::set_permissions(&path, fs::Permissions::from_mode(0o600)) {
            warn!(
                "[SECURE_STORE] Failed to set keystore file permissions: {:?}",
                e
            );
        }
    }

    match load_from_keystore(key) {
        Some(loaded) if loaded == value => {
            debug!(
                "[SECURE_STORE] Android keystore write verified (read-back matches) for key '{}'",
                key
            );
            true
        }
        _ => {
            warn!(
                "[SECURE_STORE] Android keystore read-back failed for key '{}', removing file",
                key
            );
            let _ = fs::remove_file(&path);
            false
        }
    }
}

#[cfg(target_os = "android")]
fn delete_from_keystore(key: &str) {
    if let Some(path) = get_keystore_path(key) {
        match fs::remove_file(&path) {
            Ok(()) => debug!("[SECURE_STORE] Deleted keystore file for key '{}'", key),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                debug!(
                    "[SECURE_STORE] No keystore file to delete for key '{}'",
                    key
                )
            }
            Err(e) => warn!(
                "[SECURE_STORE] Failed to delete keystore file for key '{}': {:?}",
                key, e
            ),
        }
    }
}

/// 探测 Android Keystore 后端是否真正可用（加密-落盘-解密往返验证）。
#[cfg(target_os = "android")]
fn test_keystore_writable() -> bool {
    let probe_key = "__hula_probe_keystore_writable__";
    let ok = save_to_keystore(probe_key, "probe");
    if ok {
        delete_from_keystore(probe_key);
    }
    ok
}

#[cfg(target_os = "android")]
fn native_get(key: &str) -> Option<String> {
    load_from_keystore(key)
}

#[cfg(target_os = "android")]
fn native_set(key: &str, value: &str) -> bool {
    save_to_keystore(key, value)
}

#[cfg(target_os = "android")]
fn native_delete(key: &str) {
    delete_from_keystore(key);
}

#[cfg(target_os = "android")]
fn test_native_writable() -> NativeProbe {
    let ok = test_keystore_writable();
    // Android keystore 的写入本身已包含读回验证：ok 即「写入并读取成功」。
    NativeProbe {
        written: ok,
        verified: ok,
    }
}

#[derive(Debug, thiserror::Error)]
pub enum SecureStoreError {
    #[error("Secure storage backend is not available on this platform")]
    BackendUnavailable,
    #[error("Access to secure storage was denied by the system")]
    AccessDenied,
    #[error("Key not found in secure storage: {0}")]
    NotFound(String),
    #[error("Secure storage error: {0}")]
    Other(String),
}

/// `SecureStore` 实际可用的存储后端。
///
/// 这两个后端**安全等级不同**，必须可区分：`NativeKeychain` 由操作系统密钥库保护，
/// `EncryptedFileFallback` 只是 master-key 加密的本地文件（`~/.tjg/secure-storage/`）。
/// 把两者混为一句 "keychain 可用" 会让「密钥其实落在文件里」这一降级对上层不可见
/// （2026-10-13 实测：日志同时打印 `available=true, backend=macos_keychain` 与
/// `Keychain bug detected … Falling back to file storage`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StorageBackend {
    /// 平台原生安全存储：macOS Keychain / Windows Credential Manager /
    /// Linux Secret Service / Android Keystore
    NativeKeychain,
    /// master-key 加密的本地文件 fallback（权限 0600）
    EncryptedFileFallback,
}

impl StorageBackend {
    /// 面向 IPC 的稳定标识，前端据此判断是否处于降级状态。
    pub fn id(&self) -> String {
        match self {
            StorageBackend::NativeKeychain => platform_native_backend_id(),
            StorageBackend::EncryptedFileFallback => "encrypted_file_fallback".to_string(),
        }
    }
}

/// 平台原生密钥库的名称（**只在实测原生后端可用时才应作为 backend 上报**）。
pub fn platform_native_backend_id() -> String {
    #[cfg(target_os = "macos")]
    {
        "macos_keychain".to_string()
    }
    #[cfg(target_os = "windows")]
    {
        "windows_credential_manager".to_string()
    }
    #[cfg(all(target_os = "linux", not(target_os = "android")))]
    {
        "linux_secret_service".to_string()
    }
    #[cfg(target_os = "android")]
    {
        "android_keystore".to_string()
    }
    #[cfg(not(any(
        target_os = "macos",
        target_os = "windows",
        target_os = "linux",
        target_os = "android",
    )))]
    {
        "unknown".to_string()
    }
}

/// 两个后端各自的**实测**可用性（各自写-读-删往返验证，非"接口存在即可用"）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct BackendAvailability {
    /// 平台原生密钥库实测可用
    pub native_keychain: bool,
    /// 加密文件 fallback 实测可用
    pub encrypted_file_fallback: bool,
}

/// 面向 IPC 的可用性上报：把"实测结果"翻译成前端可依赖的事实。
///
/// 单独成类型（而不是在命令处理器里就地拼）是为了让**上报映射**可被单测覆盖：
/// 2026-10-13 的实测缺陷恰恰发生在这层映射（`backend` 被按平台硬编码），
/// 而只测 `StorageBackend::id()` 的用例抓不到它（变异逃逸已复现）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BackendReport {
    /// 至少一个后端可用
    pub available: bool,
    /// **实际生效**的后端标识（原生密钥库名 / `encrypted_file_fallback` / `unavailable`）
    pub backend: String,
    /// 平台原生密钥库实测可用
    pub native_available: bool,
    /// `available && !native_available`
    pub degraded: bool,
}

impl BackendAvailability {
    /// 至少一个后端可用
    pub fn any(&self) -> bool {
        self.native_keychain || self.encrypted_file_fallback
    }

    /// 实际生效的后端（优先级与 `SecureStore::set` 的双写策略一致：原生优先）
    pub fn effective(&self) -> Option<StorageBackend> {
        if self.native_keychain {
            Some(StorageBackend::NativeKeychain)
        } else if self.encrypted_file_fallback {
            Some(StorageBackend::EncryptedFileFallback)
        } else {
            None
        }
    }

    /// 可用、但**不是**原生密钥库 ⇒ secret 实际只受 master-key 加密的文件保护。
    /// 两者都不可用时不算降级（那是"不可用"，不是"降级"）——避免把两种状态混报。
    pub fn is_degraded(&self) -> bool {
        self.any() && !self.native_keychain
    }

    /// 生成 IPC 上报。`backend` **必须**来自实测生效后端，不得按平台硬编码。
    pub fn report(&self) -> BackendReport {
        BackendReport {
            available: self.any(),
            backend: match self.effective() {
                Some(StorageBackend::NativeKeychain) => StorageBackend::NativeKeychain.id(),
                Some(StorageBackend::EncryptedFileFallback) => {
                    StorageBackend::EncryptedFileFallback.id()
                }
                None => "unavailable".to_string(),
            },
            native_available: self.native_keychain,
            degraded: self.is_degraded(),
        }
    }
}

pub struct SecureStore;

impl SecureStore {
    /// 读取 secret：优先平台原生后端（桌面/iOS 钥匙串、Android Keystore），
    /// 失败后从文件 fallback 加载。
    ///
    /// macOS dev 模式下 keychain 可能写入成功但读取失败（binary 签名变化），
    /// 文件 fallback 确保跨会话稳定，且 secret 被 master-key 加密保护。
    pub fn get(key: &str) -> Result<Option<String>, SecureStoreError> {
        // 1. 平台原生后端
        if let Some(value) = native_get(key) {
            return Ok(Some(value));
        }

        // 2. 原生后端读取失败或无条目，尝试从文件 fallback 加载
        if let Some(value) = load_from_fallback(key) {
            info!(
                "Retrieved secret from file fallback (keychain unavailable): key='{}'",
                key
            );
            return Ok(Some(value));
        }

        // 3. 两处都无记录
        Ok(None)
    }

    /// 写入 secret：同时写入平台原生后端和文件 fallback
    ///
    /// 双写策略确保：
    /// - 生产环境：原生后端工作正常，文件 fallback 作为备份
    /// - dev 模式：原生后端可能读取失败，文件 fallback 保证跨会话稳定
    ///
    /// 只有当原生后端或 fallback 至少一处实际写入成功（可读验证）时才返回 Ok，
    /// 避免返回虚假的 Ok 导致上层认为已持久化但实际丢失。
    pub fn set(key: &str, value: &str) -> Result<(), SecureStoreError> {
        // 1. 写入平台原生后端（内部含写后读回验证）
        let native_ok = native_set(key, value);

        // 2. 同时写入文件 fallback（加密存储）
        // save_to_fallback 返回实际写入结果，而非路径可计算性
        let fallback_ok = save_to_fallback(key, value);

        if native_ok {
            if !fallback_ok {
                warn!(
                    "Native backend write verified but fallback write failed for key '{}'. \
                     Secret stored to native backend only.",
                    key
                );
            }
            Ok(())
        } else if fallback_ok {
            // 原生后端失败但文件 fallback 实际写入成功
            info!(
                "Secret stored to file fallback only (native backend unavailable): key='{}'",
                key
            );
            Ok(())
        } else {
            // 两处都失败：返回错误，不返回虚假的 Ok
            error!(
                "Both native backend and fallback failed to store secret for key '{}'",
                key
            );
            Err(SecureStoreError::AccessDenied)
        }
    }

    /// 删除 secret：同时删除平台原生后端和文件 fallback 中的记录
    pub fn delete(key: &str) -> Result<(), SecureStoreError> {
        // 1. 删除平台原生后端条目（桌面/iOS 钥匙串、Android Keystore 文件）
        native_delete(key);

        // 2. 删除文件 fallback
        delete_from_fallback(key);

        Ok(())
    }

    /// 实测两个后端的可用性（各自一次写-读-删往返）。
    ///
    /// 供 IPC 层如实上报 `backend` / `degraded`：**不能**按平台硬编码后端名 ——
    /// keychain 写失败而文件 fallback 成功时，硬编码会把"密钥落文件"报成"keychain 可用"。
    pub fn check_backends() -> BackendAvailability {
        // 原生后端探测区分「写成功」与「写后读回成功」：
        // 回读失败（macOS dev ACL）只把原生后端降级，由文件 fallback 接管，
        // 不能因此把整个 secure store 判为不可用（P-05）。
        let native_probe = test_native_writable();
        BackendAvailability {
            native_keychain: native_probe.available(),
            // 文件 fallback 可用性检查：不能仅检查路径可计算（HOME 存在不代表可写），
            // 必须实际尝试一次写-读-删往返来验证。
            encrypted_file_fallback: get_fallback_dir().is_some() && test_fallback_writable(),
        }
    }

    pub fn is_available() -> bool {
        Self::check_backends().any()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    // 所有修改 HOME 的测试必须获取此锁，防止并行执行时环境变量冲突。
    // 注意：必须是**进程级共享**那把锁 —— 本模块与 utils::crypto 的用例都会改 HOME，
    // 各持一把锁时跨模块会交叉污染（表现为「单跑绿、全量偶发红」）。
    use crate::utils::test_env_lock::ENV_LOCK as TEST_LOCK;

    /// 测试环境守卫：设置临时 HOME，Drop 时恢复原始值并清理临时目录
    struct TestEnv {
        temp_dir: PathBuf,
        original_home: Option<String>,
    }

    impl TestEnv {
        fn new(suffix: &str) -> Self {
            let temp_dir = std::env::temp_dir().join(format!("tjg-secure-store-test-{suffix}"));
            let _ = fs::remove_dir_all(&temp_dir);
            let original_home = std::env::var("HOME").ok();
            // SAFETY: TEST_LOCK 确保不会并行执行
            unsafe { std::env::set_var("HOME", &temp_dir) };
            Self {
                temp_dir,
                original_home,
            }
        }
    }

    impl Drop for TestEnv {
        fn drop(&mut self) {
            // SAFETY: TEST_LOCK 确保不会并行执行
            if let Some(home) = &self.original_home {
                unsafe { std::env::set_var("HOME", home) };
            } else {
                unsafe { std::env::remove_var("HOME") };
            }
            let _ = fs::remove_dir_all(&self.temp_dir);
        }
    }

    /// 验证文件 fallback 的写入和读取往返
    #[test]
    fn test_fallback_save_and_load() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _env = TestEnv::new("save-load");

        let key = "test-key-roundtrip";
        let value = "test-secret-value-12345";

        let saved = save_to_fallback(key, value);
        assert!(
            saved,
            "save_to_fallback should return true on successful write"
        );
        let loaded = load_from_fallback(key);

        assert!(loaded.is_some(), "Should load value from fallback");
        assert_eq!(
            loaded.unwrap(),
            value,
            "Loaded value should match saved value"
        );
    }

    /// 验证文件 fallback 不存在时返回 None
    #[test]
    fn test_fallback_load_not_found() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _env = TestEnv::new("not-found");

        let loaded = load_from_fallback("nonexistent-key");
        assert!(
            loaded.is_none(),
            "Should return None when fallback file doesn't exist"
        );
    }

    /// 验证文件 fallback 删除
    #[test]
    fn test_fallback_delete() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _env = TestEnv::new("delete");

        let key = "test-key-delete";
        assert!(
            save_to_fallback(key, "value"),
            "save_to_fallback should succeed"
        );

        let path = get_fallback_path(key).unwrap();
        assert!(path.exists(), "Fallback file should exist before deletion");

        delete_from_fallback(key);

        assert!(!path.exists(), "Fallback file should be deleted");
    }

    /// 验证删除不存在的文件 fallback 不报错
    #[test]
    fn test_fallback_delete_nonexistent() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _env = TestEnv::new("delete-nonexistent");

        // 应该不报错
        delete_from_fallback("nonexistent-key-for-delete");
    }

    /// 验证文件 fallback 权限为 0600
    #[test]
    fn test_fallback_file_permissions() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _env = TestEnv::new("permissions");

        let key = "test-key-perms";
        assert!(
            save_to_fallback(key, "secret"),
            "save_to_fallback should succeed"
        );

        let path = get_fallback_path(key).expect("Fallback path should exist");

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(
                mode & 0o777,
                0o600,
                "Fallback file should have 0600 permissions, got {:o}",
                mode & 0o777
            );
        }
    }

    /// 验证跨「重启」后 fallback 密钥一致（dev 模式核心场景）
    #[test]
    fn test_fallback_persistence_across_restarts() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _env = TestEnv::new("persistence");

        let key = "test-key-persistence";
        let value = "persistent-secret-value";

        // 第一次「运行」：写入
        assert!(
            save_to_fallback(key, value),
            "save_to_fallback should succeed"
        );

        // 模拟重启：重新加载
        let loaded = load_from_fallback(key).expect("Should load value after restart");
        assert_eq!(
            loaded, value,
            "Value should persist across simulated restart"
        );
    }

    /// 验证不同 key 生成不同文件路径
    #[test]
    fn test_fallback_different_keys_different_paths() {
        let path1 = get_fallback_path("key-one").unwrap();
        let path2 = get_fallback_path("key-two").unwrap();
        assert_ne!(path1, path2, "Different keys should have different paths");
    }

    /// 验证 SecureStore::set 和 SecureStore::get 的集成（跳过 keychain，仅测试 fallback）
    #[test]
    fn test_secure_store_set_get_fallback_integration() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _env = TestEnv::new("integration");

        let key = "integration-test-key";
        let value = "integration-test-value-very-secret";

        // set 会同时写 keychain 和 fallback
        // 在测试环境中 keychain 可能可用也可能不可用，但 fallback 一定会写入
        let result = SecureStore::set(key, value);
        assert!(result.is_ok(), "SecureStore::set should succeed");

        // get 会先尝试 keychain，失败后从 fallback 加载
        let loaded = SecureStore::get(key).unwrap();
        assert!(loaded.is_some(), "Should load value from SecureStore");
        assert_eq!(loaded.unwrap(), value, "Loaded value should match");

        // 清理
        SecureStore::delete(key).unwrap();
    }

    /// D2：HOME 未设置时 fallback 路径仍可解析（移动端必须能落盘）
    #[test]
    fn test_fallback_no_home_env() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let original_home = std::env::var("HOME").ok();
        // SAFETY: TEST_LOCK 确保不会并行执行
        unsafe { std::env::remove_var("HOME") };

        let path = get_fallback_path("some-key");
        assert!(
            path.is_some(),
            "Fallback path must remain resolvable when HOME is not set"
        );

        // 恢复
        if let Some(home) = original_home {
            unsafe { std::env::set_var("HOME", home) };
        }
    }

    /// 验证 Bug 3 修复：当 keychain 和 fallback 都失败时，set 必须返回 Err
    ///
    /// 此测试通过将 fallback 目录设为只读来强制 save_to_fallback 失败，
    /// 验证 set 不再返回虚假的 Ok。
    /// 注意：keychain 在测试环境中可能可用也可能不可用，
    /// 此测试主要验证 fallback 失败时的行为。
    #[test]
    fn test_set_returns_err_when_both_keychain_and_fallback_fail() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _env = TestEnv::new("both-fail");

        // 将 fallback 目录设为只读，使 save_to_fallback 无法写入
        let fallback_dir = _env.temp_dir.join(".tjg").join("secure-storage");
        fs::create_dir_all(&fallback_dir).unwrap();

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&fallback_dir, fs::Permissions::from_mode(0o444)).unwrap();
        }

        let key = "both-fail-test-key";
        let value = "both-fail-test-value";

        // 调用 set：keychain 可能成功也可能失败，fallback 一定失败
        let result = SecureStore::set(key, value);

        // 立即恢复目录权限（在任何断言之前，避免 panic 导致权限未恢复）
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&fallback_dir, fs::Permissions::from_mode(0o755));
        }

        // 如果 keychain 可用，set 返回 Ok（keychain 成功）
        // 如果 keychain 不可用，set 必须返回 Err（fallback 也失败）
        // 不应出现 set 返回 Ok 但实际未持久化的情况
        match &result {
            Ok(()) => {
                // keychain 成功，验证值确实可读
                let loaded = SecureStore::get(key).unwrap();
                assert!(
                    loaded.is_some(),
                    "set returned Ok but get returned None, meaning set returned a false Ok"
                );
                println!("[INFO] keychain available, set via keychain succeeded");
            }
            Err(e) => {
                println!(
                    "[INFO] keychain unavailable and fallback failed, set correctly returned Err: {:?}",
                    e
                );
            }
        }

        // 清理
        let _ = SecureStore::delete(key);
    }

    /// 验证 save_to_fallback 返回值与实际文件写入一致
    #[test]
    fn test_save_to_fallback_return_value_matches_actual_write() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _env = TestEnv::new("return-value");

        let key = "return-value-test-key";
        let value = "return-value-test-value";

        // 正常写入应返回 true
        let result = save_to_fallback(key, value);
        assert!(result, "save_to_fallback should return true on success");

        // 文件应实际存在
        let path = get_fallback_path(key).unwrap();
        assert!(
            path.exists(),
            "Fallback file should exist when save returns true"
        );

        // 读取应返回相同值
        let loaded = load_from_fallback(key);
        assert_eq!(loaded.as_deref(), Some(value), "Loaded value should match");

        // 清理
        let _ = fs::remove_file(path);
    }

    /// 验证写后验证契约：save_to_fallback 写入后必须能读回相同值
    ///
    /// 此测试确保写后验证逻辑正常工作：写入成功后读回比较通过才返回 true。
    /// 如果写后验证被移除或绕过，此测试仍会通过（因为它验证的是正常路径），
    /// 但它作为契约存在，确保未来修改不会破坏写后验证的正常行为。
    #[test]
    fn test_save_to_fallback_write_then_verify_contract() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _env = TestEnv::new("write-verify");

        let key = "write-verify-test-key";
        let value = "write-verify-test-value-with-encrypted-content";

        // 正常写入应返回 true（写后验证通过）
        let result = save_to_fallback(key, value);
        assert!(
            result,
            "save_to_fallback should return true when write-then-verify passes"
        );

        // 读回应返回相同值（验证加密-解密往返一致）
        let loaded = load_from_fallback(key);
        assert_eq!(
            loaded.as_deref(),
            Some(value),
            "Read-back should match written value (encrypt-decrypt roundtrip)"
        );

        // 清理
        let _ = SecureStore::delete(key);
    }

    /// 验证写后验证清理：当文件被外部损坏后，再次 save 应覆盖并验证成功
    #[test]
    fn test_save_to_fallback_overwrites_corrupted_file() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _env = TestEnv::new("corrupt-overwrite");

        let key = "corrupt-overwrite-test-key";

        // 先写入有效数据
        assert!(
            save_to_fallback(key, "original-value"),
            "Initial save should succeed"
        );

        // 模拟文件损坏：覆写为无法解密的垃圾数据
        let path = get_fallback_path(key).unwrap();
        fs::write(&path, "corrupted-garbage-data-not-valid-encrypted-content").unwrap();

        // 再次 save 应覆盖损坏文件并验证新内容
        let result = save_to_fallback(key, "new-value-after-corruption");
        assert!(
            result,
            "save_to_fallback should succeed overwriting corrupted file"
        );

        // 读回应返回新值
        let loaded = load_from_fallback(key);
        assert_eq!(
            loaded.as_deref(),
            Some("new-value-after-corruption"),
            "Should read back the new value after overwrite"
        );

        // 清理
        let _ = fs::remove_file(path);
    }

    /// 验证空字符串值的处理：save_to_fallback 和 SecureStore::set/get
    #[test]
    fn test_empty_value_handling() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _env = TestEnv::new("empty-value");

        let key = "empty-value-key";
        let value = "";

        // save_to_fallback 应正确处理空字符串
        let saved = save_to_fallback(key, value);
        assert!(saved, "save_to_fallback should handle empty string value");

        let loaded = load_from_fallback(key);
        assert_eq!(
            loaded.as_deref(),
            Some(value),
            "Loaded empty value should match"
        );

        // 清理 fallback 文件
        delete_from_fallback(key);

        // SecureStore::set/get 也应正确处理空字符串
        let result = SecureStore::set(key, value);
        assert!(
            result.is_ok(),
            "SecureStore::set should handle empty string"
        );

        let loaded = SecureStore::get(key).unwrap();
        assert_eq!(
            loaded.as_deref(),
            Some(value),
            "SecureStore::get should return empty string"
        );

        // 清理
        let _ = SecureStore::delete(key);
    }

    /// 验证超长值（10KB）的处理
    #[test]
    fn test_large_value_10kb() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _env = TestEnv::new("large-value");

        let key = "large-value-key";
        // 10KB 大小的值（10240 字节）
        let value = "a".repeat(10240);

        // save_to_fallback 应正确处理超长值
        let saved = save_to_fallback(key, &value);
        assert!(saved, "save_to_fallback should handle 10KB value");

        let loaded = load_from_fallback(key);
        assert_eq!(
            loaded.as_deref(),
            Some(value.as_str()),
            "Loaded 10KB value should match"
        );

        // 清理 fallback 文件
        delete_from_fallback(key);

        // SecureStore::set/get 也应正确处理超长值
        let result = SecureStore::set(key, &value);
        assert!(result.is_ok(), "SecureStore::set should handle 10KB value");

        let loaded = SecureStore::get(key).unwrap();
        assert_eq!(
            loaded.as_deref(),
            Some(value.as_str()),
            "SecureStore::get should return 10KB value"
        );

        // 清理
        let _ = SecureStore::delete(key);
    }

    /// 验证特殊字符值：Unicode、emoji、换行符、路径分隔符
    #[test]
    fn test_special_characters_value() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _env = TestEnv::new("special-chars");

        let key = "special-chars-key";
        // 包含中文、emoji、换行符、路径分隔符、制表符等
        let value = "unicode-test-🔐-newline\n\ttab/slash\\back-emoji🎉-üñîçødé";

        // save_to_fallback 应正确处理特殊字符
        let saved = save_to_fallback(key, value);
        assert!(saved, "save_to_fallback should handle special characters");

        let loaded = load_from_fallback(key);
        assert_eq!(
            loaded.as_deref(),
            Some(value),
            "Loaded value with special characters should match"
        );

        // 清理 fallback 文件
        delete_from_fallback(key);

        // SecureStore::set/get 也应正确处理特殊字符
        let result = SecureStore::set(key, value);
        assert!(
            result.is_ok(),
            "SecureStore::set should handle special characters"
        );

        let loaded = SecureStore::get(key).unwrap();
        assert_eq!(
            loaded.as_deref(),
            Some(value),
            "SecureStore::get should return value with special characters"
        );

        // 清理
        let _ = SecureStore::delete(key);
    }

    /// 验证特殊 key 格式：包含 @、:、空格、中文
    #[test]
    fn test_special_key_formats() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _env = TestEnv::new("special-keys");

        // 包含 @、:、空格、中文等多种特殊字符的 key
        let special_keys = vec![
            "user@example.com",
            "namespace:key",
            "key with spaces",
            "unicode-key-ключ",
            "mixed@ключ:with spaces",
        ];

        for key in &special_keys {
            let value = format!("value-for-{}", key);

            // save_to_fallback 应正确处理特殊 key
            let saved = save_to_fallback(key, &value);
            assert!(
                saved,
                "save_to_fallback should handle special key: {:?}",
                key
            );

            let loaded = load_from_fallback(key);
            assert_eq!(
                loaded.as_deref(),
                Some(value.as_str()),
                "Loaded value for special key {:?} should match",
                key
            );

            // 清理 fallback 文件
            delete_from_fallback(key);
        }
    }

    /// 验证覆盖写入：同一 key 两次 set 不同 value，get 返回最新值
    #[test]
    fn test_overwrite_with_different_value() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _env = TestEnv::new("overwrite");

        let key = "overwrite-test-key";
        let value1 = "first-value";
        let value2 = "second-value-completely-different";

        // 第一次写入
        let result = SecureStore::set(key, value1);
        assert!(result.is_ok(), "First set should succeed");

        let loaded = SecureStore::get(key).unwrap();
        assert_eq!(
            loaded.as_deref(),
            Some(value1),
            "After first set, get should return first value"
        );

        // 第二次写入（覆盖）
        let result = SecureStore::set(key, value2);
        assert!(result.is_ok(), "Second set (overwrite) should succeed");

        let loaded = SecureStore::get(key).unwrap();
        assert_eq!(
            loaded.as_deref(),
            Some(value2),
            "After overwrite, get should return the latest value"
        );

        // 清理
        let _ = SecureStore::delete(key);
    }

    /// 验证删除后再写入：delete 后 set 再 get，值正确
    #[test]
    fn test_delete_then_set_again() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _env = TestEnv::new("delete-re-set");

        let key = "delete-re-set-key";
        let value1 = "first-value-before-delete";
        let value2 = "second-value-after-delete";

        // 第一次写入并验证
        let result = SecureStore::set(key, value1);
        assert!(result.is_ok(), "First set should succeed");

        let loaded = SecureStore::get(key).unwrap();
        assert_eq!(
            loaded.as_deref(),
            Some(value1),
            "First value should be loaded"
        );

        // 删除
        let result = SecureStore::delete(key);
        assert!(result.is_ok(), "Delete should succeed");

        // 验证已删除
        let loaded = SecureStore::get(key).unwrap();
        assert!(loaded.is_none(), "After delete, get should return None");

        // 再次写入新值
        let result = SecureStore::set(key, value2);
        assert!(result.is_ok(), "Second set after delete should succeed");

        // 验证新值正确
        let loaded = SecureStore::get(key).unwrap();
        assert_eq!(
            loaded.as_deref(),
            Some(value2),
            "After delete and re-set, get should return the new value"
        );

        // 清理
        let _ = SecureStore::delete(key);
    }

    /// 验证 get 不存在的 key 返回 None 不报错
    #[test]
    fn test_get_nonexistent_key_returns_none() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _env = TestEnv::new("get-nonexistent");

        let key = "this-key-does-not-exist-anywhere";

        // get 不存在的 key 应返回 Ok(None)，不报错
        let result = SecureStore::get(key);
        assert!(result.is_ok(), "get should not error on nonexistent key");
        assert!(
            result.unwrap().is_none(),
            "get should return None for nonexistent key"
        );
    }

    /// 验证 delete 不存在的 key 不报错
    #[test]
    fn test_delete_nonexistent_key_no_error() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _env = TestEnv::new("delete-nonexistent");

        let key = "nonexistent-key-for-delete-test";

        // delete 不存在的 key 应返回 Ok，不报错
        let result = SecureStore::delete(key);
        assert!(result.is_ok(), "delete should not error on nonexistent key");
    }

    /// 验证重复 delete 同一 key 不报错
    #[test]
    fn test_repeated_delete_no_error() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _env = TestEnv::new("repeated-delete");

        let key = "repeated-delete-test-key";
        let value = "some-value";

        // 先写入
        let result = SecureStore::set(key, value);
        assert!(result.is_ok(), "set should succeed");

        // 第一次删除
        let result1 = SecureStore::delete(key);
        assert!(result1.is_ok(), "First delete should succeed");

        // 第二次删除（key 已不存在）
        let result2 = SecureStore::delete(key);
        assert!(
            result2.is_ok(),
            "Second delete (on nonexistent key) should not error"
        );

        // 第三次删除（继续验证幂等性）
        let result3 = SecureStore::delete(key);
        assert!(
            result3.is_ok(),
            "Third delete (on nonexistent key) should not error"
        );
    }

    /// 验证 is_available 在正常环境下返回 true
    #[test]
    fn test_is_available_returns_true_in_normal_env() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _env = TestEnv::new("is-available");

        // 在设置了有效 HOME 的正常环境下，is_available 应返回 true
        // （keychain 或 fallback 至少一个可用）
        let available = SecureStore::is_available();
        assert!(
            available,
            "is_available should return true in normal environment with valid HOME"
        );
    }

    /// 验证 `check_backends` 与 `is_available` 同源，且逐后端如实上报。
    ///
    /// 这是本文件 `available=true 但 backend=macos_keychain` 那次误报的回归锁：
    /// `check_backends` 必须**分别**报告两个后端的实测结果，而不是把"任一可用"
    /// 折算成"原生可用"。
    #[test]
    fn test_check_backends_reports_each_backend_honestly() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _env = TestEnv::new("check-backends");

        let backends = SecureStore::check_backends();
        assert!(
            backends.encrypted_file_fallback,
            "encrypted file fallback must be measured available under a valid HOME"
        );
        assert!(backends.any(), "at least one backend must be available");
        assert!(
            backends.effective().is_some(),
            "the effective backend must exist when at least one backend is available"
        );
        // 两条判据必须同源，避免 `is_available` 与 `check_backends` 漂移
        assert_eq!(SecureStore::is_available(), backends.any());
        // degraded 只在「可用但非原生」时成立
        assert_eq!(
            backends.is_degraded(),
            !backends.native_keychain && backends.encrypted_file_fallback
        );
    }

    /// D2：HOME 缺失（Android/iOS）时文件 fallback 仍应可用（回退到应用数据目录/临时目录）
    #[test]
    fn test_check_backends_without_home_keeps_fallback() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let original_home = std::env::var("HOME").ok();
        // SAFETY: TEST_LOCK 确保不会并行执行
        unsafe { std::env::remove_var("HOME") };

        let backends = SecureStore::check_backends();

        // 恢复 HOME 必须在断言之前，避免断言 panic 导致环境未恢复
        if let Some(home) = original_home {
            unsafe { std::env::set_var("HOME", home) };
        }

        assert!(
            backends.encrypted_file_fallback,
            "file fallback must stay available on mobile targets where HOME is missing"
        );
    }

    /// D2 核心判据：**无 HOME 时 secret 必须落在注入的应用数据目录，且能原样读回**。
    ///
    /// 这是「Android 冷启动后仍是登录态」的最小可复跑证明：
    /// - 只断言 `check_backends().encrypted_file_fallback` 不够 —— 那条只要写进
    ///   `std::env::temp_dir()` 也是 true，而临时目录在真机重启后可能被清理；
    /// - 因此这里同时断言**落盘位置**（`<app_data_dir>/.tjg/secure-storage/` 下确有文件）
    ///   与**读回值**（与写入一致）。
    ///
    /// 变异自证：把 `pick_storage_root` 的应用数据目录分支去掉 ⇒ 文件落进临时目录，
    /// `landed` 断言变红。
    #[test]
    fn test_secret_lands_in_app_data_dir_when_home_missing() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let original_home = std::env::var("HOME").ok();
        let app_dir = std::env::temp_dir().join("tjg-d2-appdata-sim-android");
        let _ = fs::remove_dir_all(&app_dir);
        fs::create_dir_all(&app_dir).unwrap();

        crypto::init_app_data_dir(app_dir.clone());
        // SAFETY: TEST_LOCK 确保不会并行执行
        unsafe { std::env::remove_var("HOME") };

        let key = "__d2_cold_start_probe__";
        let value = "token-survives-cold-start";
        let saved = SecureStore::set(key, value);

        let fallback_dir = app_dir.join(".tjg").join("secure-storage");
        let landed = fs::read_dir(&fallback_dir)
            .map(|entries| entries.count() > 0)
            .unwrap_or(false);
        let loaded = SecureStore::get(key).ok().flatten();

        // 清理（顺序：先删 secret，再复位全局槽位与 HOME）
        let _ = SecureStore::delete(key);
        crypto::reset_app_data_dir();
        if let Some(home) = original_home {
            unsafe { std::env::set_var("HOME", home) };
        }
        let _ = fs::remove_dir_all(&app_dir);

        assert!(
            saved.is_ok(),
            "set() must succeed when only the injected app data dir is writable"
        );
        assert!(
            landed,
            "secret file must land under <app_data_dir>/.tjg/secure-storage/, not the temp dir"
        );
        assert_eq!(
            loaded.as_deref(),
            Some(value),
            "secret must be readable after the write (cold-start persistence)"
        );
    }

    /// 上报映射（`report()`）——**本文件最关键的回归锁**。
    ///
    /// 变异自证记录：只测 `StorageBackend::id()` 时，"命令处理器按平台硬编码 backend"
    /// 这一变异**逃逸**（测试全绿）。因此上报映射必须自身可测。
    #[test]
    fn test_report_maps_degraded_state_honestly() {
        let degraded = BackendAvailability {
            native_keychain: false,
            encrypted_file_fallback: true,
        }
        .report();

        assert!(degraded.available);
        assert!(!degraded.native_available);
        assert!(degraded.degraded);
        assert_eq!(degraded.backend, "encrypted_file_fallback");
        assert_ne!(
            degraded.backend,
            platform_native_backend_id(),
            "backend must not be a native platform key store name when degraded"
        );
    }

    #[test]
    fn test_report_maps_native_state_honestly() {
        let native = BackendAvailability {
            native_keychain: true,
            encrypted_file_fallback: false,
        }
        .report();

        assert!(native.available);
        assert!(native.native_available);
        assert!(!native.degraded);
        assert_eq!(native.backend, platform_native_backend_id());
    }

    #[test]
    fn test_report_maps_unavailable_state_honestly() {
        let unavailable = BackendAvailability::default().report();

        assert!(!unavailable.available);
        assert!(!unavailable.native_available);
        // 不可用 ≠ 降级
        assert!(!unavailable.degraded);
        assert_eq!(unavailable.backend, "unavailable");
    }

    /// 两个后端都可用时仍按"原生优先"上报，且不算降级。
    #[test]
    fn test_report_prefers_native_when_both_available() {
        let both = BackendAvailability {
            native_keychain: true,
            encrypted_file_fallback: true,
        }
        .report();

        assert_eq!(both.backend, platform_native_backend_id());
        assert!(both.native_available);
        assert!(!both.degraded);
    }

    /// P-05：原生探测「写成功但回读失败」只算降级，不能据此把整个 secure store 判死。
    #[test]
    fn test_native_probe_treats_unverified_write_as_degraded_not_unavailable() {
        let degraded = NativeProbe {
            written: true,
            verified: false,
        };
        assert!(!degraded.available(), "unverified write is not available");
        assert!(
            degraded.is_degraded(),
            "unverified write must be reported degraded"
        );

        let healthy = NativeProbe {
            written: true,
            verified: true,
        };
        assert!(healthy.available());
        assert!(!healthy.is_degraded());

        let failed = NativeProbe::default();
        assert!(!failed.available());
        assert!(!failed.is_degraded());
    }

    /// P-05：只有「形态合法且当前主密钥解不开」的 fallback 文件才禁止覆盖；
    /// 损坏的垃圾内容仍可被覆盖修复。
    #[test]
    fn test_fallback_undecryptable_ciphertext_detection() {
        let _lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _env = TestEnv::new("undecryptable");

        let dir = get_fallback_dir().expect("fallback dir should be resolvable");
        fs::create_dir_all(&dir).expect("fallback dir should be creatable");

        let garbage_path = dir.join("00000000000000aa.enc");
        fs::write(
            &garbage_path,
            "corrupted-garbage-data-not-valid-encrypted-content",
        )
        .expect("write garbage");
        assert!(
            !fallback_has_undecryptable_ciphertext(),
            "garbage content must not be treated as existing ciphertext"
        );

        let cipher_path = dir.join("00000000000000bb.enc");
        fs::write(&cipher_path, "tjg:v2:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")
            .expect("write ciphertext-shaped payload");
        assert!(
            fallback_has_undecryptable_ciphertext(),
            "ciphertext-shaped payload that cannot be decrypted must block overwrite"
        );
    }
}
