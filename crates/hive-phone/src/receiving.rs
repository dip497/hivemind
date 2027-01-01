//! Files an agent sent, kept up across the app's background and a device's reconnects: their list,
//! and each file whole (`sent_files` asks a device over one connection).

use std::{sync::Arc, time::Duration};

use anyhow::Result;
use tokio::task::JoinHandle;

use crate::{
    connections::Connections,
    failure::{Failure, Lost},
    sent_files::{fetch, follow, SentFile},
};

/// How long a fetch waits between tries once the connection went, and how many it makes.
const AGAIN: Duration = Duration::from_secs(2);
const TRIES: usize = 30;

/// The files an agent sent, followed across the background, the foreground and the device's
/// reconnects, until stopped, dropped, or the device refuses.
pub struct Listing(JoinHandle<()>);

impl Listing {
    /// Follow the files the agent of `tile` in `workspace` on `device` sent: `listed` is called
    /// with the whole list each time. Called in the runtime the connections run on.
    pub fn start(
        connections: &Connections,
        device: &str,
        workspace: &str,
        tile: &str,
        listed: Arc<dyn Fn(Vec<SentFile>) + Send + Sync>,
    ) -> Self {
        let connections = connections.clone();
        let (device, workspace, tile) =
            (device.to_string(), workspace.to_string(), tile.to_string());
        Self(tokio::spawn(async move {
            while let Ok(connection) = connections.kept_for(&device, &workspace).await {
                let followed = follow(&connection, &workspace, &tile, |files| listed(files)).await;
                if followed.err().as_ref().and_then(Lost::refusal).is_some() {
                    return;
                }
                Connections::again(&connection).await;
            }
        }))
    }

    pub fn stop(&self) {
        self.0.abort();
    }
}

impl Drop for Listing {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Fetch the file `id` of `size` bytes whole from `device`, which holds `workspace`: `came` is told
/// how much has come, and a connection that goes part way is made again and the fetch goes on.
pub async fn fetch_whole(
    connections: &Connections,
    device: &str,
    workspace: &str,
    id: &str,
    size: u64,
    came: impl Fn(u64),
) -> Result<Vec<u8>> {
    let mut bytes: Vec<u8> = Vec::new();
    let mut tried = 0;
    loop {
        let (failed, gone) = match connections.holding(device, workspace).await {
            Ok(connection) => {
                let from = bytes.len() as u64;
                let fetched = fetch(&connection, workspace, id, size, from, |piece| {
                    bytes.extend(piece);
                    came(bytes.len() as u64);
                })
                .await;
                match fetched {
                    Ok(()) => return Ok(bytes),
                    Err(e) => (e, connection.close_reason().is_some()),
                }
            }
            Err(e) => {
                let gone = matches!(
                    e.downcast_ref::<Failure>(),
                    Some(Failure::Unreachable(_)) | None
                );
                (e, gone)
            }
        };
        tried += 1;
        if !gone || tried == TRIES {
            return Err(failed);
        }
        tokio::time::sleep(AGAIN).await;
    }
}
