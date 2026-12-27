//! What goes along with the words of a message: pictures and files the person added, and
//! earlier messages when a waiting one is sent without the page composing it.
use super::{
    protocol::Item,
    runs::Message,
    session,
    threads::{self, ContextAttachment},
};
use crate::{
    error::{AppError, Result},
    store::Store,
    uploads::{self, Kept},
};
use rusqlite::OptionalExtension;

/// More than this at once is refused by at least one of the providers.
const MAX_PICTURES: usize = 20;
const MAX_PICTURE_BYTES: u64 = 20 * 1024 * 1024;
/// As much of earlier messages as the page sends.
const MAX_HISTORY: usize = 30_000;
const MAX_REPLY: usize = 6_000;

/// Everything the person added to these attachments. Fails if one of them is gone.
pub(super) fn added(store: &Store, context: &[ContextAttachment]) -> Result<Vec<Kept>> {
    let mut all = Vec::new();
    for item in context {
        if let Some(id) = item.upload() {
            all.push(uploads::find(store, id)?);
        }
        // Without its picture, a part of a page is still described in words.
        all.extend(item.cutting().and_then(|id| uploads::find(store, id).ok()));
    }
    Ok(all)
}

fn context_of(store: &Store, run: &str) -> Vec<ContextAttachment> {
    let saved: Option<String> = store
        .conn()
        .query_row("SELECT context FROM agent_runs WHERE id = ?1", [run], |r| {
            r.get(0)
        })
        .optional()
        .unwrap_or_default();
    serde_json::from_str(&saved.unwrap_or_default()).unwrap_or_default()
}

/// What earlier messages brought, as far as it is still there.
pub(super) fn added_before(store: &Store, earlier: &[String]) -> Vec<Kept> {
    let mut found: Vec<Kept> = Vec::new();
    for run in earlier {
        for item in context_of(store, run) {
            let kept = item
                .upload()
                .or(item.cutting())
                .and_then(|id| uploads::find(store, id).ok());
            found.extend(kept.filter(|k| found.iter().all(|f| f.id != k.id)));
        }
    }
    found
}

/// The newest pictures that fit into one message, oldest first.
pub(super) fn pictures(kept: &[Kept]) -> Vec<&Kept> {
    let mut room = MAX_PICTURE_BYTES;
    let newest = kept.iter().rev().filter(|k| k.is_picture());
    let mut fit: Vec<&Kept> = newest
        .take(MAX_PICTURES)
        .take_while(|k| {
            let size = k.path.metadata().map_or(u64::MAX, |m| m.len());
            let fits = size <= room;
            room = room.saturating_sub(size);
            fits
        })
        .collect();
    fit.reverse();
    fit
}

/// Says where the added files are, so the agent can open them or use them in the project.
pub(super) fn note(kept: &[Kept]) -> String {
    let list = |pictures: bool, about: &str| {
        let mut lines = kept
            .iter()
            .filter(|k| k.is_picture() == pictures)
            .map(|k| format!("- {}", k.folder().join(&k.name).display()))
            .peekable();
        lines.peek()?;
        let lines: Vec<String> = lines.collect();
        Some(format!("\n\n{about}\n{}", lines.join("\n")))
    };
    [
        list(
            true,
            "Pictures I added, which you also see in this message:",
        ),
        list(false, "Files I added. Read them when the task needs them:"),
    ]
    .into_iter()
    .flatten()
    .collect()
}

/// Settles what is sent to a provider that starts afresh, and to one that still knows the
/// conversation. Comes before saving, because what is saved is what is sent.
pub(super) fn settle_build(store: &Store, message: &mut Message) -> Result<()> {
    let new = added(store, &message.context)?;
    let mut all = added_before(store, &message.earlier);
    all.retain(|k| new.iter().all(|n| n.id != k.id));
    all.extend(new.iter().cloned());
    let current = match message.current.take() {
        Some(said) if !said.trim().is_empty() => said,
        // Only a file, without a word about it.
        _ if message.text.trim().is_empty() && message.context.is_empty() => message.prompt.clone(),
        _ => session::prompt(&message.text, &message.context)?,
    };
    message.current = Some(current + &note(&new));
    message.prompt.push_str(&note(&all));
    Ok(())
}

/// Reading has no tools and gets text alone.
pub(super) fn check_ask(store: &Store, message: &Message) -> Result<()> {
    let known = added_before(store, &message.earlier);
    let new = message.context.iter().filter_map(ContextAttachment::upload);
    if new.into_iter().any(|id| known.iter().all(|k| k.id != id)) {
        return Err(AppError::Invalid(
            "Pictures and files go with builds. Switch to Build, or take them off.".into(),
        ));
    }
    Ok(())
}

/// The message as a provider needs it that does not know the conversation.
pub(super) fn with_earlier(
    store: &Store,
    text: &str,
    context: &[ContextAttachment],
    earlier: &[String],
) -> Result<String> {
    let mut room = MAX_HISTORY;
    let mut told = Vec::new();
    for id in earlier.iter().rev() {
        let (said, transcript, review): (String, String, String) = store.conn().query_row(
            "SELECT text, transcript, review FROM agent_runs WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        let items: Vec<Item> = serde_json::from_str(&transcript).unwrap_or_default();
        let reply: String = items
            .iter()
            .filter_map(|i| match i {
                Item::Text { text } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        let outcome = match review.as_str() {
            "open" => "\n\nThe user has not decided on these changes yet.",
            "accepted" => "\n\nThe user added these changes to the project.",
            "rejected" => "\n\nThe user discarded these changes.",
            _ => "",
        };
        let one = format!(
            "Earlier request:\n{}\n\nReply:\n{}{outcome}",
            said.trim(),
            shortened(reply.trim())
        );
        if one.len() > room {
            break;
        }
        room -= one.len();
        told.push(ContextAttachment::Note {
            id: threads::EARLIER.into(),
            title: "Earlier message in this conversation".into(),
            content: one,
            sources: Vec::new(),
            part: None,
        });
    }
    told.reverse();
    told.extend(context.iter().cloned());
    session::prompt(text, &told)
}

/// Keeps the start and the end, where the point and the outcome are.
fn shortened(reply: &str) -> String {
    let count = reply.chars().count();
    if count <= MAX_REPLY {
        return reply.into();
    }
    let head: String = reply.chars().take(MAX_REPLY / 2).collect();
    let tail: String = reply.chars().skip(count - MAX_REPLY / 2).collect();
    format!("{head}\n[…]\n{tail}")
}
