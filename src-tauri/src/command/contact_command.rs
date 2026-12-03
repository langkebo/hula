use crate::AppData;
use crate::error::CommonError;
use crate::repository::im_contact_repository::list_contact;

use entity::im_contact;
use tauri::State;
use tracing::{error, info};

#[tauri::command]
pub async fn list_contacts_command(
    state: State<'_, AppData>,
) -> Result<Vec<im_contact::Model>, String> {
    info!("Querying all conversation list:");
    let result: Result<Vec<im_contact::Model>, CommonError> = async {
        let login_uid = {
            let user_info = state.user_info.lock().await;
            user_info.uid.clone()
        };

        let local_data = list_contact(&*state.db_conn.read().await, &login_uid).await;

        if let Ok(local_contacts) = &local_data
            && !local_contacts.is_empty() {
                info!(
                    "Returning {} contacts from local SQLite",
                    local_contacts.len()
                );
                return Ok(local_contacts.clone());
            }

        info!("No local contacts found, returning empty list. Frontend SDK should handle network sync.");
        Ok(Vec::new())
    }
    .await;

    match result {
        Ok(contacts) => Ok(contacts),
        Err(e) => {
            error!("Failed to get contact list: {:?}", e);
            Err(e.to_string())
        }
    }
}
