'use strict'

const windowTools = (() => {
  function titlePart(text) {
    const clean = text
      .replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, '')
      .trim()
    return clean.length > 64
      ? clean.slice(0, 63).replace(/[\uD800-\uDBFF]$/, '') + '…'
      : clean
  }

  function title(label, branch, channel, version) {
    if (!label) return 'Git Autopen · ' + channel + ' ' + version
    return [
      titlePart(label) || 'Repository',
      branch ? titlePart(branch) || 'Branch' : 'Detached HEAD',
      channel === 'Nightly' ? 'Git Autopen Nightly' : 'Git Autopen',
    ].join(' · ')
  }

  function zoomKey(event, mac) {
    if (
      event.altKey ||
      event.isComposing ||
      !(mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
    )
      return
    const { key, code } = event
    if (key === '+' || key === '=' || code === 'NumpadAdd') return 'in'
    if (key === '-' || code === 'NumpadSubtract') return 'out'
    // Some layouts need Shift for a digit. With NumLock off, 0 is Insert.
    if (key === '0' || (code === 'Digit0' && !event.shiftKey)) return 'reset'
  }

  function zoomLevel(levels, current, change) {
    const index = levels.indexOf(current)
    if (change === 'reset') return 100
    if (change === 'in') return levels[index + 1] ?? current
    if (change === 'out') return levels[index - 1] ?? current
    return levels.includes(change) ? change : current
  }

  function refreshSelector(page, dialog) {
    if (dialog) return dialog.id === 'trackedFiles' ? '#trackedRefresh' : null
    return {
      history: '[data-h=reload]',
      workspace: '[data-action=checkRepository]',
      backups: '[data-action=backups]',
      settings: '[data-action=refreshLog]',
    }[page]
  }

  function elapsed(line) {
    let timer, began
    function tick() {
      const seconds = Math.floor((performance.now() - began) / 1000)
      if (seconds >= 5)
        line.textContent =
          Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
      timer = setTimeout(tick, 1000)
    }
    function stop() {
      clearTimeout(timer)
      line.textContent = ''
    }
    function start() {
      stop()
      began = performance.now()
      timer = setTimeout(tick, 5000)
    }
    return { start, stop }
  }

  function notices(el) {
    let timer, remaining, began
    function hide() {
      clearTimeout(timer)
      el.hidden = true
    }
    function resume() {
      if (el.hidden) return
      began = performance.now()
      timer = setTimeout(hide, remaining)
    }
    el.addEventListener('pointerenter', () => {
      clearTimeout(timer)
      if (began != null) remaining -= performance.now() - began
      began = null
    })
    el.addEventListener('pointerleave', resume)
    // A notice can cover a control. Click to close it without moving focus.
    el.addEventListener('mousedown', (event) => event.preventDefault())
    el.addEventListener('click', hide)
    function show(message) {
      clearTimeout(timer)
      el.textContent = message
      el.hidden = false
      el.scrollTop = 0
      remaining = Math.max(3500, Math.min(10000, message.length * 65))
      began = null
      if (!el.matches(':hover')) resume()
    }
    return { show, hide }
  }
  return { title, zoomKey, zoomLevel, refreshSelector, elapsed, notices }
})()

if (typeof module !== 'undefined') module.exports = windowTools
