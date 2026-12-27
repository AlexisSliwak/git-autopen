'use strict'

const commitComparison = (() => {
  // Walk the original strings without allocating stripped copies of large
  // messages. Stop as soon as a visible character differs.
  function sameNonWhitespace(left, right) {
    let i = 0,
      j = 0
    while (i < left.length || j < right.length) {
      if (left[i] === right[j]) {
        i++
        j++
      } else if (i < left.length && /\s/.test(left[i])) i++
      else if (j < right.length && /\s/.test(right[j])) j++
      else return false
    }
    return true
  }
  function tipFields(before, after) {
    const labels = {
      message: 'Message',
      author: 'Author',
      email: 'Author email',
      date: 'Author date',
      committer: 'Committer',
      committerEmail: 'Committer email',
      committed: 'Committer date',
      signature: 'Signature type',
      tree: 'Tree ID',
      parents: 'Parents',
      encoding: 'Encoding header',
    }
    let incomplete = [before, after].some((row) =>
      row.flags.some((flag) =>
        ['legacy', 'lossy', 'truncated', 'malformed'].includes(flag),
      ),
    )
    const fields = Object.entries(labels).map(([key, label]) => {
      const value = (row) =>
        key === 'parents' ? row.parents.join('\n') : row[key]
      let left = value(before),
        right = value(after)
      const changed = left !== right
      // HTML normalizes CRLF, and a trailing newline can be invisible.
      // Quote both sides before clipping so the difference stays in view.
      if (changed && sameNonWhitespace(left, right)) {
        label += ' (whitespace only)'
        left = JSON.stringify(left)
        right = JSON.stringify(right)
      }
      if (Math.max(left.length, right.length) <= 4096)
        return { key, label, left, right, changed }

      // Show the first difference even when the subject and a long body
      // match. Never split a Unicode character at either end of the excerpt.
      incomplete = true
      let offset = 0
      if (changed) {
        while (left[offset] === right[offset]) offset++
        offset = Math.max(0, offset - 120)
      }
      const excerpt = (text) => {
        const start = /[\uDC00-\uDFFF]/.test(text[offset]) ? offset - 1 : offset
        const part = text
          .slice(start, start + 4096)
          .replace(/[\uD800-\uDBFF]$/, '')
        return (
          (start ? '…' : '') +
          part +
          (start + part.length < text.length ? '…' : '')
        )
      }
      return { key, label, left: excerpt(left), right: excerpt(right), changed }
    })
    return { fields, incomplete }
  }
  function tipTable(left, right, comparison) {
    const { fields, incomplete } = tipFields(left, right)
    const changed = fields.filter((field) => field.changed).length
    const heading = ({ id }) => {
      const name = !comparison.backup
        ? id === comparison.base
          ? 'Left commit'
          : 'Right commit'
        : comparison.bothBackups || comparison.backup === id
          ? 'Backup'
          : 'HEAD at comparison'
      return `<th scope="col">${name}<code>${escape(id)}</code></th>`
    }
    const cell = (key, text) => {
      if (key === 'date' || key === 'committed') {
        const date = commitGraph.timestamp(text)
        if (date)
          text = formatBackupDate(date) + ' · original offset ' + text.slice(-5)
      }
      if (!text)
        text =
          key === 'signature' || key === 'parents' || key === 'encoding'
            ? 'None shown'
            : '(empty)'
      return `<td><div dir="auto">${escape(text)}</div></td>`
    }
    const rows = fields
      .map(
        ({ key, label, left, right, changed }) =>
          `<tr class="${changed ? 'different' : 'matching'}"><th scope="row">${label}</th>${cell(key, left)}${cell(key, right)}</tr>`,
      )
      .join('')
    return `<div class="tip-summary"><strong>${
      changed
        ? changed + (changed === 1 ? ' field differs' : ' fields differ')
        : 'The displayed fields match'
    }</strong>
      ${changed && changed < fields.length ? '<label><input type="checkbox" id="showMatchingTips"> Show matching fields</label>' : ''}</div>
      ${incomplete ? '<p class="tip-warning">Some fields are shortened or could not be displayed fully. Check the original commits before deciding.</p>' : ''}
      <table aria-label="Commit fields" class="${changed ? 'changes-only' : ''}">
      <thead><tr><th scope="col">Field</th>${heading(left)}${heading(right)}</tr></thead>
      <tbody>${rows}</tbody></table>`
  }
  async function compareDetails(comparison) {
    if (
      !comparison?.comparing ||
      !comparison.base ||
      comparison.base === comparison.target
    )
      return
    const dialog = document.createElement('dialog')
    dialog.id = 'tipComparison'
    dialog.setAttribute('aria-labelledby', 'tipComparisonTitle')
    dialog.setAttribute('closedby', 'any')
    dialog.innerHTML = `<div class="modal-head"><h2 id="tipComparisonTitle">${comparison.backup ? 'Compare tip commits' : 'Compare commits'}</h2>
      <button type="button" id="closeComparison" class="icon-button" aria-label="Close comparison" autofocus>${icon('x')}</button></div>
      <p>Only these two commits are shown. Earlier commits and other headers can differ. Signature types describe headers only. Verify signatures separately.</p>
      <section aria-live="polite">Reading commits…</section>`
    const close = dialog.querySelector('button')
    close.disabled = true
    close.onclick = () => dialog.close()
    dialog.oncancel = (event) => {
      if (close.disabled) event.preventDefault()
    }
    dialog.onclose = () => dialog.remove()
    document.querySelector('#inspector').append(dialog)
    dialog.showModal()
    const section = dialog.querySelector('section')
    try {
      const [left, right] = await api.compareDetails(
        comparison.base,
        comparison.target,
      )
      if (!dialog.open || !dialog.isConnected) return
      section.innerHTML = tipTable(left, right, comparison)
      const toggle = section.querySelector('#showMatchingTips')
      if (toggle)
        toggle.onchange = () =>
          section
            .querySelector('table')
            .classList.toggle('changes-only', !toggle.checked)
    } catch (error) {
      if (dialog.open && dialog.isConnected) section.textContent = error.message
    } finally {
      close.disabled = false
      if (dialog.open && dialog.isConnected) close.focus()
    }
  }
  return { tipFields, compareDetails }
})()
if (typeof module !== 'undefined') module.exports = commitComparison
