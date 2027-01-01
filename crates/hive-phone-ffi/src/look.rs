//! How the person's computer looks, for the app to look the same (docs/design/phone-look-2026-11-01.md):
//! its colours, its terminal's and its wallpaper, whose files are asked of it.

use std::collections::HashMap;

use hive_phone::{home, views};

use crate::{on_runtime, phone::Phone, view::ViewFile, PhoneError};

/// How `device` looks: dark or light, its colours by token and its terminal's, each `#rrggbb`, and
/// its wallpaper; `workspace`, one it holds, to ask the wallpaper's files through.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct ComputerLook {
    pub device: String,
    pub workspace: Option<String>,
    pub dark: bool,
    pub colors: HashMap<String, String>,
    pub terminal: TerminalLook,
    pub wallpaper: Wallpaper,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TerminalLook {
    pub background: String,
    pub foreground: String,
    pub cursor: String,
    pub selection: String,
    /// The 16 standard colours.
    pub ansi: Vec<String>,
}

/// The wallpaper: a built-in scene's name (`none` for none), `image`, `video`, or a package's live
/// wallpaper (`@owner/package/name`); brightness and tints in percent, a tint none while what it
/// covers is not see-through.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct Wallpaper {
    pub kind: String,
    pub colour: bool,
    pub brightness: u8,
    pub motion: bool,
    pub panel_tint: Option<u8>,
    pub content_tint: Option<u8>,
    /// Which photo or video it is, to ask for it and to keep it by.
    pub revision: Option<String>,
}

impl ComputerLook {
    fn of(device: &str, held: &home::Home) -> Option<Self> {
        let look = held.look.clone()?;
        let (t, w) = (look.terminal, look.wallpaper);
        Some(Self {
            device: device.to_string(),
            workspace: held
                .rows
                .keys()
                .find_map(|key| key.strip_prefix("w:"))
                .map(str::to_string),
            dark: look.mode == "dark",
            colors: look.colors.into_iter().collect(),
            terminal: TerminalLook {
                background: t.background,
                foreground: t.foreground,
                cursor: t.cursor,
                selection: t.selection,
                ansi: t.ansi,
            },
            wallpaper: Wallpaper {
                kind: w.kind,
                colour: w.colour,
                brightness: w.brightness,
                motion: w.motion,
                panel_tint: w.glass,
                content_tint: w.content_tint,
                revision: w.media.map(|m| m.revision),
            },
        })
    }
}

#[uniffi::export]
impl Phone {
    /// How the first of the person's computers that says so looks; none while none has said. To
    /// read again when the overview changes.
    pub fn look(&self) -> Option<ComputerLook> {
        let homes = self.connections.homes();
        homes
            .iter()
            .find_map(|(seen, held)| ComputerLook::of(&seen.with.device, held))
    }

    /// The photo or video `device` has for its wallpaper, while it is still `revision`.
    pub async fn wallpaper_media(
        &self,
        device: String,
        workspace: String,
        revision: String,
    ) -> Result<Vec<u8>, PhoneError> {
        let connections = self.connections.clone();
        on_runtime(async move {
            let connection = connections.holding(&device, &workspace).await?;
            let (bytes, _) =
                views::wallpaper_media(&connection, &workspace, &revision, |_, _| {}).await?;
            Ok(bytes)
        })
        .await
    }

    /// The file at `path` of the live wallpaper `device` draws now, served as a view's is.
    pub async fn wallpaper_file(
        &self,
        device: String,
        workspace: String,
        path: String,
    ) -> Result<ViewFile, PhoneError> {
        let connections = self.connections.clone();
        on_runtime(async move {
            let connection = connections.holding(&device, &workspace).await?;
            let file = views::wallpaper_file(&connection, &workspace, &path).await?;
            Ok(ViewFile {
                data: file.bytes,
                mime: file.mime,
                csp: file.csp,
            })
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_computer_that_says_how_it_looks_gives_it_with_a_workspace_to_ask_its_files_through() {
        let mut held = home::Home::default();
        assert_eq!(ComputerLook::of("desk", &held), None);
        let ansi = vec!["#111111"; 16];
        held.apply(&json!({
            "t": "home",
            "layout": { "seq": 1, "rows": [["w:w1", { "of": "workspace", "workspace": "w1", "name": "api" }]] },
            "lines": { "seq": 0, "rows": [] },
            "look": {
                "mode": "dark", "colors": { "bg": "#101820" },
                "terminal": { "background": "#000000", "foreground": "#ffffff", "cursor": "#ffffff", "selection": "#333333", "ansi": ansi },
                "wallpaper": { "kind": "image", "colour": true, "brightness": 85, "motion": true, "glass": 70, "contentTint": 45,
                    "media": { "revision": "0123456789abcdef", "type": "image" } },
            },
        }));
        let look = ComputerLook::of("desk", &held).unwrap();
        assert_eq!((look.device.as_str(), look.dark), ("desk", true));
        assert_eq!(look.workspace.as_deref(), Some("w1"));
        assert_eq!(look.colors["bg"], "#101820");
        let w = look.wallpaper;
        assert_eq!((w.panel_tint, w.content_tint), (Some(70), Some(45)));
        assert_eq!(w.revision.as_deref(), Some("0123456789abcdef"));
    }
}
