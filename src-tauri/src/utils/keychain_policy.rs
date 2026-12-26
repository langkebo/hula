//! macOS 钥匙串访问策略。
//!
//! 钥匙串条目的 ACL 绑定到访问它的二进制代码签名。项目 macOS 构建使用
//! `signingIdentity: "-"`（ad-hoc 签名），每次重建都会生成新的 CDHash；
//! 系统会把新二进制视为另一个应用，读取既有条目时逐个弹出登录钥匙串授权框
//! （主密钥 1 个 + `hula-secure-storage` 下每个业务 key 各 1 个）。
//!
//! 因此 ad-hoc 构建不再访问钥匙串，统一走既有加密文件 fallback
//! （`~/.tjg/master-key` + `~/.tjg/secure-storage/`，权限 0600，AES-GCM）。
//! 主密钥在首次运行时从钥匙串读取一次并落盘，之后重建无需再次授权。
//! 使用稳定签名身份（Developer ID / 自签名证书）的构建保持原有钥匙串行为。

use std::sync::Once;

#[cfg(target_os = "macos")]
mod macos {
    use core_foundation::base::{CFType, CFTypeRef, TCFType};
    use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
    use core_foundation::number::CFNumber;
    use core_foundation::string::CFString;
    use std::sync::OnceLock;

    /// `CS_ADHOC`：CodeDirectory flags 中的 ad-hoc 签名位（`codesign -dvvv` 输出 `flags=0x...`）。
    const CS_ADHOC: u32 = 0x2;
    /// `kSecCodeInfoFlags` 字典键。
    const SEC_CODE_INFO_FLAGS_KEY: &str = "flags";

    #[link(name = "Security", kind = "framework")]
    unsafe extern "C" {
        fn SecCodeCopySelf(flags: u32, code: *mut CFTypeRef) -> i32;
        fn SecCodeCopySigningInformation(
            code: CFTypeRef,
            flags: u32,
            information: *mut CFDictionaryRef,
        ) -> i32;
    }

    pub(super) fn signing_flags_indicate_adhoc(flags: u32) -> bool {
        flags & CS_ADHOC != 0
    }

    fn current_process_signing_flags() -> Option<u32> {
        let mut code: CFTypeRef = std::ptr::null();
        let status = unsafe { SecCodeCopySelf(0, &mut code) };
        if status != 0 || code.is_null() {
            return None;
        }
        // SecCode 是 CFType，用 create rule 包装，离开作用域时自动释放。
        let code = unsafe { CFType::wrap_under_create_rule(code) };

        let mut info: CFDictionaryRef = std::ptr::null();
        let status = unsafe { SecCodeCopySigningInformation(code.as_CFTypeRef(), 0, &mut info) };
        if status != 0 || info.is_null() {
            return None;
        }
        let dict: CFDictionary<CFString, CFNumber> =
            unsafe { CFDictionary::wrap_under_create_rule(info) };
        let key = CFString::new(SEC_CODE_INFO_FLAGS_KEY);
        dict.find(&key)
            .and_then(|flags| flags.to_i32())
            .and_then(|flags| u32::try_from(flags).ok())
    }

    pub(super) fn is_adhoc() -> bool {
        static CACHED: OnceLock<bool> = OnceLock::new();
        *CACHED.get_or_init(|| match current_process_signing_flags() {
            Some(flags) => signing_flags_indicate_adhoc(flags),
            None => false,
        })
    }
}

/// 当前进程是否为 ad-hoc 签名（仅 macOS 可判定，其它平台恒为 false）。
#[cfg(target_os = "macos")]
pub(crate) fn is_adhoc_signed() -> bool {
    macos::is_adhoc()
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn is_adhoc_signed() -> bool {
    false
}

/// 当前进程是否允许访问系统钥匙串。
///
/// ad-hoc 签名构建的钥匙串 ACL 在每次重建后失效，访问既有条目会反复要求输入
/// 登录钥匙串密码，因此禁用钥匙串，改由加密文件 fallback 承担。
pub(crate) fn keychain_access_allowed() -> bool {
    !is_adhoc_signed()
}

/// ad-hoc 构建跳过钥匙串时只打印一次的说明日志。
pub(crate) fn log_keychain_skipped() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        tracing::info!(
            "macOS ad-hoc signed build detected: skipping system keychain and using encrypted \
             file fallback (keychain ACL is bound to the code signature and would prompt for \
             the login password after every rebuild)"
        );
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keychain_access_is_denied_exactly_for_adhoc_builds() {
        assert_eq!(keychain_access_allowed(), !is_adhoc_signed());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn adhoc_flag_bit_matches_codesign_semantics() {
        assert!(macos::signing_flags_indicate_adhoc(0x0002));
        assert!(macos::signing_flags_indicate_adhoc(0x10002));
        assert!(!macos::signing_flags_indicate_adhoc(0x10000));
        assert!(!macos::signing_flags_indicate_adhoc(0));
    }
}
