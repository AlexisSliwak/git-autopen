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
  // Marks belong only to this in-memory list. They never enter the plan
  // sent to the engine or carry over to a fresh preview.
  const viewedByPlan = new WeakMap()
  const listedByPlan = new WeakMap()
  function filter(changes, action, value, hidden, subjects) {
    const query = value.trim().toLowerCase()
    if (!action && !query && !hidden?.size && !subjects) return changes
    return changes.filter(
      (row) =>
        (!action || row.action === action) &&
        row.id.startsWith(query) &&
        !hidden?.has(row.id) &&
        (!subjects || subjects.has(row.id)),
    )
  }
  // Git returns newest first, including matches that do not change. Advance
  // by all Git hits, but display only listed originals in the plan's order.
  async function searchPage(plan, { filter, query }, graph, previous) {
    const offset = previous?.offset || 0
    const { rows, snapshot, more } = await graph({
      scope: plan.tip,
      order: 'topo',
      filter,
      query,
      offset,
      snapshot: previous?.snapshot || '',
    })
    if ((previous && previous.snapshot !== snapshot) || (more && !rows.length))
      throw new Error('History changed. Start the search again.')
    // Reuse just the ID index across searches. Subjects and query text
    // belong only to the current search in this open dialog.
    let listed = listedByPlan.get(plan)
    if (!listed) {
      listed = new Set(plan.changes.map((row) => row.id))
      listedByPlan.set(plan, listed)
    }
    const subjects = previous?.subjects ?? new Map()
    for (const { id, message } of rows)
      if (listed.has(id)) subjects.set(id, message)
    return { offset: offset + rows.length, snapshot, more, subjects }
  }
  function nextUnviewed(rows, viewed, position, step) {
    for (let distance = 1; distance < rows.length; distance++) {
      const index = (position + distance * step + rows.length) % rows.length
      if (!viewed.has(rows[index].id)) return index
    }
    return -1
  }
  function fitsClipboard(rows) {
    // Main validates one ID width per plan and accepts 2 MiB of clipboard
    // text. Full IDs and LF separators each take one byte per character.
    return (
      rows.length > 0 &&
      rows.length * (rows[0].id.length + 1) - 1 <= 2 * 1024 * 1024
    )
  }
  function targetIndex(value, length) {
    const text = value.trim()
    const number = Number(text)
    return /^\d+$/.test(text) && number > 0 && number <= length
      ? number - 1
      : -1
  }
  function detail(commit, plan) {
    const fields = [
      commit.author,
      commit.email,
      commit.committer,
      commit.committerEmail,
      commit.message,
    ]
    const incomplete = commit.flags.some((flag) =>
      ['legacy', 'lossy', 'truncated', 'malformed'].includes(flag),
    )
    const clipped = incomplete || fields.some((value) => value.length > 4096)
    const message = previewText(commit.message)
    const who = (role, name, address, date) => {
      const instant = commitGraph.timestamp(date)
      const line = !incomplete && copyableIdentity({ name, email: address })
      const label = 'Copy ' + role.toLowerCase() + ' identity'
      const matches =
        !incomplete &&
        (plan.match === 'either' || plan.match === role.toLowerCase()) &&
        name === plan.name &&
        address === plan.email
      const copy = line
        ? `<button class="link" data-person="${escape(line)}" title="${label}" aria-label="${label}">${icon('copy')}</button>`
        : ''
      return `<p><strong>${role}</strong>${copy}${matches ? '<span class="review-match">Profile match</span>' : ''} <bdi>${escape(previewText(name))} &lt;${escape(previewText(address))}&gt;</bdi>${instant ? ' · ' + escape(formatBackupDate(instant)) : ''}</p>`
    }
    return (
      who('Author', commit.author, commit.email, commit.date) +
      who(
        'Committer',
        commit.committer,
        commit.committerEmail,
        commit.committed,
      ) +
      (commit.signature
        ? `<p>Original signature header · ${escape(commit.signature)}</p>`
        : '') +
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
    const multiple = plan.changes.length > 1
    const viewed = viewedByPlan.get(plan) ?? new Set()
    viewedByPlan.set(plan, viewed)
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
        <div class="review-search">
          <select id="reviewField" aria-label="Search originals by"><option value="">Original ID</option><option value="grep">Message</option><option value="author">Author</option><option value="committer">Committer</option></select>
          <input type="search" id="reviewQuery" autocomplete="off" spellcheck="false" maxlength="64" placeholder="Find original commit ID" aria-label="Find original commit ID" autofocus>
          <button class="button mini" id="reviewSearch" hidden>Search</button>
        </div>
      </div>
      <div class="review-search-info"><span id="reviewSearchStatus" role="status"></span>
        <button class="link" id="reviewRestart" hidden>Restart search</button></div>
      ${total > plan.changes.length ? '<p class="review-limit">Showing the first 10,000 commits per action. Filters show only listed IDs. Counts include all commits.</p>' : ''}
      <div class="review-marks" ${multiple ? '' : 'hidden'}>
        <label><input type="checkbox" id="reviewHideViewed" aria-controls="reviewList">Hide viewed</label>
        <span id="reviewProgress" role="status"></span>
        <button class="link" id="reviewUnviewed" title="Next unviewed (N) · Previous unviewed (Shift+N)">Next unviewed</button>
        <span>Marks and filters leave the plan unchanged.</span>
        <label title="Mark the displayed commit as viewed (V)"><input type="checkbox" id="reviewViewed" aria-keyshortcuts="V">Viewed</label>
      </div>
      <div class="signing-review-body">
        <div id="reviewList" tabindex="0" role="listbox" aria-label="Original commits in parent-first order" aria-keyshortcuts="J K V N Shift+N"></div>
        <section id="reviewDetail" aria-live="polite" aria-label="Commit details" tabindex="0"></section>
      </div>
      <div class="review-controls">
        <button class="button mini" id="reviewPrevious" aria-label="Previous page">${glyph('previous')}</button>
        <button class="button mini" id="reviewNext" aria-label="Next page">${glyph('arrow')}</button>
        <input id="reviewPosition" inputmode="numeric" maxlength="5" aria-label="Go to match number" title="Enter a match number and press Enter">
        <span id="reviewCount" role="status"></span>
        <button class="button mini" id="copyReviewedId">${icon('copy')}Copy ID</button>
        <button class="button mini" id="copyReviewedPage">${icon('copy')}Copy page IDs</button>
        <button class="button mini" id="copyReviewedMatches">${icon('copy')}Copy matching IDs</button>
      </div>
      <div id="reviewFeedback" role="status"></div>`
    const get = (id) => dialog.querySelector('#' + id)
    const kind = get('reviewKind')
    kind.value = initial
    const field = get('reviewField')
    const search = get('reviewSearch')
    const status = get('reviewSearchStatus')
    const restart = get('reviewRestart')
    const close = get('closeReview')
    const query = get('reviewQuery')
    const list = get('reviewList')
    const details = get('reviewDetail')
    const previous = get('reviewPrevious')
    const next = get('reviewNext')
    const number = get('reviewPosition')
    const mark = get('reviewViewed')
    const hide = get('reviewHideViewed')
    const unviewed = get('reviewUnviewed')
    const copyId = get('copyReviewedId')
    const copyPage = get('copyReviewedPage')
    const copyMatches = get('copyReviewedMatches')
    const feedback = get('reviewFeedback')
    let rows,
      page,
      position,
      timer,
      inspecting,
      results,
      reading = false,
      generation = 0
    const searchTerm = () => (field.value ? query.value.trim() : '')
    const pending = () => !!searchTerm() && !results
    const visible = (hidden) =>
      filter(
        plan.changes,
        kind.value,
        field.value ? '' : query.value,
        hidden,
        results?.subjects,
      )
    const current = (n) => dialog.open && list.isConnected && n === generation
    function inspect(row) {
      feedback.textContent = ''
      mark.checked = !!row && viewed.has(row.id)
      if (row && inspecting === row) return
      inspecting = row
      const n = ++generation
      clearTimeout(timer)
      mark.disabled = true
      details.scrollTop = 0
      if (!row) {
        const message = pending()
          ? 'Press Enter or choose Search to find matching commits.'
          : hide.checked && visible().length
            ? 'All matching commits viewed.'
            : results
              ? 'No matching commits in these results. Try another search or action.'
              : 'No matching commits. Try a shorter ID or another action.'
        details.innerHTML = `<p>${message}</p>
          <button class="button mini quiet" id="reviewClear">Clear filters</button>`
        get('reviewClear').onclick = () => {
          if (reading) return
          query.value = kind.value = field.value = ''
          hide.checked = false
          resetSearch()
          query.focus()
        }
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
          box.innerHTML = detail(commit, plan)
          for (const button of box.querySelectorAll('[data-person]'))
            button.onclick = () =>
              copyText(button.dataset.person, 'Identity copied.')
          updateButtons()
          mark.disabled = false
        } catch (error) {
          if (!current(n)) return
          inspecting = null
          box.innerHTML = `<p>${escape(error.message)}</p><button class="button mini" id="reviewRetry">Retry</button>`
          get('reviewRetry').onclick = () => {
            details.focus()
            inspect(row)
          }
        }
      }, 120)
    }

    function updateButtons() {
      const fits = fitsClipboard(rows)
      copyId.disabled = reading || !rows.length
      copyPage.disabled = reading
      copyMatches.disabled = reading || !fits
      for (const button of details.querySelectorAll('[data-person]'))
        button.disabled = reading
      copyMatches.title = fits
        ? `Copy ${rows.length.toLocaleString()} matching IDs across loaded pages`
        : 'Too many IDs for the clipboard. Narrow the list or copy a page.'
      unviewed.disabled = rows.length < 2 || viewed.size === plan.changes.length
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
            ) => `<div role="option" id="reviewRow${page + i}" data-position="${page + i}" title="${escape(id)}" aria-posinset="${page + i + 1}" aria-setsize="${rows.length}">
          <code>${escape(id.slice(0, 12))}</code><span class="review-check" ${viewed.has(id) ? '' : 'hidden'}>${icon('check')}<span class="sr-only">Viewed</span></span><span>${actions[action][0]}</span>${results ? `<bdi class="review-subject">${escape(results.subjects.get(id) || '(No subject)')}</bdi>` : ''}</div>`,
          )
          .join('')
        list.scrollTop = 0
        previous.disabled = page === 0
        next.disabled = page + pageSize >= rows.length
        copyPage.hidden = items.length < 2
        copyMatches.hidden = rows.length <= pageSize
        updateButtons()
      }
      number.hidden = rows.length < 2
      number.value = String(position + 1)
      number.removeAttribute('aria-invalid')
      get('reviewCount').textContent =
        rows.length > 1
          ? 'of ' + rows.length.toLocaleString()
          : rows.length
            ? '1 of 1'
            : pending()
              ? ''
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
    function update(preferred, fallback = 0) {
      rows = pending() ? [] : visible(hide.checked ? viewed : null)
      const index = preferred ? rows.indexOf(preferred) : -1
      select(index < 0 ? fallback : index, true)
    }
    function searchControls() {
      field.disabled = close.disabled = query.readOnly = reading
      updateButtons()
      search.hidden = !field.value
      search.disabled = reading || !searchTerm() || (results && !results.more)
      search.textContent = results?.more ? 'Find more' : 'Search'
      restart.hidden = reading || !results?.more
      list.setAttribute('aria-busy', String(reading))
      const clear = get('reviewClear')
      if (clear) clear.disabled = reading
      status.textContent = reading
        ? 'Searching original history…'
        : results
          ? `${results.subjects.size.toLocaleString()} listed · ${results.offset.toLocaleString()} Git match${results.offset === 1 ? '' : 'es'}${results.more ? ' so far. Choose Find more to continue.' : '.'}`
          : field.value
            ? 'Search Git from the original tip. Only listed commits appear here.'
            : ''
    }
    function resetSearch() {
      results = null
      query.maxLength = field.value ? 4096 : 64
      query.placeholder = {
        '': 'Find original commit ID',
        grep: 'Find message text',
        author: 'Find author name or email',
        committer: 'Find committer name or email',
      }[field.value]
      query.setAttribute('aria-label', query.placeholder)
      update()
      searchControls()
    }
    async function find(again = false) {
      if (reading || !searchTerm() || (results && !results.more)) return
      reading = true
      feedback.textContent = ''
      // The modal makes the normal progress bar inert. Move the existing
      // cancel control here until the main process ends this read.
      const progressBar = cancelRead.parentElement
      close.before(cancelRead)
      searchControls()
      try {
        const page = await searchPage(
          plan,
          { filter: field.value, query: searchTerm() },
          api.graph,
          again ? null : results,
        )
        if (!dialog.open || !list.isConnected) return
        results = page
        update(rows[position])
      } catch (error) {
        if (dialog.open && list.isConnected)
          feedback.textContent =
            error.message + (results ? ' Keeping earlier matches.' : '')
      } finally {
        reading = false
        // A rejected request can return before any read started.
        if (dialog.contains(cancelRead)) progressBar.append(cancelRead)
        if (dialog.open && list.isConnected) {
          searchControls()
          if (
            !dialog.contains(document.activeElement) ||
            document.activeElement === cancelRead
          )
            query.focus()
        }
      }
    }
    function skipViewed(step) {
      const index = nextUnviewed(rows, viewed, position, step)
      if (index < 0) {
        feedback.textContent = 'No other unviewed commits in this list.'
        return
      }
      select(index)
      list.focus()
    }
    function progress() {
      get('reviewProgress').textContent =
        `Viewed ${viewed.size.toLocaleString()} of ${plan.changes.length.toLocaleString()} listed`
      updateButtons()
    }
    async function copyText(text, message) {
      if (!text || reading) return
      const n = generation
      try {
        await api.copy(text)
        if (current(n)) feedback.textContent = message
      } catch (error) {
        if (current(n)) feedback.textContent = error.message
      }
    }
    function copy(items) {
      return copyText(
        items.map((row) => row.id).join('\n'),
        items.length === 1
          ? 'Commit ID copied.'
          : `${items.length.toLocaleString()} commit IDs copied.`,
      )
    }
    close.onclick = () => dialog.close()
    dialog.oncancel = (event) => {
      if (reading) event.preventDefault()
    }
    field.onchange = () => {
      resetSearch()
      query.focus()
      query.select()
    }
    query.oninput = resetSearch
    search.onclick = () => find()
    restart.onclick = () => find(true)
    unviewed.onclick = () => skipViewed(1)
    kind.onchange = () => update()
    hide.onchange = () => update(rows[position])
    mark.onchange = () => {
      const row = rows[position]
      if (!row || mark.disabled) return
      if (mark.checked) viewed.add(row.id)
      else viewed.delete(row.id)
      progress()
      if (hide.checked) {
        update(null, position)
        ;(rows.length ? list : hide).focus()
      } else
        get('reviewRow' + position).querySelector('.review-check').hidden =
          !mark.checked
    }
    number.onfocus = () => number.select()
    number.onblur = () => {
      number.value = String(position + 1)
      if (number.hasAttribute('aria-invalid')) {
        number.removeAttribute('aria-invalid')
        feedback.textContent = ''
      }
    }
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
    copyMatches.onclick = () => copy(rows)

    dialog.onkeydown = (event) => {
      if (
        reading ||
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey
      )
        return
      if (event.metaKey || event.ctrlKey) {
        if (shortcutCombination(event) === 'F') {
          event.preventDefault()
          query.focus()
          query.select()
        } else if (
          shortcutCombination(event) === 'C' &&
          event.target === list &&
          document.getSelection().isCollapsed
        ) {
          event.preventDefault()
          if (!event.repeat) copyId.click()
        }
        return
      }
      if (event.target === number && ['Enter', 'Escape'].includes(event.key)) {
        event.preventDefault()
        if (event.key === 'Enter') {
          const index = targetIndex(number.value, rows.length)
          if (index < 0) {
            number.setAttribute('aria-invalid', 'true')
            feedback.textContent =
              'Enter a position from 1 to ' + rows.length.toLocaleString() + '.'
            number.select()
            return
          }
          select(index)
        }
        list.focus()
        return
      }
      if (event.key === 'Escape' && query.value) {
        event.preventDefault()
        query.value = ''
        resetSearch()
        query.focus()
        return
      }
      if (event.target === list || event.target === details) {
        if (event.key.toLowerCase() === 'n' && multiple) {
          event.preventDefault()
          if (!event.repeat) skipViewed(event.shiftKey ? -1 : 1)
          return
        }
        if (event.key === 'v' && multiple) {
          event.preventDefault()
          if (!event.repeat) mark.click()
          return
        }
        if (event.key === 'j' || event.key === 'k') {
          event.preventDefault()
          select(position + (event.key === 'j' ? 1 : -1))
          return
        }
      }
      if (event.target !== query && event.target !== list) return
      if (event.target === query && event.key === 'Enter' && pending()) {
        event.preventDefault()
        if (!event.repeat) find()
        return
      }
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
      // A previous close can arrive after a new detail read is scheduled.
      if (dialog.open) return
      clearTimeout(timer)
      dialog.onclose = dialog.onkeydown = dialog.oncancel = null
      dialog.replaceChildren()
    }
    dialog.showModal()
    update()
    progress()
  }
  return { filter, show, targetIndex, searchPage, nextUnviewed, fitsClipboard }
})()
if (typeof module !== 'undefined') module.exports = signingReview
