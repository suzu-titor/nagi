//! Research projects: their reading list, highlights and links to a notebook
//! and a conversation. Every query is scoped to a workspace, as for notes.
//! Captured text is data. It is kept, searched and shown, never run.
mod handoffs;
mod highlights;
mod home;
mod projects;
mod sources;

pub use handoffs::*;
pub use highlights::*;
pub use home::*;
pub use projects::*;
pub use sources::*;

use crate::error::{AppError, Result};
use rusqlite::{params, Connection, OptionalExtension};

fn missing(what: &str) -> AppError {
    AppError::NotFound(format!("That {what} is not in this project."))
}

/// Fails unless the row is there, in this workspace, and deleted or not as asked.
fn require(conn: &Connection, sql: &str, id: &str, workspace_id: &str, what: &str) -> Result<()> {
    conn.query_row(sql, params![id, workspace_id], |_| Ok(()))
        .optional()?
        .ok_or_else(|| missing(what))
}

fn require_research(conn: &Connection, workspace_id: &str, id: &str) -> Result<()> {
    let sql = "SELECT 1 FROM research WHERE id = ?1 AND workspace_id = ?2 AND deleted_at IS NULL";
    require(conn, sql, id, workspace_id, "research")
}

fn require_folder(conn: &Connection, research_id: &str, id: &str) -> Result<()> {
    let sql = "SELECT 1 FROM research_folders
         WHERE id = ?1 AND research_id = ?2 AND deleted_at IS NULL";
    require(conn, sql, id, research_id, "folder")
}

/// The research a source belongs to.
fn research_of(conn: &Connection, workspace_id: &str, source_id: &str) -> Result<String> {
    conn.query_row(
        "SELECT r.id FROM research_sources s JOIN research r ON r.id = s.research_id
         WHERE s.id = ?1 AND r.workspace_id = ?2
           AND s.deleted_at IS NULL AND r.deleted_at IS NULL",
        params![source_id, workspace_id],
        |row| row.get(0),
    )
    .optional()?
    .ok_or_else(|| missing("source"))
}

/// Marks a soft-deleted row, or takes the mark off again.
fn mark_deleted(conn: &Connection, table: &str, id: &str, at: Option<i64>) -> Result<usize> {
    Ok(conn.execute(
        &format!(
            "UPDATE {table} SET deleted_at = ?1
             WHERE id = ?2 AND (deleted_at IS NULL) = (?1 IS NOT NULL)"
        ),
        params![at, id],
    )?)
}

#[cfg(test)]
mod tests;
