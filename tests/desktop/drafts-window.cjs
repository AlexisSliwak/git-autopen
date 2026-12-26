const { strict: assert } = require('node:assert')
const fs = require('node:fs/promises')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

async function exercise({
  stage,
  win,
  data,
  js,
  waitFor,
  text,
  fill,
  click,
  button,
  expect,
  screenshot,
  denyDraftSave,
  dialogs,
}) {
  const message = 'Revisit the release notes\n\nKeep these details <local> ✨'
  const name = 'Not yet saved'
  const interrupted = path.join(
    data,
    '.autopen-01234567-89ab-4def-8abc-0123456789ab.tmp',
  )
  const unrelated = path.join(data, '.autopen-my-notes.tmp')
  const width = 'Number(document.querySelector("#paneDivider").ariaValueNow)'
  const draftFile = async () =>
    (await fs.readdir(data)).find((item) =>
      /^draft-[a-f0-9]{64}\.json$/.test(item),
    )
  if (stage === 'draft-relocated') {
    await text('Draft source')
    await click('[data-page=guide]')
    await text('Import draft')
    await click(button('importDraft'))
    await expect('!!document.querySelector("#editForm, main [role=alert]")')
    assert.equal(
      await js('document.querySelector("main [role=alert]")?.innerText'),
      undefined,
    )
    await text('Edit 2 commits')
    assert.equal(
      await js('document.querySelector("#edit-message").value'),
      'WIP: ',
    )
    await waitFor(async () => !!(await draftFile()))
    await fs.writeFile(interrupted, 'partial draft')
    await fs.writeFile(unrelated, 'keep')
    // Simulate a denied unlink on close. The next launch must still offer it.
    return
  }
  if (stage === 'draft-kept') {
    await text('Recover draft')
    const saved = await js('window.autopen.readDraft()')
    assert.equal(saved.history.overrides[1][1].message, 'WIP: ')
    await click(button('viewDraft'))
    await expect('document.querySelector("#draftPreview").open')
    await click('#draftPreview [data-draft-step="-1"]')
    await expect(
      'document.querySelector("#draftPreview").innerText.includes("Override 2 of 2")',
    )
    assert.ok(
      await js(
        'document.querySelector("#draftPreview").innerText.includes("WIP:")',
      ),
    )
    await click('[data-draft-close]')
    await expect('!document.querySelector("#draftPreview").open')
    assert.deepEqual(await js('window.autopen.readDraft()'), saved)
    await click(button('discardRecovery'))
    await waitFor(async () => !(await draftFile()))
    await assert.rejects(fs.stat(interrupted), { code: 'ENOENT' })
    assert.equal(await fs.readFile(unrelated, 'utf8'), 'keep')
    await click('.graph-footer [data-h=edit]')
    await text('Commit message')
    await fill('#edit-message', 'Previous autosave')
    await waitFor(async () => !!(await draftFile()))
    denyDraftSave()
    await fill('#edit-message', 'Retry this draft')
    win.close()
    await waitFor(() => dialogs.at(-1)?.title === 'Could not keep draft')
    await expect('!document.body.inert')
    assert.equal(
      await js('document.querySelector("#edit-message").value'),
      'Retry this draft',
    )
    // Close immediately, before the normal autosave delay.
    await fill('#edit-message', message)
    return
  }
  if (stage === 'draft-resume') {
    await text('Recover draft')
    await click(button('restoreWork'))
    await text('Commit message')
    assert.equal(
      await js('document.querySelector("#edit-message").value'),
      message,
    )
    await click('[data-page=profile]')
    await text('Save signing profile')
    await fill('#identityName', name)
    await waitFor(async () => {
      const file = await draftFile()
      return (
        file &&
        JSON.parse(await fs.readFile(path.join(data, file))).profile?.name ===
          name
      )
    })
    await click('.repo-switch')
    await click('#repositories ' + button('closeRepository'))
    await expect(
      'document.querySelector("#identityName")?.value === "Not yet saved"',
    )
    const folder = process.env.AUTOPEN_TEST_REPO
    try {
      // Even if Discard is selected, a failed destination must not unload work.
      process.env.AUTOPEN_TEST_REPO = data
      await click('.repo-switch')
      await click('#repositories ' + button('pick'))
      await expect('!!document.querySelector("main [role=alert]")')
      assert.equal(
        await js('document.querySelector("#identityName").value'),
        name,
      )
      assert.equal(
        JSON.parse(await fs.readFile(path.join(data, await draftFile())))
          .history.common.message,
        message,
      )
    } finally {
      process.env.AUTOPEN_TEST_REPO = folder
    }
    await click('.repo-switch')
    await click('#repositories ' + button('closeRepository'))
    await text('Open a Git repository')
    await assert.rejects(js('window.autopen.preview()'))
    await click('.welcome-recent ' + button('recent'))
    await text('Recover draft')
    const saved = await js('window.autopen.readDraft()')
    assert.equal(saved.history.common.message, message)
    assert.equal(saved.profile.name, name)
    await click(button('discardRecovery'))
    await waitFor(async () => !(await draftFile()))
    await click('[data-page=profile]')
    await text('Save signing profile')
    await fill('#identityName', name)
    const config = (...args) =>
      execFileSync('git', ['config', '--local', 'autopen.profile', ...args], {
        cwd: process.env.AUTOPEN_TEST_REPO,
        encoding: 'utf8',
      }).trim()
    const previous = config()
    try {
      config(previous.replace(':author:', ':either:'))
      await click('#profileForm [type=submit]')
      await text('changed outside Git Autopen')
      await text('Keep my edits')
      assert.equal(
        await js('document.querySelector("#identityName").value'),
        name,
      )
      await screenshot('profile-conflict')
      await click(button('keepProfileEdits'))
      await text('Choose a trusted local executable')
      assert.equal(
        await js('document.querySelector("#identityName").value'),
        name,
      )
      config(previous.replace(':author:', ':committer:'))
      await click('#discardProfile')
      await expect(
        'document.querySelector("#matchField").value === "committer"',
      )
    } finally {
      config(previous)
    }
    return
  }
  if (stage === 'draft-crash') {
    await text('Open a Git repository')
    await click('.hero ' + button('pick'))
    await text('Draft source')
    await js(
      'document.querySelector("#paneDivider").dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowLeft",bubbles:true}))',
    )
    const resized = await js(width)
    assert.ok(resized > 290)
    await fs.writeFile(path.join(data, 'width'), String(resized))
    await click('.graph-footer [data-h=edit]')
    await text('Commit message')
    await fill('#edit-message', 'First version')
    await waitFor(async () => !!(await draftFile()))
    await fill('#edit-message', message)
    win.close()
    await waitFor(() => js('window.autopen.state().then(()=>true,()=>false)'))
    assert.ok(await js('document.querySelector("#draftProblem").hidden'))
    const latest = JSON.parse(
      await fs.readFile(path.join(data, await draftFile()), 'utf8'),
    )
    assert.equal(latest.history.common.message, message)
    process.env.GIT_AUTOPEN_GIT = process.env.AUTOPEN_TEST_SLOW_GIT
    await click('#previewEdits')
    const canceled = await js(`new Promise(resolve => {
    const wait = () => {
      const button = document.querySelector('#cancelRead')
      if (button.offsetWidth && !button.disabled) {
        button.click()
        resolve(true)
      } else if (document.querySelector('.busy-line').hidden) resolve(false)
      else requestAnimationFrame(wait)
    }
    wait()
  })`)
    delete process.env.GIT_AUTOPEN_GIT
    assert.ok(canceled)
    await text('Canceled. Git history is unchanged.')
    assert.equal(
      await js('document.querySelector("#edit-message").value'),
      message,
    )
    assert.match(
      await js(
        'window.autopen.applyEdits().then(()=>"unexpected", e=>e.message)',
      ),
      /fresh edit preview/,
    )
    await click('[data-page=profile]')
    await text('Save signing profile')
    await click(button('program'))
    await text('Use chosen executable')
    await fill('#identityName', name)
    await click('[data-page=history]')
    await text('Commit message')
    await click('#previewEdits')
    await text('READ-ONLY PREVIEW')
    await waitFor(async () => {
      const file = await draftFile()
      if (!file) return false
      const body = await fs.readFile(path.join(data, file), 'utf8')
      assert.doesNotMatch(body, /"token"|"proof"|"review"|"picked"|"program"/)
      const copy = JSON.parse(body)
      return (
        copy.profile?.name === name && copy.history?.common.message === message
      )
    })
    const reloaded = new Promise((resolve) =>
      win.webContents.once('did-finish-load', resolve),
    )
    win.webContents.forcefullyCrashRenderer()
    await reloaded
    await text('Recover draft')
    await text('The window stopped unexpectedly.')
    assert.match(
      await js('window.autopen.preview().then(()=>"unexpected", e=>e.message)'),
      /Recover or discard/,
    )
    assert.match(
      await js(
        'window.autopen.applyEdits().then(()=>"unexpected",e=>e.message)',
      ),
      /fresh edit preview/,
    )
    return
  }
  if (stage === 'draft-cleared') {
    await text('Draft source')
    assert.equal(await draftFile(), undefined)
    assert.ok(await js('!document.querySelector(".draft-notice")'))
    // The graph only carries subjects. Switching an individual override
    // to reword after importing must start with the complete commit message.
    const select = async (selector, value) => {
      await fill(selector, value)
      await js(
        `document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new Event('change',{bubbles:true}))`,
      )
    }
    await select('#historyScope', 'all')
    await text('Draft source')
    await js(
      "document.querySelectorAll('[data-check]')[0].click();document.querySelectorAll('[data-check]')[1].click()",
    )
    await text('2 selected')
    await click('.graph-footer [data-h=edit]')
    await text('Edit 2 commits')
    await select('#edit-mode', 'prefix')
    const latest = await js(
      'document.querySelector("#edit-scope").options[1].value',
    )
    const earlier = await js(
      'document.querySelector("#edit-scope").options[2].value',
    )
    await select('#edit-scope', latest)
    await text('Changing a field here creates an individual override.')
    await fill('#edit-message', 'New: ')
    await select('#edit-scope', earlier)
    await text('Changing a field here creates an individual override.')
    await fill('#edit-message', 'WIP: ')
    await click('[data-page=guide]')
    await text('Export draft')
    await click(button('exportDraft'))
    await expect(
      'document.querySelector("#toast").innerText.includes("Draft exported")',
    )
    await click('[data-page=history]')
    await text('Edit 2 commits')
    await click('[data-h=discardEdit]')
    await text('2 selected')
    await click('[data-page=guide]')
    await text('Import draft')
    await click(button('importDraft'))
    await text('Edit 2 commits')
    assert.equal(
      await js('document.querySelector("#edit-message").value'),
      'WIP: ',
    )
    await select('#edit-mode', 'reword')
    assert.equal(
      await js('document.querySelector("#edit-message").value'),
      'Earlier subject\n\nKeep the whole body.',
    )
    await select('#edit-scope', latest)
    await expect('document.querySelector("#edit-message").value==="New: "')
    await select('#edit-mode', 'reword')
    assert.equal(
      await js('document.querySelector("#edit-message").value'),
      'Draft source\n\nKeep this too.',
    )
    await click('[data-h=discardEdit]')
    await waitFor(async () => !(await draftFile()))
    return
  }
  await text('Recover draft')
  await screenshot(stage)
  assert.equal(
    await js(width),
    Number(await fs.readFile(path.join(data, 'width'), 'utf8')),
  )
  const fresh = () =>
    js('window.autopen.applyEdits().then(()=>"unexpected", e=>e.message)')
  assert.match(await fresh(), /fresh edit preview/)
  await click(button('restoreWork'))
  if (stage === 'draft-profile') {
    for (const source of ['recovery', 'import']) {
      if (source === 'import') {
        await click('[data-page=guide]')
        await text('Import draft')
        await click(button('importDraft'))
      }
      await expect(
        '!!document.querySelector("#identityName, main [role=alert]")',
      )
      assert.equal(
        await js('document.querySelector("#identityName")?.value'),
        name,
      )
      assert.equal(
        await js('document.querySelector("#programMode").value'),
        'select',
      )
      const original = JSON.parse(
        await fs.readFile(path.join(data, 'git-autopen-draft.json'), 'utf8'),
      )
      assert.equal(original.history.common.message, message)
      assert.match(await fresh(), /fresh edit preview/)
      await click('#discardProfile')
      await waitFor(async () => !(await draftFile()))
    }
    return
  }
  if (stage === 'draft-stale') {
    await text('This draft belongs to main')
    assert.ok(await draftFile())
    await click(button('viewDraft'))
    await expect('document.querySelector("#draftPreview").open')
    const preview = await js(
      'document.querySelector("#draftPreview").textContent',
    )
    assert.ok(preview.includes(message) && preview.includes(name))
    assert.ok(await js('!document.querySelector("#draftPreview local")'))
    await click('[data-draft-close]')
    await expect('!document.querySelector("#draftPreview").open')
    assert.match(await fresh(), /fresh edit preview/)
    await click('.draft-notice ' + button('exportDraft'))
    await expect(
      'document.querySelector("#toast").innerText.includes("Draft exported")',
    )
    return
  }
  await text('Commit message')
  assert.match(await fresh(), /fresh edit preview/)
  assert.equal(
    await js('document.querySelector("#edit-message").value'),
    message,
  )
  await click('[data-page=profile]')
  await text('Choose a trusted local executable')
  assert.equal(
    await js('document.querySelector("#programMode").value'),
    'select',
  )
  assert.equal(await js('document.querySelector("#identityName").value'), name)
  await click('#discardProfile')
  await expect(
    'document.querySelector("#identityName").value!=="Not yet saved"',
  )
  await click('[data-page=history]')
  await text('Commit message')
  await click('[data-h=discardEdit]')
  await text('Draft source')
  await click('[data-page=guide]')
  await text('Import draft')
  await click(button('importDraft'))
  await text('Commit message')
  assert.equal(
    await js('document.querySelector("#edit-message").value'),
    message,
  )
  await click('#previewEdits')
  await text('READ-ONLY PREVIEW')
  await click('[data-h=backEdit]')
  await click('[data-h=discardEdit]')
  await text('Draft source')
  await click('[data-page=profile]')
  await text('Save signing profile')
  await click('#discardProfile')
  await expect(
    'document.querySelector("#identityName").value!=="Not yet saved"',
  )
  await waitFor(async () => !(await draftFile()))
  await click('[data-page=history]')
  await text('Draft source')
  return
}

module.exports = { exercise }
