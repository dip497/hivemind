//! What an agent and the person said to each other (spec/agents.md "Conversation", M5): the phone
//! asks the device that runs the agent, which reads the agent's session file, and is answered
//! what it says so far, then sent each piece written to it, until the phone stops. Held to
//! `conformance/conversation.json`.

use std::ops::Not;

use anyhow::{Context, Result};
use iroh::endpoint::Connection;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};

use crate::workspace::Workspace;

/// A tool the agent used, and what its use is about.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Tool {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub about: Option<String>,
}

/// What a tool gave back.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ToolResult {
    pub of: String,
    pub text: String,
    #[serde(
        default,
        deserialize_with = "only_true",
        skip_serializing_if = "Not::not"
    )]
    pub error: bool,
}

/// A line the agent's own program wrote into the conversation, in the person's words: `quiet` when
/// it should barely register; `detail`, what it says more, once opened.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Notice {
    pub text: String,
    #[serde(
        default,
        deserialize_with = "only_true",
        skip_serializing_if = "Not::not"
    )]
    pub quiet: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

/// One thing said: by the person, by the agent (its text, in markdown, or a tool it used), by a
/// tool (what it gave back), or by the agent's own program (a notice).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    pub id: String,
    /// When, ms since the epoch.
    pub at: u64,
    /// `person`, `agent`, `tool` or `program`.
    pub who: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool: Option<Tool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<ToolResult>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notice: Option<Notice>,
}

impl Entry {
    /// Whether it says what its `who` says: the person's text, the agent's text or tool, a tool's
    /// result, its program's notice.
    fn whole(&self) -> bool {
        let (text, tool, result, notice) = (
            self.text.is_some(),
            self.tool.is_some(),
            self.result.is_some(),
            self.notice.is_some(),
        );
        match self.who.as_str() {
            "person" => text && !tool && !result && !notice,
            "agent" => text != tool && !result && !notice,
            "tool" => result && !text && !tool && !notice,
            "program" => notice && !text && !tool && !result,
            _ => false,
        }
    }
}

/// `true` as itself; anything else as not said.
fn only_true<'de, D: Deserializer<'de>>(said: D) -> Result<bool, D::Error> {
    Ok(Value::deserialize(said)? == Value::Bool(true))
}

/// The entries in `entries` the phone can read, in the order sent.
pub fn read_entries(entries: &Value) -> Vec<Entry> {
    entries
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|e| serde_json::from_value::<Entry>(e.clone()).ok())
                .filter(Entry::whole)
                .collect()
        })
        .unwrap_or_default()
}

/// A piece of a conversation as a device sends it: its entries, how far into its session's file
/// they go, and that session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Piece {
    pub entries: Vec<Entry>,
    pub cursor: u64,
    pub session: String,
    /// Where what was said earlier ends, in the answer to asking from no cursor: 0 when nothing was.
    pub before: Option<u64>,
    /// What the agent is writing now, in markdown, as far as it came; empty when nothing. A piece
    /// with no entries says only this.
    pub writing: String,
}

/// A message the agent is writing (spec/agents.md "Conversation"): its text, of `parts` pieces.
#[derive(Debug, Clone, Deserialize)]
struct BeingWritten {
    message: String,
    parts: u64,
    text: String,
}

/// The next piece of a message the agent is writing.
#[derive(Debug, Clone, Deserialize)]
struct NextPart {
    message: String,
    part: u64,
    text: String,
}

/// What the agent is writing, kept in step with the device: as its answer says it, then each piece
/// after, until the session file has the message.
#[derive(Default)]
struct Writing {
    answered: bool,
    early: Vec<Value>,
    messages: Vec<BeingWritten>,
}

impl Writing {
    /// The answer came: `now`, then the pieces that came before it, as far as they go on from it.
    fn answered(&mut self, now: Option<&Value>) {
        self.answered = true;
        self.messages = now
            .and_then(|now| serde_json::from_value(now.clone()).ok())
            .unwrap_or_default();
        for piece in std::mem::take(&mut self.early) {
            self.wrote(&piece);
        }
    }

    /// The next piece, or null: nothing is being written. One that does not go on from what was
    /// told is left out: the finished message has it.
    fn wrote(&mut self, piece: &Value) {
        if !self.answered {
            return self.early.push(piece.clone());
        }
        if piece.is_null() {
            return self.messages.clear();
        }
        let Ok(next) = serde_json::from_value::<NextPart>(piece.clone()) else {
            return;
        };
        match self.messages.iter_mut().find(|m| m.message == next.message) {
            Some(m) if m.parts == next.part => {
                m.text.push_str(&next.text);
                m.parts += 1;
            }
            None if next.part == 0 => self.messages.push(BeingWritten {
                message: next.message,
                parts: 1,
                text: next.text,
            }),
            _ => {}
        }
    }

    /// Only the messages `still` names are being written now: none, when it is left out.
    fn keep(&mut self, still: Option<&Value>) {
        let still = still.and_then(Value::as_array);
        self.messages.retain(|m| {
            still.is_some_and(|ids| ids.iter().any(|id| id.as_str() == Some(&m.message)))
        });
    }

    fn text(&self) -> String {
        let texts: Vec<&str> = self.messages.iter().map(|m| m.text.trim()).collect();
        texts.join("\n\n").trim().to_string()
    }
}

/// A page of what was said earlier: its entries, and where what was said before them ends.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Earlier {
    pub entries: Vec<Entry>,
    pub before: u64,
}

/// What the agent of `tile` said in its session `session` just before byte `before`, through
/// `workspace`.
pub async fn earlier(
    connection: &Connection,
    workspace: &str,
    tile: &str,
    session: &str,
    before: u64,
) -> Result<Earlier> {
    let mut w = Workspace::open(connection, workspace).await?;
    let answer = w
        .call("agent.conversationBefore", json!([tile, session, before]))
        .await?;
    let page_before = answer
        .get("before")
        .and_then(Value::as_u64)
        .context("the device did not say where this page begins")?;
    if page_before >= before {
        anyhow::bail!("the device sent a page that does not go back");
    }
    Ok(Earlier {
        entries: read_entries(&answer["entries"]),
        before: page_before,
    })
}

/// What the phone was handed of a conversation it follows, so that each piece is handed in order
/// and once: the pieces sent before the answer, after it; in a session, none that goes no further
/// than one handed already. A session begun since is handed whatever its cursors.
#[derive(Default)]
struct Handed {
    answered: bool,
    early: Vec<Piece>,
    last: Option<(String, u64)>,
}

impl Handed {
    /// The answer came: it, then what came before it, as far as they are new.
    fn answered(&mut self, answer: Piece) -> Vec<Piece> {
        self.answered = true;
        let early = std::mem::take(&mut self.early);
        std::iter::once(answer)
            .chain(early)
            .filter_map(|p| self.fresh(p))
            .collect()
    }

    /// A piece came: to hand now, if it is new, or once the answer has come.
    fn sent(&mut self, piece: Piece) -> Option<Piece> {
        if !self.answered {
            self.early.push(piece);
            return None;
        }
        self.fresh(piece)
    }

    /// `piece`, unless it goes no further in its session than one handed already.
    fn fresh(&mut self, piece: Piece) -> Option<Piece> {
        let stale = self
            .last
            .as_ref()
            .is_some_and(|(session, at)| *session == piece.session && piece.cursor < *at);
        if stale {
            return None;
        }
        self.last = Some((piece.session.clone(), piece.cursor));
        Some(piece)
    }
}

/// A tool use unfolded (spec/agents.md 0.9): its name, what it is about and its input whole, and
/// what it gave back once it has; `truncated` when the device cut any of them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Unfolded {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub about: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<Given>,
    #[serde(
        default,
        deserialize_with = "only_true",
        skip_serializing_if = "Not::not"
    )]
    pub truncated: bool,
}

/// What an unfolded tool gave back.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Given {
    pub text: String,
    #[serde(
        default,
        deserialize_with = "only_true",
        skip_serializing_if = "Not::not"
    )]
    pub error: bool,
}

/// The tool use `id` of the agent of `tile` in `workspace`, unfolded, as the device that holds it
/// reads it from its conversation.
pub async fn tool(
    connection: &Connection,
    workspace: &str,
    tile: &str,
    id: &str,
) -> Result<Unfolded> {
    let mut w = Workspace::open(connection, workspace).await?;
    let answer = w.call("agent.tool", json!([tile, id])).await?;
    serde_json::from_value(answer).context("the device unfolded the tool in a way not understood")
}

/// Follow the conversation of the agent of `tile` in `workspace`, on `connection` to the device
/// that holds it, from the cursor in the session `from` names (none, or a session the agent keeps
/// no more: the last of it): `said` is handed each piece, in order and once, and what the agent is
/// writing as it changes, until the device closes the stream. A session the agent begins since
/// comes from the last of it.
pub async fn follow(
    connection: &Connection,
    workspace: &str,
    tile: &str,
    from: Option<(&str, u64)>,
    mut said: impl FnMut(Piece),
) -> Result<()> {
    let mut w = Workspace::open(connection, workspace).await?;
    let params = match from {
        Some((session, cursor)) => json!([tile, cursor, session]),
        None => json!([tile]),
    };
    let asked = w.ask("agent.conversation", params).await?;
    let mut handed = Handed::default();
    let mut writing = Writing::default();
    loop {
        let Some(message) = crate::workspace::read_message(&mut w.recv).await? else {
            return Ok(());
        };
        if message.get("id").and_then(Value::as_u64) == Some(asked) {
            let answer = crate::workspace::result_of(message)?;
            let cursor = answer
                .get("cursor")
                .and_then(Value::as_u64)
                .context("the device did not say how far the conversation goes")?;
            let session = answer.get("session").and_then(Value::as_str);
            writing.answered(answer.get("writing"));
            let piece = Piece {
                entries: read_entries(&answer["entries"]),
                cursor,
                session: session.unwrap_or_default().to_string(),
                before: answer.get("before").and_then(Value::as_u64),
                writing: String::new(),
            };
            let pieces = handed.answered(piece).into_iter();
            pieces
                .map(|piece| Piece {
                    writing: writing.text(),
                    ..piece
                })
                .for_each(&mut said);
            continue;
        }
        let events = match message {
            Value::Array(events) => events,
            m => vec![m],
        };
        for e in events {
            let event = e.get("event").and_then(Value::as_str);
            let params = e.get("params").and_then(Value::as_array);
            let at = |i: usize| params.and_then(|p| p.get(i));
            if event == Some("agent.writing") {
                if at(0).and_then(Value::as_str) != Some(tile) {
                    continue;
                }
                let was = writing.text();
                writing.wrote(at(1).unwrap_or(&Value::Null));
                if let (true, Some((session, cursor))) = (writing.text() != was, &handed.last) {
                    said(Piece {
                        entries: vec![],
                        cursor: *cursor,
                        session: session.clone(),
                        before: None,
                        writing: writing.text(),
                    });
                }
                continue;
            }
            if event != Some("agent.said") {
                continue;
            }
            let (Some(about), Some(cursor), Some(session)) = (
                at(0).and_then(Value::as_str),
                at(2).and_then(Value::as_u64),
                at(3).and_then(Value::as_str),
            ) else {
                continue;
            };
            if about != tile {
                continue;
            }
            writing.keep(at(4));
            let piece = Piece {
                entries: read_entries(at(1).unwrap_or(&Value::Null)),
                cursor,
                session: session.to_string(),
                before: None,
                writing: writing.text(),
            };
            handed.sent(piece).into_iter().for_each(&mut said);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn piece(n: u64, cursor: u64, session: &str) -> Piece {
        Piece {
            entries: vec![Entry {
                id: format!("u{n}"),
                at: n,
                who: "person".into(),
                text: Some(format!("prompt {n}")),
                tool: None,
                result: None,
                notice: None,
            }],
            cursor,
            session: session.into(),
            before: None,
            writing: String::new(),
        }
    }

    #[test]
    fn what_is_being_written_grows_piece_by_piece_and_goes_with_the_messages_the_device_still_names(
    ) {
        let part = |message: &str, part: u64, text: &str| json!({ "message": message, "part": part, "text": text });
        let mut writing = Writing::default();
        // Sent before the answer: one the answer has already, and the next.
        writing.wrote(&part("m1", 1, "two\n"));
        writing.wrote(&part("m1", 2, "three\n"));
        writing.answered(Some(
            &json!([{ "message": "m1", "parts": 2, "text": "one\ntwo\n" }]),
        ));
        assert_eq!(writing.text(), "one\ntwo\nthree");
        // One that skips a piece, and a message heard only from its middle, are left out.
        writing.wrote(&part("m1", 4, "five"));
        writing.wrote(&part("m3", 1, "its second"));
        writing.wrote(&part("m2", 0, "Next."));
        assert_eq!(writing.text(), "one\ntwo\nthree\n\nNext.");
        writing.keep(Some(&json!(["m2"])));
        assert_eq!(writing.text(), "Next.");
        writing.keep(None);
        assert_eq!(writing.text(), "");
        writing.wrote(&part("m4", 0, "Failed"));
        writing.wrote(&Value::Null);
        assert_eq!(writing.text(), "");
    }

    fn cursors(pieces: &[Piece]) -> Vec<(u64, &str)> {
        pieces
            .iter()
            .map(|p| (p.cursor, p.session.as_str()))
            .collect()
    }

    #[test]
    fn what_a_device_sent_before_its_answer_is_handed_after_it_and_nothing_twice_in_a_session() {
        let mut handed = Handed::default();
        assert_eq!(handed.sent(piece(3, 300, "s1")), None);
        let first = handed.answered(piece(1, 200, "s1"));
        assert_eq!(cursors(&first), [(200, "s1"), (300, "s1")]);
        assert_eq!(
            handed.sent(piece(2, 250, "s1")),
            None,
            "older than one handed"
        );
        assert_eq!(handed.sent(piece(4, 400, "s1")), Some(piece(4, 400, "s1")));
    }

    #[test]
    fn a_session_begun_since_is_handed_from_its_start_its_cursors_its_own() {
        let mut handed = Handed::default();
        let _ = handed.answered(piece(1, 900, "s1"));
        assert_eq!(handed.sent(piece(5, 120, "s2")), Some(piece(5, 120, "s2")));
        assert_eq!(handed.sent(piece(6, 100, "s2")), None);
        assert_eq!(handed.sent(piece(7, 160, "s2")), Some(piece(7, 160, "s2")));
    }
}
