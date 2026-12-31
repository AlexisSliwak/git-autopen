'use strict'

const editorControls = (() => {
  function orderKey(event) {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return false
    const up = event.key === 'ArrowUp'
    if (!up && event.key !== 'ArrowDown') return false
    const control = event.target.closest?.('#editForm .edit-order button')
    if (!control) return false
    const action = up ? 'moveUp' : 'moveDown'
    control
      .closest('li')
      .querySelector('[data-h=' + action + ']')
      .click()
    return true
  }

  // Find the gap between row centers, accounting for removal of the source.
  function destination(rows, from, y) {
    let low = 0,
      high = rows.length
    while (low < high) {
      const mid = (low + high) >>> 1
      const rect = rows[mid].getBoundingClientRect()
      if (y < rect.top + rect.height / 2) high = mid
      else low = mid + 1
    }
    return low > from ? low - 1 : low
  }

  // Pointer capture keeps this gesture out of native file drag and drop.
  function reorder(list, move) {
    const pane = list.closest('.scroll-pane')
    let dragging = false
    let cancelClick = false
    list.addEventListener(
      'click',
      (event) => {
        if (!cancelClick || !event.detail) return
        event.preventDefault()
        event.stopPropagation()
      },
      true,
    )
    list.addEventListener('pointerdown', (event) => {
      if (dragging || !event.isPrimary || event.button !== 0 || model.busy)
        return
      cancelClick = false
      const handle = event.target.closest('.order-position')
      if (!handle) return
      const { pointerId, clientX, clientY } = event
      const from = Number(handle.dataset.index)
      const source = list.children[from]
      const listeners = new AbortController()
      const options = { signal: listeners.signal }
      let x = clientX,
        y = clientY,
        target,
        marker,
        frame
      handle.setPointerCapture(pointerId)
      dragging = true

      function clearMarker() {
        marker?.classList.remove('order-above', 'order-below')
        marker = null
      }
      function cancel() {
        listeners.abort()
        cancelAnimationFrame(frame)
        clearMarker()
        source.classList.remove('order-dragging')
        dragging = false
        if (handle.hasPointerCapture(pointerId))
          handle.releasePointerCapture(pointerId)
      }
      function position(x, y) {
        const rect = list.getBoundingClientRect()
        const area = pane.getBoundingClientRect()
        const top = Math.max(0, area.top)
        const bottom = Math.min(innerHeight, area.bottom)
        // It is easy to overshoot the first or last row. Allow about one row
        // of drift and use the nearest position still in view.
        const drift = 40
        const inside =
          x >= rect.left - drift &&
          x <= rect.right + drift &&
          y >= Math.max(top, rect.top) - drift &&
          y <= Math.min(bottom, rect.bottom) + drift
        const nearest = Math.max(top, Math.min(bottom, y))
        return {
          rect,
          top,
          bottom,
          next: inside ? destination(list.children, from, nearest) : null,
        }
      }
      function update() {
        if (!list.isConnected || model.busy) return cancel()
        const { rect, top, bottom, next } = position(x, y)
        if (next !== target) {
          clearMarker()
          target = next
          if (target != null && target !== from) {
            marker = list.children[target]
            marker.classList.add(target < from ? 'order-above' : 'order-below')
          }
        }
        if (next == null) return
        const edge = Math.min(40, (bottom - top) / 4)
        const delta =
          Math.max(0, y - bottom + edge) - Math.max(0, top + edge - y)
        const step = Math.sign(delta) * Math.ceil(Math.abs(delta) / 3)
        // Stop when either end of the list comes into view. Scrolling further
        // would move the first or last row away from the pointer.
        const up = Math.min(0, rect.top - top - 8)
        const down = Math.max(0, rect.bottom - bottom + 8)
        const before = pane.scrollTop
        pane.scrollTop += Math.max(up, Math.min(down, step))
        if (pane.scrollTop !== before) frame = requestAnimationFrame(update)
      }
      handle.addEventListener(
        'pointermove',
        (e) => {
          if (e.pointerId !== pointerId) return
          x = e.clientX
          y = e.clientY
          if (!cancelClick && Math.hypot(x - clientX, y - clientY) < 4) return
          cancelClick = true
          source.classList.add('order-dragging')
          cancelAnimationFrame(frame)
          update()
        },
        options,
      )
      handle.addEventListener(
        'pointerup',
        (e) => {
          if (e.pointerId !== pointerId) return
          // The release can arrive beyond the last pointermove, even outside the list.
          const drop =
            cancelClick && list.isConnected && !model.busy
              ? position(e.clientX, e.clientY).next
              : null
          cancel()
          if (drop != null && drop !== from) move(from, drop)
        },
        options,
      )
      document.addEventListener(
        'lostpointercapture',
        (e) => {
          if (e.pointerId === pointerId) cancel()
        },
        options,
      )
      window.addEventListener('blur', cancel, options)
      window.addEventListener(
        'keydown',
        (e) => {
          if (e.key !== 'Escape') return
          e.preventDefault()
          e.stopPropagation()
          cancelClick = true
          cancel()
        },
        { ...options, capture: true },
      )
    })
  }

  const identities =
    typeof module !== 'undefined' ? require('./signing.js') : signingKeys
  const indexes = new WeakMap()
  const trailerPrefix = 'Co-authored-by: '
  function candidate(person) {
    if (!person) return
    const { name, email } = person
    if (typeof name !== 'string' || typeof email !== 'string') return
    const label = name + ' <' + email + '>'
    if (identities.parseIdentity(label))
      return { name, email, label, search: label.toLowerCase() }
  }
  function suggestions(people, profile, text, trailer = false) {
    // Cache by the sorted tally itself. A new graph gets a new tally.
    if (!indexes.has(people))
      indexes.set(people, people.map(candidate).filter(Boolean))
    const term = text.trim().toLowerCase()
    const matches = (person) =>
      trailer
        ? trailerPrefix.length + person.label.length <= 4096 &&
          ('co-authored-by: ' + person.search).includes(term)
        : person.search.includes(term)
    const options = []
    for (const person of indexes.get(people)) {
      if (matches(person)) options.push(person)
      if (options.length === 5) break
    }
    const saved = candidate(profile)
    if (
      saved &&
      matches(saved) &&
      !options.some((p) => p.label === saved.label)
    )
      options.push(saved)
    return options
  }
  function suggestPeople(form, list) {
    let field,
      options,
      index,
      filling = false
    function hide() {
      if (!field) return
      list.hidePopover()
      field.ariaExpanded = 'false'
      field.removeAttribute('aria-activedescendant')
      field = null
    }
    function show(input, text) {
      const trailer = input.dataset.field === 'trailer'
      options = suggestions(
        historyWorkspace.identities('either'),
        model.repo.profile,
        text,
        trailer,
      )
      if (!options.length) return hide()
      field = input
      index = -1
      field.ariaExpanded = 'true'
      field.removeAttribute('aria-activedescendant')
      list.innerHTML = options
        .map(
          ({ name, email }, i) =>
            `<div id="edit-person-${i}" role="option" aria-selected="false" data-person="${i}">${trailer ? trailerPrefix : ''}<bdi>${escape(name)}</bdi> &lt;<bdi>${escape(email)}</bdi>&gt;</div>`,
        )
        .join('')
      if (!list.matches(':popover-open')) list.showPopover()
      list.scrollTop = 0
    }
    function choose(person) {
      if (!field || !person || model.busy) return
      const key = field.dataset.field
      hide()
      const values =
        key === 'trailer'
          ? { trailer: trailerPrefix + person.label }
          : ['author', 'email'].includes(key)
            ? { author: person.name, email: person.email }
            : { committer: person.name, committerEmail: person.email }
      // Use the normal validation, override and recovery path for both fields.
      filling = true
      try {
        for (const [id, value] of Object.entries(values)) {
          const input = form.querySelector('#edit-' + id)
          input.value = value
          input.dispatchEvent(new Event('input', { bubbles: true }))
        }
      } finally {
        filling = false
      }
      announce(
        key === 'trailer'
          ? 'Co-author trailer filled.'
          : 'Name and email filled.',
      )
    }
    list.addEventListener('mousedown', (event) => event.preventDefault())
    list.addEventListener('click', (event) => {
      const item = event.target.closest('[data-person]')
      if (item) choose(options[Number(item.dataset.person)])
    })
    for (const input of form.querySelectorAll('[aria-controls="editPeople"]')) {
      // The field stays active while another window has focus. Do not reopen
      // the list when the user returns.
      let away = false
      input.addEventListener('focus', () => {
        if (!away) show(input, '')
        away = false
      })
      input.addEventListener('blur', () => {
        away = document.activeElement === input
        hide()
      })
      input.addEventListener('input', () => {
        if (!filling && document.activeElement === input)
          show(input, input.value)
      })
      input.addEventListener('keydown', (event) => {
        if (
          event.isComposing ||
          event.altKey ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey
        )
          return
        const { key } = event
        if (key === 'Escape' && field) hide()
        else if (key === 'Enter' && field && index >= 0) choose(options[index])
        else if (key === 'ArrowDown' || key === 'ArrowUp') {
          if (!field) show(input, input.value)
          if (!field) return
          if (index >= 0) list.children[index].ariaSelected = 'false'
          const last = options.length - 1
          if (key === 'ArrowDown') index = index === last ? 0 : index + 1
          else index = index <= 0 ? last : index - 1
          const item = list.children[index]
          item.ariaSelected = 'true'
          input.setAttribute('aria-activedescendant', item.id)
          item.scrollIntoView({ block: 'nearest' })
        } else return
        event.preventDefault()
      })
    }
  }

  return { orderKey, destination, reorder, suggestions, suggestPeople }
})()

if (typeof module !== 'undefined') module.exports = editorControls
