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
    pub(super) group_id: Option<String>,
    /// Hundredths of what the page asks for.
    pub(super) volume: i64,
    pub(super) muted: bool,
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
        group_id: r.get("group_id")?,
        volume: r.get("volume")?,
        muted: r.get("muted")?,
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
/// The tabs of a project that are in the window that asks.
#[tauri::command(async)]
pub fn tab_list(
    app: AppHandle,
    window: Window,
    store: State<'_, Store>,
    workspace_id: String,
) -> Result<Vec<Tab>> {
    let mut all = tabs_of(&store, &workspace_id)?;
    all.retain(|t| window_of(&app, &t.id) == window.label());
    Ok(all)
}
fn tabs_of(store: &Store, workspace_id: &str) -> Result<Vec<Tab>> {
    let c = store.conn();
    let mut q = c.prepare(
        "SELECT * FROM tabs WHERE workspace_id=? AND closed_at IS NULL AND preview=0 ORDER BY position,rowid",
    )?;
    let rows = q.query_map([workspace_id], read)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}
/// What a project has open, for a list that shows it while another one is on screen.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    workspace_id: String,
    tabs: Vec<Tab>,
    groups: Vec<TabGroup>,
}
#[tauri::command(async)]
pub fn tab_places(
    app: AppHandle,
    window: Window,
    store: State<'_, Store>,
    workspace_ids: Vec<String>,
) -> Result<Vec<Place>> {
    let place = |workspace_id: String| {
        let mut tabs = tabs_of(&store, &workspace_id)?;
        tabs.retain(|t| window_of(&app, &t.id) == window.label());
        Ok(Place {
            groups: groups(&store, &workspace_id)?,
            workspace_id,
            tabs,
        })
    };
    workspace_ids.into_iter().map(place).collect()
}
/// Moves tabs to the end of another project, or to the ones without a project. Their pages stay
/// as they are, out of sight unless a window shows that project.
#[tauri::command(async)]
pub fn tab_move(
    app: AppHandle,
    store: State<'_, Store>,
    ids: Vec<String>,
    workspace_id: String,
) -> Result<()> {
    let b = app.state::<Browser>();
    let gate = b.gate();
    move_to_place(&mut store.conn(), &ids, &workspace_id)?;
    settle_moved(&app, &gate, &ids, &workspace_id)
}
/// Moves a group with its tabs, closed ones as well, which open there again.
#[tauri::command(async)]
pub fn tab_group_move(
    app: AppHandle,
    store: State<'_, Store>,
    id: String,
    workspace_id: String,
) -> Result<()> {
    let b = app.state::<Browser>();
    let gate = b.gate();
    let ids = move_group(&mut store.conn(), &id, &workspace_id)?;
    settle_moved(&app, &gate, &ids, &workspace_id)
}
/// The pages of moved tabs belong to the project they are in now.
fn settle_moved(app: &AppHandle, gate: &Projects, ids: &[String], place: &str) -> Result<()> {
    for id in ids {
        if let Some(page) = app.state::<Browser>().pages().get_mut(id) {
            page.workspace_id = place.to_owned();
        }
        if gate.of(&window_of(app, id)) != Some(place) {
            hide(app, id)?;
        }
    }
    Ok(())
}
const AT_THE_END: &str =
    "(SELECT coalesce(max(position)+1,0) FROM tabs WHERE workspace_id=?1 AND closed_at IS NULL)";
fn known_place(c: &rusqlite::Connection, workspace_id: &str) -> Result<()> {
    c.query_row(
        "SELECT 1 FROM workspaces WHERE id=?",
        [workspace_id],
        |_| Ok(()),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("That project no longer exists.".into()))
}
fn move_to_place(c: &mut rusqlite::Connection, ids: &[String], workspace_id: &str) -> Result<()> {
    let tx = c.transaction()?;
    known_place(&tx, workspace_id)?;
    for id in ids {
        let moved = tx.execute(
            &format!("UPDATE tabs SET position={AT_THE_END},workspace_id=?1,group_id=NULL,pinned=0 WHERE id=?2 AND closed_at IS NULL AND preview=0"),
            params![workspace_id, id],
        )?;
        if moved == 0 {
            return Err(missing());
        }
    }
    tx.commit()?;
    Ok(())
}
fn move_group(c: &mut rusqlite::Connection, id: &str, workspace_id: &str) -> Result<Vec<String>> {
    let tx = c.transaction()?;
    known_place(&tx, workspace_id)?;
    let ids: Vec<String> = tx
        .prepare("SELECT id FROM tabs WHERE group_id=? ORDER BY position,rowid")?
        .query_map([id], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    tx.execute(
        "UPDATE tab_groups SET workspace_id=? WHERE id=?",
        params![workspace_id, id],
    )?;
    for tab in &ids {
        tx.execute(
            &format!("UPDATE tabs SET position={AT_THE_END},workspace_id=?1 WHERE id=?2"),
            params![workspace_id, tab],
        )?;
    }
    tx.commit()?;
    Ok(ids)
}
#[tauri::command(async)]
pub fn tab_create(
    app: AppHandle,
    window: Window,
    store: State<'_, Store>,
    workspace_id: String,
    url: String,
    preview: Option<bool>,
) -> Result<Tab> {
    let made = store.conn().query_row("INSERT INTO tabs(id,workspace_id,url,position,last_active_at,preview) VALUES(?1,?2,?3,(SELECT coalesce(max(position)+1,0) FROM tabs WHERE workspace_id=?2),?4,?5) RETURNING *",params![new_id(),workspace_id,valid(&url)?,now_ms(),preview.unwrap_or(false)],read)?;
    crate::windowing::keep_tab(&app, &made.id, window.label());
    Ok(made)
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
    let gone = close_page(&app, &id);
    crate::frame::forget_corners(&app, &id);
    crate::windowing::tab_closed(&app, &id);
    gone
}
/// Preview pages from an earlier session point at a server that is gone.
pub(super) fn forget_previews(store: &Store) {
    let _ = store.conn().execute("DELETE FROM tabs WHERE preview=1", []);
}
#[tauri::command(async)]
pub fn tab_set_pinned(store: State<'_, Store>, id: String, pinned: bool) -> Result<()> {
    // A pinned tab stands apart from every group.
    store.conn().execute(
        "UPDATE tabs SET pinned=?1, group_id=CASE WHEN ?1 THEN NULL ELSE group_id END WHERE id=?2 AND closed_at IS NULL",
        params![pinned, id],
    )?;
    Ok(())
}
#[tauri::command(async)]
pub fn tab_reopen(
    app: AppHandle,
    window: Window,
    store: State<'_, Store>,
    workspace_id: String,
    // A chosen closed tab. Without one, the tab closed last.
    id: Option<String>,
) -> Result<Option<Tab>> {
    let browser = app.state::<Browser>();
    let _gate = browser.gate();
    let back = store.conn().query_row("UPDATE tabs SET closed_at=NULL WHERE id=(SELECT id FROM tabs WHERE workspace_id=?1 AND closed_at IS NOT NULL AND preview=0 AND (?2 IS NULL OR id=?2) ORDER BY closed_at DESC LIMIT 1) RETURNING *",params![workspace_id,id],read).optional()?;
    if let Some(back) = &back {
        crate::windowing::keep_tab(&app, &back.id, window.label());
    }
    Ok(back)
}
#[tauri::command(async)]
pub fn tab_reorder(
    store: State<'_, Store>,
    workspace_id: String,
    ids: Vec<String>,
    // The group of each tab, where that changes as well.
    groups: Option<Vec<Option<String>>>,
) -> Result<()> {
    reorder(&store, &workspace_id, &ids, groups.as_deref())
}
fn reorder(
    store: &Store,
    workspace_id: &str,
    ids: &[String],
    groups: Option<&[Option<String>]>,
) -> Result<()> {
    if groups.is_some_and(|g| g.len() != ids.len()) {
        return Err(missing());
    }
    let mut c = store.conn();
    let tx = c.transaction()?;
    let mut places = tx.prepare(
        "SELECT id,position FROM tabs WHERE workspace_id=? AND closed_at IS NULL AND preview=0 ORDER BY position,rowid",
    )?;
    let named: std::collections::HashSet<_> = ids.iter().collect();
    // The tabs of another window are not named, and keep their places.
    let slots = places
        .query_map([workspace_id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        })?
        .filter(|row| row.as_ref().map_or(true, |(id, _)| named.contains(id)))
        .map(|row| row.map(|(_, position)| position))
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(places);
    if named.len() != ids.len() || slots.len() != ids.len() {
        return Err(missing());
    }
    for (pos, id) in slots.iter().zip(ids) {
        if tx.execute(
            "UPDATE tabs SET position=? WHERE id=? AND workspace_id=? AND closed_at IS NULL",
            params![pos, id, workspace_id],
        )? != 1
        {
            return Err(missing());
        }
    }
    for (id, group) in ids.iter().zip(groups.unwrap_or_default()) {
        tx.execute(
            "UPDATE tabs SET group_id=(SELECT id FROM tab_groups WHERE id=?1 AND workspace_id=?2) WHERE id=?3 AND pinned=0",
            params![group, workspace_id, id],
        )?;
    }
    tx.commit()?;
    Ok(())
}
/// Sets how loud a tab is. False when its page makes a sound that was there first and cannot be
/// turned down until the page is loaded again.
#[tauri::command(async)]
pub fn tab_set_sound(
    app: AppHandle,
    store: State<'_, Store>,
    id: String,
    volume: i64,
    muted: bool,
) -> Result<bool> {
    store.conn().execute(
        "UPDATE tabs SET volume=?,muted=? WHERE id=? AND closed_at IS NULL",
        params![volume.clamp(0, 100), muted, id],
    )?;
    let t = tab(&store, &id)?;
    let page = app
        .state::<Browser>()
        .pages()
        .get(&id)
        .map(|p| (p.instance, p.audible));
    // A tab that is not loaded gets its volume when it is.
    let (Some((instance, audible)), Ok(w)) = (page, view(&app, &id)) else {
        return Ok(true);
    };
    Ok(native::set_sound(&w, &t, instance)? || !audible)
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TabGroup {
    id: String,
    workspace_id: String,
    /// Empty until somebody names it.
    name: String,
    color: String,
    collapsed: bool,
}
fn group(r: &Row) -> rusqlite::Result<TabGroup> {
    Ok(TabGroup {
        id: r.get("id")?,
        workspace_id: r.get("workspace_id")?,
        name: r.get("name")?,
        color: r.get("color")?,
        collapsed: r.get("collapsed")?,
    })
}
fn group_color(color: &str) -> Result<&str> {
    const COLORS: [&str; 8] = [
        "grey", "red", "orange", "yellow", "green", "teal", "purple", "pink",
    ];
    if COLORS.contains(&color) {
        Ok(color)
    } else {
        Err(AppError::Invalid("Choose one of the group colours.".into()))
    }
}
#[tauri::command(async)]
pub fn tab_group_list(store: State<'_, Store>, workspace_id: String) -> Result<Vec<TabGroup>> {
    groups(&store, &workspace_id)
}
fn groups(store: &Store, workspace_id: &str) -> Result<Vec<TabGroup>> {
    let c = store.conn();
    // One that not even a closed tab remembers can never come back.
    c.execute(
        "DELETE FROM tab_groups WHERE workspace_id=?1 AND NOT EXISTS(SELECT 1 FROM tabs WHERE group_id=tab_groups.id)",
        [workspace_id],
    )?;
    let mut q = c.prepare("SELECT * FROM tab_groups WHERE workspace_id=? ORDER BY rowid")?;
    let rows = q.query_map([workspace_id], group)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}
/// Makes a group. `tab_reorder` puts tabs in it.
#[tauri::command(async)]
pub fn tab_group_create(
    store: State<'_, Store>,
    workspace_id: String,
    color: String,
) -> Result<TabGroup> {
    Ok(store.conn().query_row(
        "INSERT INTO tab_groups(id,workspace_id,color) VALUES(?,?,?) RETURNING *",
        params![new_id(), workspace_id, group_color(&color)?],
        group,
    )?)
}
#[tauri::command(async)]
pub fn tab_group_save(
    store: State<'_, Store>,
    id: String,
    name: String,
    color: String,
    collapsed: bool,
) -> Result<()> {
    let name: String = name.trim().chars().take(80).collect();
    store.conn().execute(
        "UPDATE tab_groups SET name=?,color=?,collapsed=? WHERE id=?",
        params![name, group_color(&color)?, collapsed, id],
    )?;
    Ok(())
}
/// Takes a group away and leaves its tabs.
#[tauri::command(async)]
pub fn tab_group_remove(store: State<'_, Store>, id: String) -> Result<()> {
    store
        .conn()
        .execute("DELETE FROM tab_groups WHERE id=?", [id])?;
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

#[cfg(test)]
mod tests {
    use super::*;

    fn some_tabs() -> Store {
        let store = Store::in_memory().unwrap();
        store
            .conn()
            .execute_batch(
                "INSERT INTO workspaces (id, name, created_at, last_opened_at) VALUES ('w','W',1,1),('v','V',1,1);
                 INSERT INTO tabs (id, workspace_id, url, position, last_active_at, pinned) VALUES
                 ('p','w','https://a.invalid/',0,1,1),('a','w','https://a.invalid/',1,1,0),
                 ('b','w','https://a.invalid/',2,1,0),('c','w','https://a.invalid/',3,1,0);
                 INSERT INTO tab_groups (id, workspace_id, color) VALUES ('g','w','green'),('far','v','grey');",
            )
            .unwrap();
        store
    }
    fn order(store: &Store) -> Vec<(String, Option<String>)> {
        let c = store.conn();
        let mut q = c
            .prepare("SELECT id,group_id FROM tabs ORDER BY position")
            .unwrap();
        let rows = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        rows.map(|r| r.unwrap()).collect()
    }

    #[test]
    fn tabs_move_into_groups_of_their_own_project_only() {
        let store = some_tabs();
        let ids = ["p", "c", "a", "b"].map(String::from);
        let own = Some("g".to_owned());
        reorder(
            &store,
            "w",
            &ids,
            Some(&[own.clone(), own.clone(), own.clone(), Some("far".into())]),
        )
        .unwrap();
        // A pinned tab stays out of groups, and a group of another project is none.
        let expected = [
            ("p", None),
            ("c", own.clone()),
            ("a", own.clone()),
            ("b", None),
        ]
        .map(|(id, group)| (id.to_owned(), group));
        assert_eq!(order(&store), expected);
        // Moving alone leaves the groups as they are.
        reorder(&store, "w", &["p", "a", "c", "b"].map(String::from), None).unwrap();
        assert_eq!(order(&store)[1], ("a".to_owned(), own));
        assert!(reorder(&store, "w", &ids, Some(&[None])).is_err());
        // The tabs of one window alone, around one that is in another.
        reorder(&store, "w", &["b", "p", "a"].map(String::from), None).unwrap();
        assert_eq!(
            order(&store)
                .iter()
                .map(|(id, _)| id.as_str())
                .collect::<Vec<_>>(),
            ["b", "p", "c", "a"],
            "c stays where it is"
        );
        for bad in [["a", "a"], ["a", "nowhere"]] {
            assert!(reorder(&store, "w", &bad.map(String::from), None).is_err());
        }
    }

    #[test]
    fn tabs_and_groups_move_to_another_project() {
        let store = some_tabs();
        let at = |id: &str| -> (String, Option<String>, i64) {
            let sql = "SELECT workspace_id,group_id,position FROM tabs WHERE id=?";
            let read = |r: &Row| Ok((r.get(0)?, r.get(1)?, r.get(2)?));
            store.conn().query_row(sql, [id], read).unwrap()
        };
        let v = "v".to_owned();
        store
            .conn()
            .execute_batch("UPDATE tabs SET group_id='g' WHERE id IN ('a','b'); UPDATE tabs SET closed_at=1 WHERE id='b'")
            .unwrap();
        move_to_place(&mut store.conn(), &["p".into(), "c".into()], "v").unwrap();
        assert_eq!(at("p"), (v.clone(), None, 0));
        assert_eq!(at("c"), (v.clone(), None, 1));
        assert_eq!(move_group(&mut store.conn(), "g", "v").unwrap(), ["a", "b"]);
        assert_eq!(at("a"), (v.clone(), Some("g".into()), 2));
        assert_eq!(at("b").0, v, "a closed one opens there again");
        assert_eq!(groups(&store, "v").unwrap().len(), 1);
        // Nowhere, or one that is not there: everything stays.
        assert!(move_to_place(&mut store.conn(), &["a".into()], "none").is_err());
        assert!(move_to_place(&mut store.conn(), &["a".into(), "none".into()], "w").is_err());
        assert_eq!(at("a").0, v);
    }

    #[test]
    fn a_group_lasts_as_long_as_a_tab_remembers_it() {
        let store = some_tabs();
        assert_eq!(groups(&store, "w").unwrap(), []);
        assert_eq!(groups(&store, "v").unwrap(), []);
        let store = some_tabs();
        store
            .conn()
            .execute_batch("UPDATE tabs SET group_id='g', closed_at=5 WHERE id='a'")
            .unwrap();
        assert_eq!(groups(&store, "w").unwrap().len(), 1);
        store
            .conn()
            .execute_batch("DELETE FROM tab_groups WHERE id='g'")
            .unwrap();
        assert_eq!(order(&store).len(), 4, "its tabs stay");
        assert_eq!(order(&store)[1].1, None);
        assert!(group_color("blue; DROP TABLE tabs").is_err());
    }
}
