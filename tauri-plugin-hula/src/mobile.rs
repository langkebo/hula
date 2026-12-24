use serde::de::DeserializeOwned;
use tauri::{
    AppHandle, Runtime,
    plugin::{PluginApi, PluginHandle},
};

use crate::models::*;

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_hula);

// initializes the Kotlin or Swift plugin classes
pub fn init<R: Runtime, C: DeserializeOwned>(
    _app: &AppHandle<R>,
    api: PluginApi<R, C>,
) -> crate::Result<Hula<R>> {
    #[cfg(target_os = "android")]
    let handle = api.register_android_plugin("com.plugin.hula", "ExamplePlugin")?;
    #[cfg(target_os = "ios")]
    let handle = api.register_ios_plugin(init_plugin_hula)?;
    Ok(Hula(handle))
}

/// Access to the hula APIs.
pub struct Hula<R: Runtime>(PluginHandle<R>);

impl<R: Runtime> Hula<R> {
    pub fn ping(&self, payload: PingRequest) -> crate::Result<PingResponse> {
        self.0
            .run_mobile_plugin("ping", payload)
            .map_err(Into::into)
    }

    /// 取走原生侧待处理的系统通知点击事件（K-46）。
    ///
    /// 仅 Android 插件实现了 Intent 捕获；iOS 暂未接入，返回空载荷由前端忽略。
    #[cfg(target_os = "android")]
    pub fn take_notification_tap(&self) -> crate::Result<NotificationTapResponse> {
        self.0
            .run_mobile_plugin("takeNotificationTap", ())
            .map_err(Into::into)
    }

    #[cfg(not(target_os = "android"))]
    pub fn take_notification_tap(&self) -> crate::Result<NotificationTapResponse> {
        Ok(NotificationTapResponse::default())
    }
}

/// Android Keystore 后端（D2）：keyring 没有 Android 实现，SecureStore 通过这里落到
/// 系统密钥库保护的 AES/GCM 加解密。
#[cfg(target_os = "android")]
impl<R: Runtime> Hula<R> {
    /// 加密明文，返回 base64(iv || ciphertext)。
    pub fn keystore_encrypt(&self, plaintext: &str) -> crate::Result<String> {
        let response: KeystorePayloadResponse = self.0.run_mobile_plugin(
            "keystoreEncrypt",
            KeystoreEncryptRequest {
                plaintext: plaintext.to_string(),
            },
        )?;
        response
            .payload
            .ok_or_else(|| crate::Error::Keystore("missing payload in encrypt response".into()))
    }

    /// 解密 base64(iv || ciphertext)，返回明文。
    pub fn keystore_decrypt(&self, payload: &str) -> crate::Result<String> {
        let response: KeystorePayloadResponse = self.0.run_mobile_plugin(
            "keystoreDecrypt",
            KeystoreDecryptRequest {
                payload: payload.to_string(),
            },
        )?;
        response
            .payload
            .ok_or_else(|| crate::Error::Keystore("missing payload in decrypt response".into()))
    }

    /// 启动 Android 前台定位服务。
    pub fn start_geolocation_updates(&self) -> crate::Result<()> {
        let _: EmptyResponse = self.0.run_mobile_plugin("startGeolocationUpdates", ())?;
        Ok(())
    }

    /// 停止 Android 前台定位服务并清空快照。
    pub fn stop_geolocation_updates(&self) -> crate::Result<()> {
        let _: EmptyResponse = self.0.run_mobile_plugin("stopGeolocationUpdates", ())?;
        Ok(())
    }

    /// 启动 Android 消息同步保活前台服务，返回原生的启动结果（D-01）。
    pub fn start_message_keep_alive(&self) -> crate::Result<MessageKeepAliveStartResponse> {
        self.0
            .run_mobile_plugin("startMessageKeepAlive", ())
            .map_err(Into::into)
    }

    /// 停止 Android 消息同步保活前台服务。
    pub fn stop_message_keep_alive(&self) -> crate::Result<()> {
        let _: EmptyResponse = self.0.run_mobile_plugin("stopMessageKeepAlive", ())?;
        Ok(())
    }

    /// 读取前台定位服务缓存的最新位置或错误。
    pub fn take_geolocation_snapshot(&self) -> crate::Result<MobileGeolocationSnapshot> {
        self.0
            .run_mobile_plugin("takeGeolocationSnapshot", ())
            .map_err(Into::into)
    }
}
