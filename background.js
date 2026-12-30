'use strict';

// Two jobs: open the side panel from the toolbar icon, and save the finished CSV.
// Saving lives here so the file still saves when the side panel is closed.
// The data: URL holds the CSV itself. No network request is made.

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

function save(csv, filename) {
  const url = 'data:text/csv;charset=utf-8,' + encodeURIComponent(csv);
  return chrome.downloads.download({ url, filename, saveAs: false, conflictAction: 'uniquify' });
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.type !== 'save-csv') return false;
  save(msg.csv, msg.filename)
    .then((id) => sendResponse({ ok: true, filename: msg.filename, id, retry: 0 }))
    .catch((first) =>
      // The group name may contain something the file system rejects. Retry with a plain name.
      save(msg.csv, msg.fallbackName)
        .then((id) => sendResponse({ ok: true, filename: msg.fallbackName, id, retry: 1, error: String((first && first.message) || first) }))
        .catch((err) => sendResponse({ ok: false, retry: 1, error: String((err && err.message) || err) }))
    );
  return true; // keep the channel open for the async reply
});
