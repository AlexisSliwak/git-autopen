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
  function filter(changes, action, value, hidden) {
    const query = value.trim().toLowerCase()
    return changes.filter(
      (row) =>
        (!action || row.action === action) &&
        row.id.startsWith(query) &&
        !hidden?.has(row.id),
    )
  }
  function targetIndex(value, length) {
    const text = value.trim()
    const number = Number(text)
    return /^\d+$/.test(text) && number > 0 && number <= length
      ? number - 1
      : -1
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
        <input type="search" id="reviewQuery" autocomplete="off" spellcheck="false" maxlength="64" placeholder="Find original commit ID" aria-label="Find original commit ID" autofocus>
      </div>
      ${total > plan.changes.length ? '<p class="review-limit">Showing the first 10,000 commits per action. Search covers this list. Counts include all commits.</p>' : ''}
      <div class="review-marks" ${multiple ? '' : 'hidden'}>
        <label><input type="checkbox" id="reviewHideViewed" aria-controls="reviewList">Hide viewed</label>
        <span id="reviewProgress" role="status"></span>
        <span>Marks and filters leave the plan unchanged.</span>
        <label title="Mark the displayed commit as viewed (V)"><input type="checkbox" id="reviewViewed" aria-keyshortcuts="V">Viewed</label>
      </div>
      <div class="signing-review-body">
        <div id="reviewList" tabindex="0" role="listbox" aria-label="Original commits in parent-first order" aria-keyshortcuts="J K V"></div>
        <section id="reviewDetail" aria-live="polite" aria-label="Commit details" tabindex="0"></section>
      </div>
      <div class="review-controls">
        <button class="button mini" id="reviewPrevious" aria-label="Previous page">${glyph('previous')}</button>
        <button class="button mini" id="reviewNext" aria-label="Next page">${glyph('arrow')}</button>
        <input id="reviewPosition" inputmode="numeric" maxlength="5" aria-label="Go to match number" title="Enter a match number and press Enter">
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
    const number = get('reviewPosition')
    const mark = get('reviewViewed')
    const hide = get('reviewHideViewed')
    const copyId = get('copyReviewedId')
    const copyPage = get('copyReviewedPage')
    const feedback = get('reviewFeedback')
    let rows,
      page,
      position,
      timer,
      inspecting,
      generation = 0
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
        const allViewed =
          hide.checked && filter(plan.changes, kind.value, query.value).length
        details.innerHTML = `<p>${allViewed ? 'All matching commits viewed.' : 'No matching commits. Try a shorter ID or another action.'}</p>
          <button class="button mini quiet" id="reviewClear">Clear filters</button>`
        get('reviewClear').onclick = () => {
          query.value = kind.value = ''
          hide.checked = false
          update()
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
          box.innerHTML = detail(commit)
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
          <code>${escape(id.slice(0, 12))}</code><span class="review-check" ${viewed.has(id) ? '' : 'hidden'}>${icon('check')}<span class="sr-only">Viewed</span></span><span>${actions[action][0]}</span></div>`,
          )
          .join('')
        list.scrollTop = 0
        previous.disabled = page === 0
        next.disabled = page + pageSize >= rows.length
        copyId.disabled = !items.length
        copyPage.hidden = items.length < 2
      }
      number.hidden = rows.length < 2
      number.value = String(position + 1)
      number.removeAttribute('aria-invalid')
      get('reviewCount').textContent =
        rows.length > 1
          ? 'of ' + rows.length.toLocaleString()
          : rows.length
            ? '1 of 1'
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
      rows = filter(
        plan.changes,
        kind.value,
        query.value,
        hide.checked ? viewed : null,
      )
      const index = preferred ? rows.indexOf(preferred) : -1
      select(index < 0 ? fallback : index, true)
    }
    function progress() {
      get('reviewProgress').textContent =
        `Viewed ${viewed.size.toLocaleString()} of ${plan.changes.length.toLocaleString()} listed`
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
    query.oninput = kind.onchange = () => update()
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

    dialog.onkeydown = (event) => {
      if (event.defaultPrevented || event.isComposing || event.altKey) return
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
        update()
        query.focus()
        return
      }
      if (event.target === list || event.target === details) {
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
    progress()
    update()
  }
  return { filter, show, targetIndex }
})()
if (typeof module !== 'undefined') module.exports = signingReview
