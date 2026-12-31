'use strict'

// Navigate in display order. A commit is identified by its original ID and
// a file by its index in the original diff, even after sorting or filtering.
const reviewList = (() => {
  function nextUnviewed(rows, viewed, position, step, key = (row) => row.id) {
    for (let distance = 1; distance < rows.length; distance++) {
      const index = (position + distance * step + rows.length) % rows.length
      if (!viewed.has(key(rows[index]))) return index
    }
    return -1
  }
  // All commits in a plan use the same object format. Check even a paged
  // result against the clipboard limit before assembling the ID list.
  function fitsClipboard(rows, count = rows.length) {
    return (
      rows.length > 0 && count * (rows[0].id.length + 1) - 1 <= 2 * 1024 * 1024
    )
  }
  return { nextUnviewed, fitsClipboard }
})()
if (typeof module !== 'undefined') module.exports = reviewList
