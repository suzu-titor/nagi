/** Answers what the tabs look like from here, as a password manager would ask. */
const short = (tabs) =>
  tabs.map((tab) => ({
    id: tab.id,
    windowId: tab.windowId,
    active: tab.active,
    url: (tab.url || "").slice(0, 80),
  }));

async function seen() {
  const ask = async (query) => short(await chrome.tabs.query(query));
  const windows = await chrome.windows.getAll({}).then(
    (list) =>
      list.map((one) => ({
        id: one.id,
        focused: one.focused,
        type: one.type,
        state: one.state,
      })),
    (error) => error.message,
  );
  return {
    all: await ask({}),
    active: await ask({ active: true }),
    here: await ask({ active: true, currentWindow: true }),
    last: await ask({ active: true, lastFocusedWindow: true }),
    windows,
    focused: await chrome.windows.getLastFocused().then(
      (one) => one.id,
      (error) => error.message,
    ),
  };
}

chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  if (message !== "seen") return;
  seen().then(reply, (error) => reply({ error: error.message }));
  return true;
});
