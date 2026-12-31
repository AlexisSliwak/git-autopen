const { isDeepStrictEqual } = require('node:util')

// One entry per distinct dictionary in Electron 45.7.0's hunspell_dictionaries.zip.
// Use Chromium's active file versions and byte sizes, excluding aliases and old files.
const dictionaries = [
  ['af', 'Afrikaans', 2100027],
  ['sq', 'Albanian', 1645240],
  ['hy', 'Armenian', 2191121],
  ['bg', 'Bulgarian', 1057506],
  ['ca', 'Catalan', 1156964],
  ['hr', 'Croatian', 1588645],
  ['cs', 'Czech', 3108527],
  ['da', 'Danish', 970965],
  ['nl', 'Dutch', 1807935],
  ['en-AU', 'English (Australia)', 453801],
  ['en-CA', 'English (Canada)', 451827],
  ['en-GB', 'English (UK)', 452008],
  ['en-GB-oxendict', 'English (UK, Oxford)', 451953],
  ['en-US', 'English (US)', 451982],
  ['et', 'Estonian', 2458725],
  ['fo', 'Faroese', 1537517],
  ['fr', 'French', 1074744],
  ['gl', 'Galician', 2252121],
  ['de', 'German', 6811094],
  ['el', 'Greek', 6452802],
  ['he', 'Hebrew', 2272411],
  ['hi', 'Hindi', 223868],
  ['hu', 'Hungarian', 2784888],
  ['id', 'Indonesian', 231105],
  ['it', 'Italian', 983219],
  ['ko', 'Korean', 11476456],
  ['lv', 'Latvian', 1828731],
  ['lt', 'Lithuanian', 917849],
  ['nb', 'Norwegian Bokmål', 1534513],
  ['fa', 'Persian', 1044412],
  ['pl', 'Polish', 3233589],
  ['pt-BR', 'Portuguese (Brazil)', 3923495],
  ['pt-PT', 'Portuguese (Portugal)', 407258],
  ['ro', 'Romanian', 1478687],
  ['ru', 'Russian', 2309618],
  ['sr', 'Serbian (Cyrillic)', 3682587],
  ['sh', 'Serbian (Latin)', 2755632],
  ['sk', 'Slovak', 1668425],
  ['sl', 'Slovenian', 2020525],
  ['es', 'Spanish', 785066],
  ['sv', 'Swedish', 1487321],
  ['tg', 'Tajik', 1173108],
  ['ta', 'Tamil', 1410211],
  ['tr', 'Turkish', 9644083],
  ['uk', 'Ukrainian', 5327186],
  ['vi', 'Vietnamese', 60036],
  ['cy', 'Welsh', 490804],
].map(([code, name, bytes]) => ({ code, name, bytes }))

const codes = new Set(dictionaries.map((item) => item.code))

function validLanguages(value) {
  return (
    Array.isArray(value) &&
    value.length <= codes.size &&
    new Set(value).size === value.length &&
    Array.from(value).every((code) => codes.has(code))
  )
}

function systemLanguage(locale) {
  try {
    const tag = new Intl.Locale(locale.replaceAll('_', '-'))
    if (codes.has(tag.baseName)) return tag.baseName
    if (tag.language === 'sr' && tag.script === 'Latn') return 'sh'
    if (tag.language === 'pt') return tag.region === 'PT' ? 'pt-PT' : 'pt-BR'
    if (tag.language === 'en' && codes.has('en-' + tag.region))
      return 'en-' + tag.region
    if (codes.has(tag.language)) return tag.language
  } catch {
    // Some desktops report a POSIX locale such as C.
  }
  return 'en-US'
}

class SpellChecker {
  constructor(session, platform, locale, changed) {
    this.session = session
    this.system = platform === 'darwin' ? null : systemLanguage(locale)
    this.changed = changed
    this.downloads = new Map()
    this.revision = 0
    if (!this.system) return
    for (const [event, state] of [
      ['begin', 'downloading'],
      ['success', null],
      ['failure', 'failed'],
    ]) {
      session.on('spellcheck-dictionary-download-' + event, (_event, code) => {
        if (!this.active?.includes(code)) return
        if (state) this.downloads.set(code, state)
        else this.downloads.delete(code)
        this.publish()
      })
    }
  }

  describe({ spellCheck, spellLanguages }) {
    if (!spellCheck) return 'Off'
    if (!this.system) return 'On (macOS languages)'
    const custom = spellLanguages.length
    const selected = dictionaries.filter(({ code }) =>
      custom ? spellLanguages.includes(code) : code === this.system,
    )
    const label = custom
      ? selected.map((item) => item.name).join(', ')
      : 'System language'
    const size = selected.reduce((bytes, item) => bytes + item.bytes, 0)
    return (
      (selected.length > 3 ? selected.length + ' languages' : label) +
      ' (up to ' +
      Math.ceil(size / 1000).toLocaleString() +
      ' KB may download)'
    )
  }

  configure({ spellCheck, spellLanguages }) {
    const active =
      !this.system || !spellCheck
        ? []
        : spellLanguages.length
          ? spellLanguages
          : [this.system]
    if (
      this.enabled === spellCheck &&
      isDeepStrictEqual(this.languages, spellLanguages)
    )
      return
    const previous = this.active
    this.enabled = spellCheck
    this.languages = spellLanguages
    this.active = active
    if (!this.system) {
      this.session.setSpellCheckerEnabled(spellCheck)
    } else if (!isDeepStrictEqual(previous, active)) {
      this.downloads.clear()
      // Disabling alone still downloads missing dictionaries on Linux. Electron
      // turns checking off for an empty list and on for a non-empty one.
      this.session.setSpellCheckerLanguages(active)
    }
    this.publish()
  }

  retry() {
    const remaining = this.active.filter(
      (code) => this.downloads.get(code) !== 'failed',
    )
    if (remaining.length === this.active.length) return
    // Chromium retries only when a dictionary is added to the active list.
    this.session.setSpellCheckerLanguages(remaining)
    this.downloads.clear()
    this.session.setSpellCheckerLanguages(this.active)
    this.publish()
  }

  publish() {
    this.revision++
    this.changed(this.view())
  }

  view() {
    return {
      revision: this.revision,
      system: this.system,
      spellCheck: this.enabled,
      spellLanguages: this.languages,
      downloads: Object.fromEntries(this.downloads),
    }
  }
}
module.exports = { dictionaries, validLanguages, systemLanguage, SpellChecker }
