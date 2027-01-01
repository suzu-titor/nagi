// What a person has in Nagi and must still have after an update, in one form for every version.
// Asks only for what the published version knows as well.
const pick = (from, ...names) => Object.fromEntries(names.map((name) => [name, from[name]]));

export async function kept(app) {
  const projects = [];
  for (const { id, name, path } of await app.invoke("workspace_list")) {
    const workspaceId = id;
    const threads = [];
    for (const thread of await app.invoke("thread_list", { workspaceId })) {
      const { runs } = await app.invoke("thread_open", { workspaceId, threadId: thread.id });
      const said = runs.map((run) => pick(run, "id", "mode", "state", "text"));
      threads.push({ ...pick(thread, "id", "title"), runs: said });
    }
    const notes = await app.invoke("note_list", { workspaceId, notebookId: null });
    const books = await app.invoke("notebook_list", { workspaceId });
    const tabs = await app.invoke("tab_list", { workspaceId });
    projects.push({
      ...{ id, name, path, threads },
      books: books.map((book) => pick(book, "id", "title")),
      notes: notes.map((note) => ({
        ...pick(note, "id", "notebookId", "title", "body"),
        sources: note.sources.map((source) => source.url),
      })),
      tabs: tabs.map((tab) => pick(tab, "id", "url", "title", "pinned")),
    });
  }
  const bookmarks = await app.invoke("bookmark_list", { workspaceId: null });
  const settings = await app.invoke("settings_load");
  return {
    projects,
    bookmarks: bookmarks.map((mark) => pick(mark, "id", "url", "title")),
    settings: pick(settings ?? {}, "theme"),
  };
}
