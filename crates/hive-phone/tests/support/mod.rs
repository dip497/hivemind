//! What the tests of the phone's live connections share: a computer of the person's, reached over
//! iroh on this machine, which answers the phone as the app does: on its `device` stream; on its
//! `agents` stream, when it lists them; and on its `api` stream, where it shows one terminal, keeps
//! what the phone types into it, tells what its agent and the person say to each other, and hosts
//! one community view.

#![allow(dead_code)]

use base64::Engine as _;
use std::{
    future::Future,
    path::{Path, PathBuf},
    pin::Pin,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

use hive_net::{
    frames::{read_frame, write_frame},
    net::Reach,
};
use hive_phone::{
    identity::{DeviceCertificate, Identity},
    pairing::{Paired, PairedWith},
};
use iroh::{
    endpoint::{Connection, RecvStream, SendStream},
    Endpoint, SecretKey,
};
use serde_json::{json, Value};
use tokio::sync::watch;

/// The workspace the computer holds, and the tile whose terminal it shows.
pub const WORKSPACE: &str = "w1";
pub const TILE: &str = "t1";
/// The agent's first session, as the computer names it.
pub const SESSION: &str = "s1";
/// A tile whose terminal the computer refuses the phone.
pub const REFUSED: &str = "t9";
/// The community view the computer offers a phone; any other it refuses.
pub const VIEW: &str = "priya-board";
/// Why its host disables a view that posts `{"type": "flood"}`.
pub const FLOODED: &str = "8 malformed or unauthorised messages";
/// The view's page, as it serves it, and the policy it is served under.
pub const PAGE: &str = "<!doctype html><title>Priya's board</title>";
pub const POLICY: &str = "default-src 'none'; script-src 'self' 'nonce-n0'";

/// The session of the computer's agent now, and what it and the person said in it, as its file
/// holds it: each entry with how far into the file it goes.
#[derive(Clone, Default)]
pub struct Session {
    pub id: String,
    pub said: Vec<(u64, Value)>,
}

/// What the computer does as the phone unpairs itself, before it answers.
pub type OnUnpair = Arc<dyn Fn() -> Pin<Box<dyn Future<Output = ()> + Send>> + Send + Sync>;

/// Where the phone asked to be told a conversation from: the session it names, and how far into
/// it; none, from the last of it.
pub type AskedFrom = Option<(String, u64)>;

pub fn key(n: u8) -> SecretKey {
    SecretKey::from_bytes(&[n; 32])
}

/// A folder of the test `name`'s own, empty.
pub fn tmp(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("hive-phone-live-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    dir
}

/// "Device `device` is `person`'s", signed by the person key: what an app gives.
fn certify(person: &SecretKey, device: &str) -> DeviceCertificate {
    let issued_at = 1_790_000_000_000u64;
    let mut bytes = b"hive/device-certificate/1\n".to_vec();
    bytes.extend(person.public().as_bytes());
    bytes.extend(hex::decode(device).unwrap());
    bytes.extend(issued_at.to_be_bytes());
    DeviceCertificate {
        v: 1,
        person: person.public().to_string(),
        device: device.to_string(),
        issued_at,
        signature: hex::encode(person.sign(&bytes).to_bytes()),
    }
}

/// A phone, its keys in `dir`, paired with `desk`, Priya's computer.
pub fn paired_with(dir: &Path, desk: &Desk) -> Arc<Identity> {
    let priya = key(9);
    let phone = Identity::open(dir).unwrap();
    let with = PairedWith {
        device: desk.id.clone(),
        name: "desk".into(),
        kind: "app".into(),
        certificate: certify(&priya, &desk.id),
        addrs: vec![format!("127.0.0.1:{}", desk.port)],
        relay: None,
    };
    let paired = Paired {
        with,
        certificate: certify(&priya, &phone.id()),
        network: None,
    };
    phone.keep(&paired, 1).unwrap();
    Arc::new(phone)
}

/// `phone` paired with another of Priya's devices too, the `n`th, called `name` and said to be
/// reached at `addr`: its id.
pub fn paired_also(phone: &Identity, n: u8, name: &str, addr: &str) -> String {
    let priya = key(9);
    let device = key(n).public().to_string();
    let with = PairedWith {
        device: device.clone(),
        name: name.into(),
        kind: "app".into(),
        certificate: certify(&priya, &device),
        addrs: vec![addr.into()],
        relay: None,
    };
    let paired = Paired {
        with,
        certificate: certify(&priya, &phone.id()),
        network: None,
    };
    phone.keep(&paired, 2).unwrap();
    device
}

/// Priya's computer, as the phone reaches it.
pub struct Desk {
    pub id: String,
    pub port: u16,
    endpoint: Endpoint,
    /// What the phone told its `api` stream, and when, as it came.
    pub told: Arc<Mutex<Vec<(Instant, Value)>>>,
    /// How many connections the phone made to it, and how many of them closed.
    pub dialled: Arc<AtomicUsize>,
    pub closed: Arc<AtomicUsize>,
    /// How many times it told the phone what waits on the person.
    pub answered: Arc<AtomicUsize>,
    /// How many `api` streams the phone let go of.
    pub left: Arc<AtomicUsize>,
    /// Its list of agents, `{t:"agents", …}`, sent to each that follows them and again as it
    /// changes; none: it does not list its agents, and closes the stream.
    pub agents: watch::Sender<Option<Value>>,
    /// What its terminal shows, sent whole to each that opens it; and whether its session ended
    /// before then, so it attaches to none.
    pub screen: Arc<Mutex<String>>,
    pub ended: Arc<AtomicBool>,
    /// How many times the phone opened its terminal, and what it asked each time.
    pub opened: Arc<AtomicUsize>,
    pub opens: Arc<Mutex<Vec<Value>>>,
    /// The session of the agent of its tile now, and what was said in it.
    pub session: watch::Sender<Session>,
    /// What the agent is writing: the answer's `writing`, and each `agent.writing` and the ids
    /// `agent.said` still names, from `write`, `say_written`.
    pub writing: watch::Sender<Vec<(String, u64, String)>>,
    /// Where in the conversation the phone asked from each time, as it asked: the session, and
    /// how far into it.
    pub asked_from: Arc<Mutex<Vec<AskedFrom>>>,
    /// What the phone told of the views it showed, `view.*`, as it came.
    pub viewed: Arc<Mutex<Vec<Value>>>,
    /// The files an agent of its sent, as `agent.files` lists them: sent to each that follows them
    /// and again as they change; and the one file any id fetches, a kibibyte at a time.
    pub sent_files: watch::Sender<Value>,
    pub sent_bytes: Arc<Mutex<Vec<u8>>>,
    /// Where in the file the phone asked from, as it asked.
    pub sent_asked: Arc<Mutex<Vec<u64>>>,
    /// A page of what was said earlier, entries and where it begins, as any asking gets it; and
    /// what the phone asked, as it asked.
    pub earlier: Arc<Mutex<Option<(Value, u64)>>>,
    pub asked_earlier: Arc<Mutex<Vec<Value>>>,
    /// Where what was said earlier ends, as the answer to following from no cursor says.
    pub before: Arc<Mutex<Option<u64>>>,
    /// The connections the phone made, while they last.
    connections: Arc<Mutex<Vec<Connection>>>,
    on_unpair: Arc<Mutex<Option<OnUnpair>>>,
}

/// What the computer's streams share.
#[derive(Clone)]
struct Serving {
    told: Arc<Mutex<Vec<(Instant, Value)>>>,
    answered: Arc<AtomicUsize>,
    left: Arc<AtomicUsize>,
    agents: watch::Sender<Option<Value>>,
    screen: Arc<Mutex<String>>,
    ended: Arc<AtomicBool>,
    opened: Arc<AtomicUsize>,
    opens: Arc<Mutex<Vec<Value>>>,
    session: watch::Sender<Session>,
    writing: watch::Sender<Vec<(String, u64, String)>>,
    asked_from: Arc<Mutex<Vec<AskedFrom>>>,
    viewed: Arc<Mutex<Vec<Value>>>,
    sent_files: watch::Sender<Value>,
    sent_bytes: Arc<Mutex<Vec<u8>>>,
    sent_asked: Arc<Mutex<Vec<u64>>>,
    earlier: Arc<Mutex<Option<(Value, u64)>>>,
    asked_earlier: Arc<Mutex<Vec<Value>>>,
    before: Arc<Mutex<Option<u64>>>,
    on_unpair: Arc<Mutex<Option<OnUnpair>>>,
}

impl Desk {
    /// The computer `n`, answering on this machine: one agent of its waits on the person, one is
    /// at work; its terminal is 100 by 30, held by Sam, until the phone is given its keyboard. It
    /// does not list its agents.
    pub async fn start(n: u8) -> Self {
        let reach = Reach {
            relays: vec![],
            lookup: None,
            mdns: false,
        };
        let alpns = vec![hive_net::ws::ALPN.to_vec()];
        let endpoint = hive_net::net::endpoint(key(n), &reach, alpns)
            .await
            .unwrap();
        let port = endpoint
            .bound_sockets()
            .iter()
            .find(|a| a.is_ipv4())
            .unwrap()
            .port();
        let desk = Self {
            id: key(n).public().to_string(),
            port,
            endpoint: endpoint.clone(),
            told: Arc::default(),
            dialled: Arc::default(),
            closed: Arc::default(),
            answered: Arc::default(),
            left: Arc::default(),
            agents: watch::Sender::new(None),
            screen: Arc::new(Mutex::new("Hello from the agent — ready".into())),
            ended: Arc::default(),
            opened: Arc::default(),
            opens: Arc::default(),
            session: watch::Sender::new(Session {
                id: SESSION.into(),
                said: vec![],
            }),
            writing: watch::Sender::new(vec![]),
            asked_from: Arc::default(),
            viewed: Arc::default(),
            sent_files: watch::Sender::new(json!([])),
            sent_bytes: Arc::default(),
            sent_asked: Arc::default(),
            earlier: Arc::default(),
            asked_earlier: Arc::default(),
            before: Arc::default(),
            connections: Arc::default(),
            on_unpair: Arc::default(),
        };
        let serving = Serving {
            told: desk.told.clone(),
            answered: desk.answered.clone(),
            left: desk.left.clone(),
            agents: desk.agents.clone(),
            screen: desk.screen.clone(),
            ended: desk.ended.clone(),
            opened: desk.opened.clone(),
            opens: desk.opens.clone(),
            session: desk.session.clone(),
            writing: desk.writing.clone(),
            asked_from: desk.asked_from.clone(),
            viewed: desk.viewed.clone(),
            sent_files: desk.sent_files.clone(),
            sent_bytes: desk.sent_bytes.clone(),
            sent_asked: desk.sent_asked.clone(),
            earlier: desk.earlier.clone(),
            asked_earlier: desk.asked_earlier.clone(),
            before: desk.before.clone(),
            on_unpair: desk.on_unpair.clone(),
        };
        let (dialled, closed) = (desk.dialled.clone(), desk.closed.clone());
        let connections = desk.connections.clone();
        tokio::spawn(async move {
            while let Some(incoming) = endpoint.accept().await {
                let Ok(connection) = incoming.await else {
                    continue;
                };
                dialled.fetch_add(1, Ordering::SeqCst);
                connections.lock().unwrap().push(connection.clone());
                let (closed, serving) = (closed.clone(), serving.clone());
                tokio::spawn(async move {
                    serve(&connection, serving).await;
                    connection.closed().await;
                    closed.fetch_add(1, Ordering::SeqCst);
                });
            }
        });
        desk
    }

    /// As the phone unpairs itself, the computer does `then` before it answers.
    pub fn on_unpair(&self, then: OnUnpair) {
        *self.on_unpair.lock().unwrap() = Some(then);
    }

    /// The computer is gone: off, or off the network.
    pub async fn stop(&self) {
        self.endpoint.close().await;
    }

    /// Every connection the phone made drops, as when the network goes for a moment.
    pub fn drop_connections(&self) {
        for connection in self.connections.lock().unwrap().drain(..) {
            connection.close(0u32.into(), b"dropped");
        }
    }

    /// The agent says `entry`, which goes as far as `cursor` into its session's file.
    pub fn say(&self, cursor: u64, entry: Value) {
        self.session
            .send_modify(|now| now.said.push((cursor, entry)));
    }

    /// The agent writes the next piece of `message`.
    pub fn write(&self, message: &str, text: &str) {
        self.writing
            .send_modify(|now| match now.iter_mut().find(|(id, ..)| id == message) {
                Some((_, parts, whole)) => {
                    *parts += 1;
                    whole.push_str(text);
                }
                None => now.push((message.into(), 1, text.into())),
            });
    }

    /// As `say`, what it wrote as `message` whole.
    pub fn say_written(&self, cursor: u64, entry: Value, message: &str) {
        self.writing.send_if_modified(|now| {
            now.retain(|(id, ..)| id != message);
            false
        });
        self.say(cursor, entry);
    }

    /// The agent begins the session `id` (`/clear`): its file, once the computer finds it, holds
    /// `said`.
    pub fn begin(&self, id: &str, said: Vec<(u64, Value)>) {
        let id = id.to_string();
        self.session.send_replace(Session { id, said });
    }

    /// The `api` notices the phone sent, by method and params, without when.
    pub fn notices(&self) -> Vec<Value> {
        let told = self.told.lock().unwrap();
        told.iter().map(|(_, notice)| notice.clone()).collect()
    }

    /// What the phone told of the views it showed, `view.*`, each as `[method, params]`.
    pub fn viewed(&self) -> Vec<Value> {
        let viewed = self.viewed.lock().unwrap();
        let shown = viewed.iter().map(|m| json!([m["method"], m["params"]]));
        shown.collect()
    }
}

/// Answer each stream the phone opens on `connection`, until it closes.
async fn serve(connection: &Connection, serving: Serving) {
    let phone = format!("peer:{}", connection.remote_id());
    while let Ok((send, mut recv)) = connection.accept_bi().await {
        let (phone, serving) = (phone.clone(), serving.clone());
        tokio::spawn(async move {
            match read_frame(&mut recv).await.ok().flatten().as_deref() {
                Some(b"device") => device(send, recv, &serving).await,
                Some(b"agents") => agents(send, recv, &serving).await,
                Some(b"api") => {
                    api(send, recv, &phone, &serving).await;
                    serving.left.fetch_add(1, Ordering::SeqCst);
                }
                _ => {}
            }
        });
    }
}

/// The `device` stream, as the app answers it: what needs the person, the workspaces it holds, the
/// person's other devices, unpairing, and where to tell the phone.
async fn device(mut send: SendStream, mut recv: RecvStream, serving: &Serving) {
    while let Ok(Some(frame)) = read_frame(&mut recv).await {
        let asked: Value = serde_json::from_slice(&frame).unwrap();
        let answer = match asked["t"].as_str() {
            Some("needs") => json!({ "t": "needs", "working": 1, "needs": [{
                "workspace": WORKSPACE, "name": "api", "tile": TILE, "agent": "Editing Nav.tsx",
                "kind": "permission", "since": 1_790_000_000_000u64, "decide": true,
            }] }),
            Some("workspaces") => json!({ "t": "workspaces", "workspaces": [
                { "workspace": WORKSPACE, "name": "api", "repo": "/home/priya/api" },
            ] }),
            Some("devices") => json!({ "t": "devices", "devices": [],
                "profile": { "name": "Priya", "color": "#aa3366" } }),
            Some("unpair") => {
                let then = serving.on_unpair.lock().unwrap().clone();
                if let Some(then) = then {
                    then().await;
                }
                json!({ "t": "unpair", "ok": true })
            }
            // Where to tell the phone: a subscription is taken, anything else refused.
            Some("push") if asked["endpoint"].is_string() => json!({ "t": "push", "ok": true }),
            Some("push") => {
                json!({ "t": "push", "ok": false, "error": "not a push subscription" })
            }
            _ => continue,
        };
        let _ = write_frame(&mut send, answer.to_string().as_bytes()).await;
        if asked["t"] == "needs" {
            serving.answered.fetch_add(1, Ordering::SeqCst);
        }
    }
}

/// The `agents` stream, followed: the list now, and again each time it changes, until the phone
/// lets go; closed at once by a computer that does not list its agents.
async fn agents(mut send: SendStream, mut recv: RecvStream, serving: &Serving) {
    let mut listed = serving.agents.subscribe();
    if listed.borrow().is_none() {
        return;
    }
    let Ok(Some(_follow)) = read_frame(&mut recv).await else {
        return;
    };
    loop {
        let list = listed.borrow_and_update().clone();
        if let Some(list) = list {
            if write_frame(&mut send, list.to_string().as_bytes())
                .await
                .is_err()
            {
                return;
            }
        }
        tokio::select! {
            changed = listed.changed() => if changed.is_err() { return },
            // The phone sends nothing more: its end of the stream closes as it lets go.
            _ = read_frame(&mut recv) => return,
        }
    }
}

/// The `api` stream of the workspace: its terminal's keyboard, size and screen as the phone opens
/// it, or none when its session ended, or, of a tile `REFUSED`, refused; its keyboard given to the
/// phone, `phone`, as it asks; what
/// the phone types kept; and the session's end once it types Ctrl-C. Or its agent's conversation.
/// Or its community view, opened, posted to and shown on another screen (`view`).
async fn api(mut send: SendStream, mut recv: RecvStream, phone: &str, serving: &Serving) {
    let session = format!("hm:{TILE}");
    let Ok(Some(_open)) = read_frame(&mut recv).await else {
        return;
    };
    // The screen each view session opened on this stream is shown on.
    let mut screens = std::collections::BTreeMap::new();
    while let Ok(Some(frame)) = read_frame(&mut recv).await {
        let message: Value = serde_json::from_slice(&frame).unwrap();
        if message["method"] == "agent.conversation" {
            return converse(send, recv, &message, serving).await;
        }
        if message["method"] == "agent.files" {
            return sent_files(send, recv, &message, serving).await;
        }
        let mut out = vec![];
        if message["method"] == "agent.filePiece" {
            let at = message["params"][1].as_u64().unwrap();
            serving.sent_asked.lock().unwrap().push(at);
            let bytes = serving.sent_bytes.lock().unwrap().clone();
            let start = (at as usize).min(bytes.len());
            let piece = &bytes[start..(start + 1024).min(bytes.len())];
            out.push(json!({ "id": message["id"], "result": {
                "data": base64::engine::general_purpose::STANDARD.encode(piece), "size": bytes.len(),
            } }));
        } else if message["method"] == "agent.conversationBefore" {
            serving
                .asked_earlier
                .lock()
                .unwrap()
                .push(message["params"].clone());
            let page = serving.earlier.lock().unwrap().clone().unwrap();
            out.push(
                json!({ "id": message["id"], "result": { "entries": page.0, "before": page.1 } }),
            );
        } else if message["method"]
            .as_str()
            .is_some_and(|m| m.starts_with("view."))
        {
            let opened = {
                let mut viewed = serving.viewed.lock().unwrap();
                viewed.push(message.clone());
                viewed.iter().filter(|m| m["method"] == "view.open").count()
            };
            out = view(&message, &mut screens, opened);
        } else if message["method"] == "terminal.open" && message["params"][0]["tile"] == REFUSED {
            out.push(json!({ "id": message["id"], "error": {
                "code": "FORBIDDEN", "message": "not yours to watch",
            } }));
        } else if message["method"] == "people.answer" {
            // The question it asked of the phone is the 7th; any other was answered already.
            serving
                .told
                .lock()
                .unwrap()
                .push((Instant::now(), message.clone()));
            let answered = message["params"][1] == 7;
            out.push(json!({ "id": message["id"], "result": { "answered": answered } }));
        } else if let Some(id) = message.get("id") {
            let mut pid = 1;
            if message["method"] == "terminal.open" {
                serving.opened.fetch_add(1, Ordering::SeqCst);
                serving
                    .opens
                    .lock()
                    .unwrap()
                    .push(message["params"][0].clone());
                if serving.ended.load(Ordering::SeqCst) {
                    pid = -1;
                } else {
                    let sam = json!({ "id": "peer:sam", "person": "s", "name": "Sam" });
                    let screen = serving.screen.lock().unwrap().clone();
                    out.push(json!([
                        { "event": "terminal.keyboard", "params": [session, sam] },
                        { "event": "terminal.size", "params": [session, 100, 30] },
                        { "event": "terminal.data", "params": [session, screen] },
                    ]));
                }
            }
            out.push(json!({ "id": id, "result": { "pid": pid, "joined": pid > 0 } }));
        } else {
            serving
                .told
                .lock()
                .unwrap()
                .push((Instant::now(), message.clone()));
            if message["method"] == "terminal.keyboard.ask" {
                let holder = json!({ "id": phone, "person": "p", "name": "Priya's phone" });
                out.push(json!({ "event": "terminal.keyboard", "params": [session, holder] }));
            }
            if message["params"][1] == "\x03" {
                out.push(json!({ "event": "terminal.exit", "params": [session, { "code": 3 }] }));
            }
        }
        for frame in out {
            if write_frame(&mut send, frame.to_string().as_bytes())
                .await
                .is_err()
            {
                return;
            }
        }
    }
}

/// What the computer's view host answers `message`, a `view.*` call or notice, and says of it: its
/// page, with the policy to serve it under (`PAGE`, `POLICY`), or as a device of before served it,
/// with none (`old.html`); the view opened, `VIEW` alone, its session named by how many were opened
/// (`opened`, this one among them), and shown on the screen given (`screens`, each session's);
/// told it is shown there once it posts that it is ready, and each change to it after; told back,
/// in a message of its own, what else it posts; disabled once it posts `{"type": "flood"}`; and
/// closed.
fn view(
    message: &Value,
    screens: &mut std::collections::BTreeMap<String, Value>,
    opened: usize,
) -> Vec<Value> {
    let (id, params) = (&message["id"], &message["params"]);
    let said =
        |session: &Value, what: Value| json!({ "event": "view.said", "params": [session, what] });
    let hello = |session: &Value, screen: &Value| {
        let viewport = json!({ "w": screen["w"], "h": screen["h"] });
        said(
            session,
            json!({ "type": "hello", "viewport": viewport, "theme": screen["theme"] }),
        )
    };
    let page = |policy: Option<&str>| {
        use base64::Engine;
        let data = base64::engine::general_purpose::STANDARD.encode(PAGE);
        let mut file = json!({ "data": data, "type": "text/html; charset=utf-8" });
        if let Some(policy) = policy {
            file["csp"] = json!(policy);
        }
        json!({ "id": id, "result": file })
    };
    match message["method"].as_str().unwrap_or_default() {
        "view.file" if params[1] == "old.html" => vec![page(None)],
        "view.file" => vec![page(Some(POLICY))],
        "view.open" if params[0] != VIEW => vec![json!({ "id": id, "error": {
            "code": "BAD_REQUEST", "message": format!("no view {} here works on a phone", params[0].as_str().unwrap_or_default()),
        } })],
        "view.open" => {
            let session = format!("v{opened}");
            screens.insert(session.clone(), params[2].clone());
            vec![json!({ "id": id, "result": { "session": session } })]
        }
        "view.post" if params[1]["type"] == "ready" => {
            let screen = screens.get(params[0].as_str().unwrap_or_default());
            vec![hello(&params[0], screen.unwrap_or(&Value::Null))]
        }
        "view.post" if params[1]["type"] == "flood" => {
            vec![json!({ "event": "view.ended", "params": [params[0], FLOODED] })]
        }
        "view.post" => vec![said(&params[0], json!({ "type": "echo", "of": params[1] }))],
        "view.screen" => {
            screens.insert(
                params[0].as_str().unwrap_or_default().into(),
                params[1].clone(),
            );
            let (w, h) = (&params[1]["w"], &params[1]["h"]);
            vec![said(
                &params[0],
                json!({ "type": "resize", "w": w, "h": h }),
            )]
        }
        "view.close" => vec![json!({ "id": id, "result": { "closed": true } })],
        _ => vec![],
    }
}

/// `agent.files`, `asked`: the list as it stands, then whole as it changes, until the phone lets go.
async fn sent_files(mut send: SendStream, mut recv: RecvStream, asked: &Value, serving: &Serving) {
    let mut files = serving.sent_files.subscribe();
    let first = files.borrow_and_update().clone();
    let answer = json!({ "id": asked["id"], "result": { "files": first } });
    if write_frame(&mut send, answer.to_string().as_bytes())
        .await
        .is_err()
    {
        return;
    }
    loop {
        tokio::select! {
            changed = files.changed() => if changed.is_err() { return },
            _ = read_frame(&mut recv) => return,
        }
        let now = files.borrow_and_update().clone();
        let event = json!({ "event": "agent.filesChanged", "params": [TILE, now] });
        let other = json!({ "event": "agent.filesChanged", "params": ["another", []] });
        if write_frame(&mut send, json!([other, event]).to_string().as_bytes())
            .await
            .is_err()
        {
            return;
        }
    }
}

/// `agent.conversation`, `asked`: of its tile, what was said after the cursor given in the session
/// it names, or the last of the session now when it names another (all of it here), then each
/// entry as it is said, and the last of each session the agent begins, until the phone lets go; of
/// any other tile, refused.
async fn converse(mut send: SendStream, mut recv: RecvStream, asked: &Value, serving: &Serving) {
    let id = &asked["id"];
    if asked["params"][0] != TILE {
        let refused = json!({ "id": id,
            "error": { "code": "not_found", "message": "no agent runs there" } });
        let _ = write_frame(&mut send, refused.to_string().as_bytes()).await;
        let _ = read_frame(&mut recv).await;
        return;
    }
    let from = match (asked["params"][1].as_u64(), asked["params"][2].as_str()) {
        (Some(cursor), Some(session)) => Some((session.to_string(), cursor)),
        _ => None,
    };
    serving.asked_from.lock().unwrap().push(from.clone());
    let mut session = serving.session.subscribe();
    let (mut following, entries, mut at) = {
        let now = session.borrow_and_update();
        let cursor = from.filter(|(asked, _)| *asked == now.id).map(|(_, at)| at);
        let (entries, at) = after(&now.said, cursor);
        (now.id.clone(), entries, at)
    };
    let mut writing = serving.writing.subscribe();
    let mut told = writing.borrow_and_update().clone();
    let mut answer = json!({ "id": id,
        "result": { "entries": entries, "cursor": at, "session": following } });
    if !told.is_empty() {
        let being = told.iter();
        answer["result"]["writing"] = being
            .map(|(id, parts, text)| json!({ "message": id, "parts": parts, "text": text }))
            .collect();
    }
    if let (None, Some(before)) = (
        &serving.asked_from.lock().unwrap().last().cloned().flatten(),
        *serving.before.lock().unwrap(),
    ) {
        answer["result"]["before"] = json!(before);
    }
    if write_frame(&mut send, answer.to_string().as_bytes())
        .await
        .is_err()
    {
        return;
    }
    loop {
        tokio::select! {
            changed = session.changed() => if changed.is_err() { return },
            _ = writing.changed() => {
                let now = writing.borrow_and_update().clone();
                for (id, parts, text) in &now {
                    let before = told.iter().find(|(t, ..)| t == id);
                    let (had, from) = before.map_or((0, 0), |(_, n, t)| (*n, t.len()));
                    if *parts == had {
                        continue;
                    }
                    let piece = json!({ "message": id, "part": had, "text": text[from..] });
                    let event = json!([{ "event": "agent.writing", "params": [TILE, piece] }]);
                    if write_frame(&mut send, event.to_string().as_bytes()).await.is_err() {
                        return;
                    }
                }
                told = now;
                continue;
            }
            // The phone sends nothing more: its end of the stream closes as it lets go.
            _ = read_frame(&mut recv) => return,
        }
        let (now, entries, now_at) = {
            let now = session.borrow_and_update();
            let from = (now.id == following).then_some(at);
            let (entries, at) = after(&now.said, from);
            (now.id.clone(), entries, at)
        };
        if entries.is_empty() && now == following {
            continue;
        }
        (following, at) = (now, now_at);
        told = serving.writing.borrow().clone();
        let still: Vec<&String> = told.iter().map(|(id, ..)| id).collect();
        let event =
            json!([{ "event": "agent.said", "params": [TILE, entries, at, following, still] }]);
        if write_frame(&mut send, event.to_string().as_bytes())
            .await
            .is_err()
        {
            return;
        }
    }
}

/// What was said after `from` (all of it, without), and how far into the file it goes.
fn after(said: &[(u64, Value)], from: Option<u64>) -> (Vec<Value>, u64) {
    let after: Vec<&(u64, Value)> = said
        .iter()
        .filter(|(at, _)| from.is_none_or(|from| *at > from))
        .collect();
    let at = after.last().map_or(from.unwrap_or(0), |(at, _)| *at);
    (after.into_iter().map(|(_, e)| e.clone()).collect(), at)
}

/// Wait until `done`, checking every 20 ms, for `within` at most: whether it came.
pub async fn until(within: Duration, mut done: impl FnMut() -> bool) -> bool {
    let deadline = Instant::now() + within;
    while Instant::now() < deadline {
        if done() {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    done()
}
