//! Files an agent sent the person's phone (spec/sent-files.md): their list, followed, and each file
//! fetched in pieces by its id. A fetch that stops part way goes on from where it stopped, on the
//! next connection, since the computer's copy never changes.

use std::{sync::Arc, time::Duration};

use anyhow::{bail, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use iroh::endpoint::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::task::JoinHandle;

use crate::{
    connections::Connections,
    failure::{Failure, Lost},
    workspace::{read_message, result_of, Workspace},
};

/// The largest file a phone takes: it holds it whole in memory until it is saved.
pub const FILE_MAX: u64 = 32 * 1024 * 1024;
const NAME_MAX: usize = 200;
/// How long a fetch waits between tries once the connection went, and how many it makes.
const AGAIN: Duration = Duration::from_secs(2);
const TRIES: usize = 30;

/// A file an agent sent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SentFile {
    pub id: String,
    pub name: String,
    pub size: u64,
    /// Its media type.
    #[serde(rename = "type")]
    pub mime: String,
    /// When it was sent, ms since the epoch.
    pub at: u64,
}

impl SentFile {
    /// Whether it is one a phone takes: an id it can ask for, a name with no folder, a size it holds.
    fn fits(&self) -> bool {
        self.id.len() == 32
            && self.id.bytes().all(|b| b.is_ascii_hexdigit())
            && !self.name.is_empty()
            && self.name.chars().count() <= NAME_MAX
            && !self.name.contains(['/', '\\'])
            && self.size <= FILE_MAX
    }
}

/// The files in what a device sent, leaving out any that is not one a phone takes.
pub fn read_files(files: &Value) -> Vec<SentFile> {
    files
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|f| serde_json::from_value::<SentFile>(f.clone()).ok())
        .filter(SentFile::fits)
        .collect()
}

/// Follow the files the agent of `tile` sent, through `workspace`: `listed` is called with the whole
/// list, first as it stands and then each time it changes, until the device closes the stream.
pub async fn follow(
    connection: &Connection,
    workspace: &str,
    tile: &str,
    mut listed: impl FnMut(Vec<SentFile>),
) -> Result<()> {
    let mut w = Workspace::open(connection, workspace).await?;
    let asked = w.ask("agent.files", json!([tile])).await?;
    loop {
        let Some(message) = read_message(&mut w.recv).await? else {
            return Ok(());
        };
        if message.get("id").and_then(Value::as_u64) == Some(asked) {
            listed(read_files(&result_of(message)?["files"]));
            continue;
        }
        let events = match message {
            Value::Array(events) => events,
            m => vec![m],
        };
        for e in events {
            if e.get("event").and_then(Value::as_str) != Some("agent.filesChanged") {
                continue;
            }
            if e["params"][0].as_str() == Some(tile) {
                listed(read_files(&e["params"][1]));
            }
        }
    }
}

/// Fetch the file `id` of `size` bytes from `from` on, through `workspace`, on a stream of its own:
/// `got` is handed each piece, in order. What is handed stays had if this fails.
pub async fn fetch(
    connection: &Connection,
    workspace: &str,
    id: &str,
    size: u64,
    from: u64,
    mut got: impl FnMut(Vec<u8>),
) -> Result<()> {
    if size > FILE_MAX {
        bail!("that file is larger than a phone takes");
    }
    if from >= size {
        return Ok(());
    }
    let mut w = Workspace::open(connection, workspace).await?;
    let mut at = from;
    while at < size {
        let answer = w.call("agent.filePiece", json!([id, at])).await?;
        if answer.get("size").and_then(Value::as_u64) != Some(size) {
            bail!("the device says that file is another size now");
        }
        let piece = STANDARD
            .decode(
                answer
                    .get("data")
                    .and_then(Value::as_str)
                    .context("the device sent no file")?,
            )
            .context("the device sent a file that is not base64")?;
        if piece.is_empty() {
            bail!("the device sent less of that file than it said it had");
        }
        at += piece.len() as u64;
        if at > size {
            bail!("the device sent more of that file than it said it had");
        }
        got(piece);
    }
    Ok(())
}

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
