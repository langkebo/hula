use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PingRequest {
    pub value: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PingResponse {
    pub value: Option<String>,
}

/// Android Keystore 加密入参。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeystoreEncryptRequest {
    pub plaintext: String,
}

/// Android Keystore 解密入参（base64(iv || ciphertext)）。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeystoreDecryptRequest {
    pub payload: String,
}

/// Android Keystore 命令的返回体：加密返回 base64(iv || ciphertext)，解密返回明文。
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeystorePayloadResponse {
    pub payload: Option<String>,
}

/// 原生侧捕获的系统通知点击事件（Android，K-46）。
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationTapResponse {
    pub notification_id: Option<i32>,
    pub action_id: Option<String>,
}

/// 仅返回空对象的插件命令响应。
#[derive(Debug, Clone, Default, Deserialize)]
pub struct EmptyResponse {}

/// Android 消息同步保活前台服务启动结果（D-01）。
/// `started=false` 表示原生判定应用不在前台等原因未发起启动，前端待回到前台后重试。
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageKeepAliveStartResponse {
    #[serde(default)]
    pub started: bool,
    #[serde(default)]
    pub reason: Option<String>,
}

/// Android 前台定位服务缓存的原始位置数据。
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MobileGeolocationPosition {
    pub latitude: f64,
    pub longitude: f64,
    pub accuracy: f64,
    #[serde(default)]
    pub altitude: Option<f64>,
    #[serde(default)]
    pub altitude_accuracy: Option<f64>,
    #[serde(default)]
    pub heading: Option<f64>,
    #[serde(default)]
    pub speed: Option<f64>,
    pub timestamp: f64,
}

/// Android 前台定位服务最近一次位置或错误码。
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MobileGeolocationSnapshot {
    #[serde(default)]
    pub position: Option<MobileGeolocationPosition>,
    #[serde(default)]
    pub error: Option<String>,
}
