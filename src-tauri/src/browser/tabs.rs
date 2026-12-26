use super::*;
use crate::store::new_id;
use rusqlite::{params, OptionalExtension, Row};

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Tab {
    pub id: String,
    pub workspace_id: String,
    pub url: String,
    pub title: String,
    pub(super) position: i64,
    pub(super) pinned: bool,
    pub scroll_y: f64,
    pub(super) last_active_at: i64,
    #[serde(skip)]
    pub(super) preview: bool,
}
fn read(r: &Row) -> rusqlite::Result<Tab> {
    Ok(Tab {
        id: r.get("id")?,
        workspace_id: r.get("workspace_id")?,
        url: r.get("url")?,
        title: r.get("title")?,
        position: r.get("position")?,
        pinned: r.get("pinned")?,
        scroll_y: r.get("scroll_y")?,
        last_active_at: r.get("last_active_at")?,
        preview: r.get("preview")?,
    })
}
pub(super) fn tab(store: &Store, id: &str) -> Result<Tab> {
    store
        .conn()
        .query_row(
            "SELECT * FROM tabs WHERE id=? AND closed_at IS NULL",
            [id],
            read,
        )
        .optional()?
        .ok_or_else(missing)
}
fn valid(url: &str) -> Result<String> {
    if url == "nagi:newtab" {
        Ok(url.into())
    } else {
        Ok(web_url(url)?.into())
    }
}
#[tauri::command(async)]
pub fn tab_list(store: State<'_, Store>, workspace_id: String) -> Result<Vec<Tab>> {
    let c = store.conn();
    let mut q = c.prepare(
        "SELECT * FROM tabs WHERE workspace_id=? AND closed_at IS NULL AND preview=0 ORDER BY position,rowid",
    )?;
    let rows = q.query_map([workspace_id], read)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}
#[tauri::command(async)]
pub fn tab_create(
    store: State<'_, Store>,
    workspace_id: String,
    url: String,
    preview: Option<bool>,
) -> Result<Tab> {
    Ok(store.conn().query_row("INSERT INTO tabs(id,workspace_id,url,position,last_active_at,preview) VALUES(?1,?2,?3,(SELECT coalesce(max(position)+1,0) FROM tabs WHERE workspace_id=?2),?4,?5) RETURNING *",params![new_id(),workspace_id,valid(&url)?,now_ms(),preview.unwrap_or(false)],read)?)
}
#[tauri::command(async)]
pub fn tab_close(app: AppHandle, store: State<'_, Store>, id: String) -> Result<()> {
    let browser = app.state::<Browser>();
    let _closing = browser.begin_close(&id);
    let _gate = browser.gate();
    save_now(&app, Some(&id));
    store.conn().execute("UPDATE tabs SET closed_at=max(?1,coalesce((SELECT max(closed_at)+1 FROM tabs),0)) WHERE id=?2 AND closed_at IS NULL",params![now_ms(),id])?;
    store
        .conn()
        .execute("DELETE FROM tabs WHERE id=? AND preview=1", [&id])?;
    destroy(&app, &id)
}
/// Preview pages from an earlier session point at a server that is gone.
pub(super) fn forget_previews(store: &Store) {
    let _ = store.conn().execute("DELETE FROM tabs WHERE preview=1", []);
}
#[tauri::command(async)]
pub fn tab_set_pinned(store: State<'_, Store>, id: String, pinned: bool) -> Result<()> {
    store.conn().execute(
        "UPDATE tabs SET pinned=? WHERE id=? AND closed_at IS NULL",
        params![pinned, id],
    )?;
    Ok(())
}
#[tauri::command(async)]
pub fn tab_reopen(
    app: AppHandle,
    store: State<'_, Store>,
    workspace_id: String,
    // A chosen closed tab. Without one, the tab closed last.
    id: Option<String>,
) -> Result<Option<Tab>> {
    let browser = app.state::<Browser>();
    let _gate = browser.gate();
    Ok(store.conn().query_row("UPDATE tabs SET closed_at=NULL WHERE id=(SELECT id FROM tabs WHERE workspace_id=?1 AND closed_at IS NOT NULL AND preview=0 AND (?2 IS NULL OR id=?2) ORDER BY closed_at DESC LIMIT 1) RETURNING *",params![workspace_id,id],read).optional()?)
}
#[tauri::command(async)]
pub fn tab_reorder(store: State<'_, Store>, workspace_id: String, ids: Vec<String>) -> Result<()> {
    let mut c = store.conn();
    let tx = c.transaction()?;
    let n: i64 = tx.query_row(
        "SELECT count(*) FROM tabs WHERE workspace_id=? AND closed_at IS NULL AND preview=0",
        [&workspace_id],
        |r| r.get(0),
    )?;
    let mut seen = std::collections::HashSet::new();
    if ids.len() as i64 != n {
        return Err(missing());
    }
    let mut positions = tx.prepare(
        "SELECT position FROM tabs WHERE workspace_id=? AND closed_at IS NULL AND preview=0 ORDER BY position",
    )?;
    let slots = positions
        .query_map([&workspace_id], |r| r.get::<_, i64>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(positions);
    for (pos, id) in slots.iter().zip(&ids) {
        if !seen.insert(id)
            || tx.execute(
                "UPDATE tabs SET position=? WHERE id=? AND workspace_id=? AND closed_at IS NULL",
                params![pos, id, workspace_id],
            )? != 1
        {
            return Err(missing());
        }
    }
    tx.commit()?;
    Ok(())
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bookmark {
    id: String,
    workspace_id: Option<String>,
    url: String,
    title: String,
    created_at: i64,
    /// The names of the folders it lies in, from the outermost in.
    folder: Vec<String>,
}
fn mark(r: &Row) -> rusqlite::Result<Bookmark> {
    Ok(Bookmark {
        id: r.get(0)?,
        workspace_id: r.get(1)?,
        url: r.get(2)?,
        title: r.get(3)?,
        created_at: r.get(4)?,
        folder: r
            .get::<_, String>(5)?
            .split(crate::bring::INSIDE)
            .filter(|name| !name.is_empty())
            .map(str::to_owned)
            .collect(),
    })
}
#[tauri::command(async)]
pub fn bookmark_list(
    store: State<'_, Store>,
    workspace_id: Option<String>,
) -> Result<Vec<Bookmark>> {
    let c = store.conn();
    let mut q =
        c.prepare("SELECT * FROM bookmarks WHERE workspace_id IS ? ORDER BY created_at DESC")?;
    let rows = q.query_map([workspace_id], mark)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}
#[tauri::command(async)]
pub fn bookmark_add(
    store: State<'_, Store>,
    workspace_id: Option<String>,
    url: String,
    title: String,
) -> Result<Bookmark> {
    Ok(store.conn().query_row(
        "INSERT INTO bookmarks VALUES(?,?,?,?,?,'') RETURNING *",
        params![
            new_id(),
            workspace_id,
            valid(&url)?,
            title.chars().take(512).collect::<String>(),
            now_ms()
        ],
        mark,
    )?)
}
#[tauri::command(async)]
pub fn bookmark_remove(store: State<'_, Store>, id: String) -> Result<()> {
    store
        .conn()
        .execute("DELETE FROM bookmarks WHERE id=?", [id])?;
    Ok(())
}
/// Takes out several at once, such as a whole folder.
#[tauri::command(async)]
pub fn bookmark_remove_many(store: State<'_, Store>, ids: Vec<String>) -> Result<()> {
    let mut conn = store.conn();
    let tx = conn.transaction()?;
    {
        let mut remove = tx.prepare("DELETE FROM bookmarks WHERE id=?")?;
        for id in &ids {
            remove.execute([id])?;
        }
    }
    tx.commit()?;
    Ok(())
}
