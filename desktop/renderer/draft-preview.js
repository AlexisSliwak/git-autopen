'use strict'

// Inspect the current snapshot or a decoded recovery copy. Even an obsolete
// selection can contain useful text. Never accept or retarget it here.
const draftPreview = (() => {
  const messages = {
    reword: 'Message',
    prefix: 'Subject prefix',
    append: 'Paragraph',
    replace: 'Replacement',
  }
  const modes = Object.entries(messages)
  function fields(history, position, { emptyNotice = true } = {}) {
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
    if (emptyNotice && (!rows.length || (override && rows.length === 1)))
      rows.push([
        'Edits',
        override
          ? 'Skip group edits'
          : history.ids.length === 1
            ? 'No changes'
            : 'No group changes',
      ])
    // A user can type into a message mode and switch away before a crash.
    for (const [mode, label] of modes) {
      if (mode === f.mode) continue
      // An empty replacement is a deletion. Its find term is still useful.
      if (mode === 'replace' && f.find) rows.push(['Unused find text', f.find])
      const text = f.textByMode?.[mode]
      if (!text || (mode === 'reword' && text === f.original)) continue
      rows.push(['Unused ' + label.toLowerCase(), text])
    }
    return rows
  }

  // Switching operations keeps metadata for the editor. Inspect it separately
  // without changing which request the draft will restore.
  function inactiveMetadata(history) {
    if (!history || history.operation === 'edit') return null
    const metadata = { ...history, operation: 'edit' }
    return metadata.overrides.length ||
      fields(metadata, 0, { emptyNotice: false }).length
      ? metadata
      : null
  }

  async function search(history, query, pause) {
    const term = query.trim()
    if (!term || history.operation !== 'edit') return null
    // A literal Unicode match gives offsets into the original text even
    // when converting the whole value to lowercase would change its length.
    const pattern = new RegExp(
      term.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&'),
      'iu',
    )
    const positions = []
    let deadline = performance.now() + 8
    // Keep only the matching indices. Let a new query or closing the dialog
    // interrupt a scan of a large draft between frames.
    for (let i = 1; i <= history.overrides.length; i++) {
      if (fields(history, i).some(([, value]) => pattern.test(value)))
        positions.push(i)
      if (
        pause &&
        i % 64 === 0 &&
        i < history.overrides.length &&
        performance.now() >= deadline
      ) {
        if (!(await pause())) return null
        deadline = performance.now() + 8
      }
    }
    return { positions, pattern }
  }

  // Only mount one part of each field. Keep surrogate pairs, line endings
  // and the first search hit together, including hits beyond the preview.
  function textParts(value, pattern) {
    const hit = pattern?.exec(value)
    const parts = []
    let part = 0
    let start = 0
    do {
      let end = start + 4096
      if (end < value.length) {
        // Prefer complete lines for lists of IDs and paths. Bound the scan
        // even when a single message has no line breaks.
        const newline = value.slice(start, end).lastIndexOf('\n')
        if (newline >= 2048) end = start + newline + 1
        else if (
          /[\uDC00-\uDFFF]/.test(value[end]) ||
          (value[end - 1] === '\r' && value[end] === '\n')
        )
          end--
        if (
          hit &&
          hit.index > start &&
          hit.index < end &&
          hit.index + hit[0].length > end
        )
          end = hit.index
      }
      if (hit && hit.index >= start) part = parts.length
      parts.push(value.slice(start, end))
      start = end
    } while (start < value.length)
    // Match the main process clipboard limit. A large split path list can
    // exceed it even though each individual path fits in the draft format.
    const fullCopy = value.length <= 2 * 1024 * 1024 ? value : null
    return { parts, part, pattern, fullCopy }
  }

  function partText({ parts, part, pattern }) {
    const text = parts[part]
    const hit = pattern?.exec(text)
    if (!hit) return escape(text || '(empty)')
    return (
      escape(text.slice(0, hit.index)) +
      '<mark>' +
      escape(hit[0]) +
      '</mark>' +
      escape(text.slice(hit.index + hit[0].length))
    )
  }

  function pager() {
    return `<div class="draft-filter">
      <label class="list-filter">${glyph('search')}<input id="draftQuery" type="search" autocomplete="off" spellcheck="false" autofocus maxlength="256"
        placeholder="Find overrides by commit ID or edit text" aria-label="Find overrides by commit ID or edit text"
        aria-describedby="draftSearchHelp" aria-keyshortcuts="${mac ? 'Meta' : 'Control'}+f"></label>
      <button type="button" class="button mini" data-draft-group>Group settings</button></div>
      <div class="draft-pager">
        <button type="button" class="icon-button" data-draft-step="-1" aria-label="Previous draft entry" title="Previous draft entry (Shift+Enter)">${glyph('previous')}</button>
        <span aria-live="polite" aria-atomic="true"></span>
        <button type="button" class="icon-button" data-draft-step="1" aria-label="Next draft entry" title="Next draft entry (Enter)">${glyph('arrow')}</button>
      </div>
      <div id="draftSearchHelp"><kbd>${shortcutLabel('F')}</kbd> Find <kbd>Enter</kbd> Next <kbd>Shift Enter</kbd> Previous <kbd>Esc</kbd> Clear search</div>`
  }

  function show(draft, heading = 'Saved draft', inactive = false) {
    const { profile } = draft
    const retained = inactiveMetadata(draft.history)
    const history = inactive ? retained : draft.history
    const operation =
      history && escape(historyEditor.operations[draft.history.operation])
    const dialog = document.querySelector('#draftPreview')
    const count = history?.operation === 'edit' ? history.overrides.length : 0
    const selection = history?.ids.length
    const saved = heading === 'Saved draft'
    let position = 0
    let results = null
    let match = 0
    let revision = 0
    let searching = false
    let values = []

    // Keep the controls mounted while moving through matches so typing,
    // selection and keyboard focus stay in the same place.
    dialog.innerHTML = `<div class="modal-head">
        <h2 id="draftPreviewTitle">${escape(heading)}</h2>
        <button class="icon-button" type="button" ${count ? '' : 'autofocus'} data-draft-close aria-label="Close draft preview">${icon('x')}</button></div>
      <p>Read-only copy. ${history && saved ? 'You can copy text even if the original branch has moved.' : 'Viewing and copying text leaves your edits unchanged.'}</p>
      ${history ? `<h3>${inactive ? 'Inactive metadata edits' : operation} · ${selection.toLocaleString()} ${selection === 1 ? 'commit' : 'commits'}</h3>` : ''}
      ${
        retained
          ? `<p class="draft-switch">${inactive ? `These edits are excluded from “${operation}”.` : 'This draft also contains inactive metadata edits.'}
        <button type="button" class="link" data-draft-inactive>${inactive ? `Back to ${operation}` : 'View inactive edits'}</button></p>`
          : ''
      }
      ${count ? pager() : ''}
      <div class="draft-details"></div>`

    const query = dialog.querySelector('#draftQuery')
    const details = dialog.querySelector('.draft-details')
    const row = ([label, value], pattern) => {
      const entry = textParts(value, pattern)
      const { parts, part } = entry
      const whole = entry.fullCopy !== null
      const index = values.push(entry) - 1
      const name = escape(label.toLowerCase())
      const copy = whole ? 'Copy ' + name : 'Copy this part of ' + name
      const controls =
        parts.length > 1
          ? `<small>${whole ? 'Copy includes all parts.' : 'Copy this part or export the complete list.'}</small>
        <span class="draft-parts">
          <button type="button" class="icon-button" data-draft-part="-1" aria-label="Previous part of ${name}" title="Previous part">${glyph('previous')}</button>
          <span aria-live="polite">${part + 1} / ${parts.length}</span>
          <button type="button" class="icon-button" data-draft-part="1" aria-label="Next part of ${name}" title="Next part">${glyph('arrow')}</button>
        </span>`
          : ''
      return `<div data-draft-field="${index}"><dt>${escape(label)}${controls}</dt><dd><bdi>${partText(entry)}</bdi></dd>
        ${value ? `<button class="icon-button" type="button" data-draft-copy="${index}" aria-label="${copy}" title="${copy}">${icon('copy')}</button>` : ''}</div>`
    }

    function rows(lines, pattern) {
      return lines.map((line) => row(line, pattern)).join('')
    }

    function updatePager() {
      const total = results?.positions.length ?? count + 1
      const entry = position
        ? `Override ${position} of ${count}`
        : 'Group settings · ' +
          count +
          (count === 1 ? ' override' : ' overrides')
      dialog.querySelector('.draft-pager span').textContent = searching
        ? 'Searching overrides…'
        : !total
          ? 'No matching overrides'
          : results
            ? `Match ${match + 1} of ${total} · ${entry}`
            : entry
      for (const button of dialog.querySelectorAll('[data-draft-step]'))
        button.disabled = searching || total < 2
      dialog.querySelector('[data-draft-group]').disabled =
        !position && !query.value
    }

    function render() {
      values = []
      if (query) updatePager()
      if (searching || results?.positions.length === 0) {
        details.innerHTML = searching
          ? ''
          : '<p>Try a different commit ID or edit text. <button type="button" class="link" data-draft-clear>Clear search</button></p>'
        return
      }
      let body = ''
      if (history) {
        const lines = [
          ['Branch', shortBranch(history.branch)],
          [saved ? 'Saved tip' : 'Draft tip', history.tip],
        ]
        if (selection === 1) lines.push(['Commit ID', history.ids[0]])
        else if (!position && history.operation !== 'reorder')
          lines.push(['Selected commits', history.ids.join('\n')])
        body = `<dl>${rows(lines)}${rows(fields(history, position), results?.pattern)}</dl>`
      }
      if (profile) {
        const profileRows = [
          ['Name', profile.name],
          ['Email', profile.email],
          ['Match', profile.match],
          [
            profile.ssh ? 'SSH fingerprint' : 'OpenPGP fingerprint',
            profile.fingerprint,
          ],
        ]
        body += `<h3>Signing profile</h3><dl>${rows(profileRows)}</dl>`
      }
      details.innerHTML =
        body + '<div class="draft-copy-status" role="status"></div>'
      details.scrollTop = 0
      details.querySelector('mark')?.scrollIntoView({ block: 'nearest' })
    }

    function step(direction) {
      const total = results?.positions.length ?? count + 1
      if (searching || total < 2) return
      if (results) {
        match = (match + direction + total) % total
        position = results.positions[match]
      } else position = (position + direction + total) % total
      render()
    }

    function clear() {
      revision++
      searching = false
      results = null
      query.value = ''
      query.focus()
      render()
    }

    dialog.onkeydown = null
    if (query) {
      query.oninput = async () => {
        const request = ++revision
        const current = () =>
          query.isConnected && dialog.open && revision === request
        const found = await search(history, query.value, async () => {
          if (!searching) {
            searching = true
            render()
          }
          await new Promise(requestAnimationFrame)
          return current()
        })
        if (!current()) return
        searching = false
        results = found
        match = 0
        position = results?.positions[0] ?? position
        render()
      }
      dialog.onkeydown = (event) => {
        if (event.defaultPrevented || event.isComposing || event.altKey) return
        if (event.ctrlKey || event.metaKey) {
          if (shortcutCombination(event) === 'F') {
            event.preventDefault()
            query.focus()
            query.select()
          }
          return
        }
        if (event.key === 'Escape' && query.value) {
          event.preventDefault()
          clear()
        } else if (event.target === query && event.key === 'Enter') {
          event.preventDefault()
          step(event.shiftKey ? -1 : 1)
        }
      }
    }

    dialog.onclick = async (event) => {
      const control = event.target.closest('button')
      if (!control) return
      if (control.hasAttribute('data-draft-close')) return dialog.close()
      if (control.hasAttribute('data-draft-inactive'))
        return show(draft, heading, !inactive)
      const { draftCopy, draftStep, draftPart, draftGroup, draftClear } =
        control.dataset
      if (draftStep) return step(Number(draftStep))
      if (draftGroup !== undefined || draftClear !== undefined) {
        if (draftGroup !== undefined) position = 0
        return clear()
      }
      if (draftPart) {
        const field = control.closest('[data-draft-field]')
        const entry = values[Number(field.dataset.draftField)]
        const count = entry.parts.length
        entry.part = (entry.part + Number(draftPart) + count) % count
        field.querySelector('.draft-parts span').textContent =
          `${entry.part + 1} / ${count}`
        field.querySelector('bdi').innerHTML = partText(entry)
        field.querySelector('dd').scrollTop = 0
        field.querySelector('mark')?.scrollIntoView({ block: 'nearest' })
      } else if (draftCopy !== undefined) {
        const status = details.querySelector('.draft-copy-status')
        const { fullCopy, parts, part } = values[Number(draftCopy)]
        try {
          await api.copy(fullCopy ?? parts[part])
          status.textContent =
            fullCopy !== null
              ? 'Copied to clipboard.'
              : `Copied part ${part + 1} of ${parts.length}.`
        } catch (error) {
          status.textContent = error.message
        }
      }
    }
    dialog.onclose = () => {
      if (dialog.open) return
      dialog.replaceChildren()
      dialog.onclick = dialog.onkeydown = dialog.onclose = null
    }
    render()
    if (!dialog.open) dialog.showModal()
    else (query ?? dialog.querySelector('[data-draft-inactive]')).focus()
  }
  return { fields, inactiveMetadata, search, textParts, show }
})()
if (typeof module !== 'undefined') module.exports = draftPreview
