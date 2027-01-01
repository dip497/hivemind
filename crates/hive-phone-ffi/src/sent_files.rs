//! Files an agent sent, as the apps show them in its chat (spec/sent-files.md): their list,
//! followed, and each file fetched whole, going on from where it stopped when the connection goes.

use std::sync::Arc;

use hive_phone::{connections::Connections, receiving, sent_files};
use tokio::sync::watch;

use crate::{on_runtime, phone::Phone, records::AgentRef, PhoneError, RUNTIME};

/// A file an agent sent: its media type, and when it was sent (ms since the epoch).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct SentFile {
    pub id: String,
    pub name: String,
    pub size: u64,
    pub media_type: String,
    pub at: u64,
}

impl From<sent_files::SentFile> for SentFile {
    fn from(f: sent_files::SentFile) -> Self {
        Self {
            id: f.id,
            name: f.name,
            size: f.size,
            media_type: f.mime,
            at: f.at,
        }
    }
}

/// Told the files an agent sent, from a thread of the core's.
#[uniffi::export(with_foreign)]
pub trait SentFilesListener: Send + Sync {
    /// The whole list, first as it stands and then each time it changes.
    fn listed(&self, files: Vec<SentFile>);
}

/// Told how much of a file has come, from a thread of the core's.
#[uniffi::export(with_foreign)]
pub trait FileProgress: Send + Sync {
    fn came(&self, bytes: u64);
}

/// The files an agent sent, followed until stopped.
#[derive(uniffi::Object)]
pub struct SentFiles {
    listing: receiving::Listing,
    connections: Connections,
    agent: AgentRef,
    stopped: watch::Sender<bool>,
}

#[uniffi::export]
impl SentFiles {
    /// They are told no more, and what is being fetched stops.
    pub fn stop(&self) {
        self.listing.stop();
        self.stopped.send_replace(true);
    }

    /// Fetch `file` whole. Refused when the computer keeps it no more.
    pub async fn fetch(
        &self,
        file: SentFile,
        progress: Arc<dyn FileProgress>,
    ) -> Result<Vec<u8>, PhoneError> {
        let (connections, agent) = (self.connections.clone(), self.agent.clone());
        let mut stopped = self.stopped.subscribe();
        on_runtime(async move {
            let fetched = receiving::fetch_whole(
                &connections,
                &agent.device,
                &agent.workspace,
                &file.id,
                file.size,
                |bytes| progress.came(bytes),
            );
            tokio::select! {
                fetched = fetched => Ok(fetched?),
                _ = stopped.wait_for(|stopped| *stopped) => {
                    Err(PhoneError::Failed("its chat was left".into()))
                }
            }
        })
        .await
    }
}

#[uniffi::export]
impl Phone {
    /// Follow the files `agent` sent.
    pub fn sent_files(
        &self,
        agent: AgentRef,
        listener: Arc<dyn SentFilesListener>,
    ) -> Arc<SentFiles> {
        let _runtime = RUNTIME.enter();
        let listing = receiving::Listing::start(
            &self.connections,
            &agent.device,
            &agent.workspace,
            &agent.tile,
            Arc::new(move |files| listener.listed(files.into_iter().map(SentFile::from).collect())),
        );
        Arc::new(SentFiles {
            listing,
            connections: self.connections.clone(),
            agent,
            stopped: watch::Sender::new(false),
        })
    }
}
