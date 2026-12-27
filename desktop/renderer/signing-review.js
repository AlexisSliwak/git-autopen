'use strict'

const signingReview = (() => {
  const actions = {
    replace: [
      'Replace signature',
      'The existing signature did not verify with the chosen key. It may be valid with another key.',
    ],
    resign: [
      'Re-sign',
      'A parent ID changes, so the same key must sign the new commit again.',
    ],
    sign: [
      'First signature',
      'This unsigned commit matches the signing profile.',
    ],
    recreate: [
      'Recreate only',
      'A parent ID changes. This commit does not match the profile and stays unsigned.',
    ],
  }
  const pageSize = 50
  function filter(changes, action, value) {
    const query = value.trim().toLowerCase()
    return changes.filter(
      (row) => (!action || row.action === action) && row.id.startsWith(query),
    )
  }
  function detail(commit) {
    const fields = [
      commit.author,
      commit.email,
      commit.committer,
      commit.committerEmail,
      commit.message,
    ]
    const clipped =
      fields.some((value) => value.length > 4096) ||
      commit.flags.some((flag) =>
        ['legacy', 'lossy', 'truncated', 'malformed'].includes(flag),
      )
    const [author, email, committer, committerEmail, message] =
      fields.map(previewText)
    const who = (role, name, address, date) => {
      const instant = commitGraph.timestamp(date)
      return `<p><strong>${role}</strong> <bdi>${escape(name)} &lt;${escape(address)}&gt;</bdi>${instant ? ' · ' + escape(formatBackupDate(instant)) : ''}</p>`
    }
    return (
      who('Author', author, email, commit.date) +
      who('Committer', committer, committerEmail, commit.committed) +
      `<pre dir="auto">${escape(message.trimEnd() || '(no message)')}</pre>${clipped ? '<p>This preview may be incomplete. Inspect the original ID in History.</p>' : ''}`
    )
  }
  function show(plan, initial = '') {
    if (!plan?.changes.length) return
    const dialog = document.querySelector('#signingReview')
    const counts = {
      replace: plan.replacements,
      resign: plan.resignatures,
      sign: plan.toSign - plan.replacements - plan.resignatures,
      recreate: plan.descendants,
    }
    const total = plan.toSign + plan.descendants
    const choices = Object.entries(counts)
      .filter(([, count]) => count)
      .map(
        ([action, count]) =>
          `<option value="${action}">${actions[action][0]} · ${count.toLocaleString()}</option>`,
      )
      .join('')

    dialog.innerHTML = `<div class="modal-head">
      <h2 id="reviewHeading">${plan.newTip ? 'Original commits' : 'Affected commits'}</h2>
      <button class="icon-button" aria-label="Close" id="closeReview">${icon('x')}</button></div>
      <div class="review-filters">
        <select id="reviewKind" aria-label="Signing action"><option value="">All actions · ${total.toLocaleString()}</option>${choices}</select>
        <input type="search" id="reviewQuery" autocomplete="off" spellcheck="false" maxlength="64" placeholder="Find original commit ID" aria-label="Find original commit ID" autofocus>
      </div>
      ${total > plan.changes.length ? '<p class="review-limit">Showing the first 10,000 commits per action. Search covers this list. Counts include all commits.</p>' : ''}
      <div class="signing-review-body">
        <div id="reviewList" tabindex="0" role="listbox" aria-label="Original commits in parent-first order"></div>
        <section id="reviewDetail" aria-live="polite" aria-label="Commit details" tabindex="0"></section>
      </div>
      <div class="review-controls">
        <button class="button mini" id="reviewPrevious" aria-label="Previous page">${glyph('previous')}</button>
        <button class="button mini" id="reviewNext" aria-label="Next page">${glyph('arrow')}</button>
        <span id="reviewCount" role="status"></span>
        <button class="button mini" id="copyReviewedId">${icon('copy')}Copy ID</button>
        <button class="button mini" id="copyReviewedPage">${icon('copy')}Copy page IDs</button>
      </div>
      <div id="reviewFeedback" role="status"></div>`
    const get = (id) => dialog.querySelector('#' + id)
    const kind = get('reviewKind')
    kind.value = initial
    const query = get('reviewQuery')
    const list = get('reviewList')
    const details = get('reviewDetail')
    const previous = get('reviewPrevious')
    const next = get('reviewNext')
    const copyId = get('copyReviewedId')
    const copyPage = get('copyReviewedPage')
    const feedback = get('reviewFeedback')
    let rows,
      page,
      position,
      timer,
      generation = 0
    const current = (n) => dialog.open && list.isConnected && n === generation
    function inspect(row) {
      const n = ++generation
      clearTimeout(timer)
      feedback.textContent = ''
      details.scrollTop = 0
      if (!row) {
        details.innerHTML =
          '<p>No matching commits. Try a shorter ID or another action.</p>'
        return
      }
      const [label, reason] = actions[row.action]
      details.innerHTML = `<h3>${label}</h3><p>${reason}</p><code>${escape(row.id)}</code><div>Reading commit…</div>`
      // A quick pass over the list should not queue a read for each row.
      timer = setTimeout(async () => {
        if (!current(n)) return
        const box = details.lastElementChild
        try {
          const commit = await api.detail(row.id)
          if (!current(n)) return
          if (commit.id !== row.id)
            throw new Error('Unexpected commit. Refresh the preview.')
          box.innerHTML = detail(commit)
        } catch (error) {
          if (current(n)) box.textContent = error.message
        }
      }, 120)
    }

    function select(index, refresh = false) {
      const target = Math.max(0, Math.min(index, rows.length - 1))
      if (!refresh && position === target) return
      position = target
      const start = position - (position % pageSize)
      if (refresh || page !== start) {
        page = start
        const items = rows.slice(page, page + pageSize)
        list.innerHTML = items
          .map(
            (
              { action, id },
              i,
            ) => `<div role="option" id="reviewRow${page + i}" data-position="${page + i}" title="${escape(id)}">
          <code>${escape(id.slice(0, 12))}</code><span>${actions[action][0]}</span></div>`,
          )
          .join('')
        list.scrollTop = 0
        previous.disabled = page === 0
        next.disabled = page + pageSize >= rows.length
        copyId.disabled = !items.length
        copyPage.hidden = items.length < 2
      }
      get('reviewCount').textContent = rows.length
        ? `${position + 1} of ${rows.length.toLocaleString()}`
        : 'No matches'
      list
        .querySelector('[aria-selected=true]')
        ?.setAttribute('aria-selected', 'false')
      const selected = get('reviewRow' + position)
      if (selected) {
        selected.setAttribute('aria-selected', 'true')
        list.setAttribute('aria-activedescendant', selected.id)
        selected.scrollIntoView({ block: 'nearest' })
      } else list.removeAttribute('aria-activedescendant')
      inspect(rows[position])
    }
    function update() {
      rows = filter(plan.changes, kind.value, query.value)
      select(0, true)
    }
    async function copy(items) {
      const n = generation
      try {
        await api.copy(items.map((row) => row.id).join('\n'))
        if (current(n))
          feedback.textContent =
            items.length === 1
              ? 'Commit ID copied.'
              : `${items.length} commit IDs copied.`
      } catch (error) {
        if (current(n)) feedback.textContent = error.message
      }
    }
    get('closeReview').onclick = () => dialog.close()
    query.oninput = kind.onchange = update
    list.onclick = (event) => {
      const item = event.target.closest('[data-position]')
      if (item) select(Number(item.dataset.position))
    }
    previous.onclick = () => {
      select(page - pageSize)
      list.focus()
    }
    next.onclick = () => {
      select(page + pageSize)
      list.focus()
    }
    copyId.onclick = () => copy([rows[position]])
    copyPage.onclick = () => copy(rows.slice(page, page + pageSize))

    dialog.onkeydown = (event) => {
      if (event.defaultPrevented || event.isComposing || event.altKey) return
      if (event.metaKey || event.ctrlKey) {
        if (shortcutCombination(event) === 'F') {
          event.preventDefault()
          query.focus()
          query.select()
        }
        return
      }
      if (event.key === 'Escape' && query.value) {
        event.preventDefault()
        query.value = ''
        update()
        query.focus()
        return
      }
      if (event.target !== query && event.target !== list) return
      const destinations = {
        ArrowDown: position + 1,
        ArrowUp: position - 1,
        PageDown: position + pageSize,
        PageUp: position - pageSize,
      }
      if (event.target === list)
        Object.assign(destinations, { Home: 0, End: rows.length - 1 })
      if (Object.hasOwn(destinations, event.key)) {
        event.preventDefault()
        select(destinations[event.key])
      } else if (event.key === 'Enter' && rows.length) {
        event.preventDefault()
        if (event.target === query) list.focus()
        else details.focus()
      }
    }
    dialog.onclose = () => {
      clearTimeout(timer)
      if (dialog.open) return
      dialog.onclose = dialog.onkeydown = null
      dialog.replaceChildren()
    }
    dialog.showModal()
    update()
  }
  return { filter, show }
})()
if (typeof module !== 'undefined') module.exports = signingReview
