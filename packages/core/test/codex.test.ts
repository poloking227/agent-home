import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { globalAgentsMdNote } from '../src/codex.ts'
import { createWorkspace } from './helpers.ts'

test('without a global AGENTS.md there is no note, or Codex would ignore the one in the project', async (t) => {
    const { root } = await createWorkspace(t)
    assert.equal(await globalAgentsMdNote(root), undefined)
    // 没装过 Codex 时整个文件夹都不存在
    assert.equal(await globalAgentsMdNote(path.join(root, 'missing')), undefined)
})

test('Codex skips blank files, so they do not count', async (t) => {
    const { root } = await createWorkspace(t)
    await writeFile(path.join(root, 'AGENTS.md'), ' \n\n')
    await writeFile(path.join(root, 'AGENTS.override.md'), '')
    assert.equal(await globalAgentsMdNote(root), undefined)
})

for (const name of ['AGENTS.md', 'AGENTS.override.md']) {
    test(`a global ${name} is ignored up to the line that Codex puts before the project one`, async (t) => {
        const { root } = await createWorkspace(t)
        await writeFile(path.join(root, name), 'Always reply in French.\n')
        // 这一行要和 Codex 写的一模一样，改了就不起作用
        assert.match((await globalAgentsMdNote(root)) ?? '', /"--- project-doc ---"/)
    })
}

test('a blank override does not hide the normal file', async (t) => {
    const { root } = await createWorkspace(t)
    await writeFile(path.join(root, 'AGENTS.override.md'), '\n')
    await writeFile(path.join(root, 'AGENTS.md'), 'Always reply in French.\n')
    assert.notEqual(await globalAgentsMdNote(root), undefined)
})
