'use strict'

// Inspect only the decoded recovery copy. Even an obsolete selection can
// contain useful text, and reading it must never accept or retarget a draft.
const draftPreview = (() => {
  const messages = {
    reword: 'Message',
    prefix: 'Subject prefix',
    append: 'Paragraph',
    replace: 'Replacement',
  }
  function fields(history, position) {
    const rows = []
    const { operation, groupMessage, overrides, common } = history
    if (operation === 'reorder')
      rows.push(['Oldest to newest', history.order.join('\n')])
    if (operation === 'split') {
      const paths = history.paths.map((path) =>
        /[\r\n\t"]/.test(path) ? JSON.stringify(path) : path,
      )
      rows.push([
        'Paths in first commit (' + paths.length + ')',
        paths.join('\n'),
      ])
      rows.push(['First commit message', groupMessage])
    } else if (operation === 'squash' && groupMessage) {
      rows.push(['Combined message', groupMessage])
    }
    if (operation !== 'edit') return rows
    const override = position ? overrides[position - 1] : null
    if (override) rows.push(['Commit ID', override[0]])
    const f = override ? override[1] : common
    if (f.mode === 'replace') rows.push(['Find', f.find])
    if (f.mode !== 'keep') rows.push([messages[f.mode], f.message])
    if (f.trailer) rows.push(['Trailer', f.trailer])
    if (f.changeAuthor) rows.push(['Author', f.author + ' <' + f.email + '>'])
    if (f.changeCommitter)
      rows.push(['Committer', f.committer + ' <' + f.committerEmail + '>'])
    if (['author', 'both'].includes(f.dateMode))
      rows.push(['Author date', f.authorTime + ' ' + f.authorZone])
    if (['committer', 'both'].includes(f.dateMode))
      rows.push(['Committer date', f.commitTime + ' ' + f.commitZone])
    if (f.dateMode === 'shift')
      rows.push(['Shift dates', f.shift + ' min · ' + f.shiftField])
    if (f.sign !== 'keep') rows.push(['Signature', f.sign])
    if (!rows.length || (override && rows.length === 1))
      rows.push([
        'Edits',
        override
          ? 'Skip group edits'
          : history.ids.length === 1
            ? 'No changes'
            : 'No group changes',
      ])
    // A user can type into a message mode and switch away before a crash.
    for (const [mode, label] of Object.entries(messages)) {
      const text = f.textByMode?.[mode]
      if (
        !text ||
        mode === f.mode ||
        (mode === 'reword' && text === f.original)
      )
        continue
      if (mode === 'replace' && f.find) rows.push(['Unused find text', f.find])
      rows.push(['Unused ' + label.toLowerCase(), text])
    }
    return rows
  }
  function show({ profile, history }) {
    const dialog = document.querySelector('#draftPreview')
    const count = history?.operation === 'edit' ? history.overrides.length : 0
    let position = 0
    let values = []
    const row = ([label, value]) => {
      const index = values.push(value) - 1
      const canCopy = value.length <= 2 * 1024 * 1024
      const hint = !canCopy
        ? 'Export the draft for the complete list.'
        : value.length > 4096
          ? 'Preview shortened. Copy to get the full text.'
          : ''
      const copy = 'Copy ' + label.toLowerCase()
      return `<div><dt>${escape(label)}${hint ? '<small>' + hint + '</small>' : ''}</dt><dd><bdi>${escape(previewText(value) || '(empty)')}</bdi></dd>
        ${value && canCopy ? `<button class="icon-button" type="button" data-draft-copy="${index}" aria-label="${copy}" title="${copy}">${icon('copy')}</button>` : ''}</div>`
    }
    const render = () => {
      values = []
      const selection = history?.ids.length
      const lines = []
      if (history) {
        lines.push(
          ['Branch', shortBranch(history.branch)],
          ['Saved tip', history.tip],
        )
        if (selection === 1) lines.push(['Commit ID', history.ids[0]])
        else if (!position && history.operation !== 'reorder')
          lines.push(['Selected commits', history.ids.join('\n')])
        lines.push(...fields(history, position))
      }
      const profileRows = profile
        ? [
            ['Name', profile.name],
            ['Email', profile.email],
            ['Match', profile.match],
            [
              profile.ssh ? 'SSH fingerprint' : 'OpenPGP fingerprint',
              profile.fingerprint,
            ],
          ]
        : []
      dialog.innerHTML = `<div class="modal-head">
          <h2 id="draftPreviewTitle">Saved draft</h2>
          <button class="icon-button" type="button" autofocus data-draft-close aria-label="Close draft preview">${icon('x')}</button></div>
        <p>Read-only copy. You can copy text even if the original branch has moved.</p>
        ${
          history
            ? `<h3>${escape(historyEditor.operations[history.operation])} · ${selection.toLocaleString()} ${selection === 1 ? 'commit' : 'commits'}</h3>
          ${
            count
              ? `<div class="draft-pager">
            <button class="icon-button" data-draft-step="-1" aria-label="Previous draft entry">${glyph('previous')}</button>
            <span aria-live="polite">${position ? `Override ${position} of ${count}` : 'Group settings · ' + count + (count === 1 ? ' override' : ' overrides')}</span>
            <button class="icon-button" data-draft-step="1" aria-label="Next draft entry">${glyph('arrow')}</button>
          </div>`
              : ''
          }
          <dl>${lines.map(row).join('')}</dl>`
            : ''
        }
        ${profile ? `<h3>Signing profile</h3><dl>${profileRows.map(row).join('')}</dl>` : ''}
        <div class="draft-copy-status" role="status"></div>`
    }
    dialog.onclick = async (event) => {
      const control = event.target.closest('button')
      if (!control) return
      if (control.hasAttribute('data-draft-close')) return dialog.close()
      const { draftCopy, draftStep } = control.dataset
      if (draftStep) {
        position = (position + Number(draftStep) + count + 1) % (count + 1)
        render()
        dialog.querySelector(`[data-draft-step="${draftStep}"]`).focus()
      } else if (draftCopy !== undefined) {
        const status = dialog.querySelector('[role=status]')
        try {
          await api.copy(values[Number(draftCopy)])
          status.textContent = 'Copied to clipboard.'
        } catch (error) {
          status.textContent = error.message
        }
      }
    }
    dialog.onclose = () => {
      if (dialog.open) return
      dialog.replaceChildren()
      dialog.onclick = dialog.onclose = null
    }
    render()
    dialog.showModal()
  }
  return { fields, show }
})()
if (typeof module !== 'undefined') module.exports = draftPreview
