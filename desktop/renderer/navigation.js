'use strict'

// Keep the MRU index used by the main process even when pins change display order.
function recentEntries() {
  return model.recent
    .map((entry, index) => ({ ...entry, index }))
    .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned))
}

function revealControl(selector) {
  const target = content.querySelector(selector)
  if (target) {
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'nearest' })
  }
}
function revealDraftNotice() {
  revealControl(
    model.pending
      ? '[data-action=acknowledge]'
      : model.recoveryDraft?.unreadable
        ? '.draft-notice'
        : '[data-action=restoreWork]',
  )
}
