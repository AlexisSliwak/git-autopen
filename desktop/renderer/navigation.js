'use strict'

// Keep the MRU index used by the main process even when pins change display order.
function recentEntries() {
  return model.recent
    .map((entry, index) => ({ ...entry, index }))
    .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned))
}
