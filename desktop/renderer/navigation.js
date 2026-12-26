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
async function resumeEditor() {
  if (model.page !== 'history') await actions.history()
  if (model.page !== 'history' || !historyWorkspace.hasEditor()) return
  content.querySelector('#inspector [data-h=edit]')?.click()
  revealControl('#editForm :is(input,textarea,select):enabled, .edit-review h2')
}
async function showDraftTools(action) {
  if (model.page !== 'workspace' && model.page !== 'guide')
    await actions.workspace()
  revealControl(`[data-action="${action}"]`)
}
