// A native menu reflects only the actions allowed at the click location.
function textMenu({ isEditable, selectionText, editFlags }) {
  const roles = isEditable
    ? ['cut', 'copy', 'paste', 'selectAll']
    : selectionText
      ? ['copy']
      : []
  return roles.map((role) => ({
    role,
    enabled: !!editFlags['can' + role[0].toUpperCase() + role.slice(1)],
  }))
}

const notify = new Set([
  'preview',
  'previewEdits',
  'testSign',
  'apply',
  'applyEdits',
  'reverse',
])

function windowProgress(win) {
  let show,
    clear,
    started,
    began = null,
    visible = false,
    flashing = false
  function stop() {
    clearTimeout(show)
    clearTimeout(clear)
    started = null
    if (visible && !win.isDestroyed()) win.setProgressBar(-1)
    visible = false
  }
  function focus() {
    if (flashing && !win.isDestroyed()) win.flashFrame(false)
    flashing = false
  }
  function reset() {
    began = null
    stop()
    focus()
  }
  function begin() {
    clearTimeout(clear)
    began = performance.now()
    started ??= began
    if (!visible)
      show = setTimeout(
        () => {
          if (win.isDestroyed()) return
          win.setProgressBar(2)
          visible = true
        },
        Math.max(0, 2000 - (began - started)),
      )
  }
  // Answering a native dialog is not work. Restart the clock when it closes.
  function pause(paused) {
    if (began == null) return false
    stop()
    if (!paused) begin()
    return true
  }
  function start(channel) {
    begin()
    return (canceled) => {
      clearTimeout(show)
      if (began == null || win.isDestroyed()) return
      const elapsed = performance.now() - began
      began = null
      // Consecutive pages share a progress bar, even across IPC round trips.
      clear = setTimeout(stop, 150)
      if (
        !canceled &&
        notify.has(channel) &&
        elapsed > 10000 &&
        !win.isFocused()
      ) {
        win.flashFrame(true)
        flashing = true
      }
    }
  }
  return { start, pause, reset, focus }
}

module.exports = { textMenu, windowProgress }
