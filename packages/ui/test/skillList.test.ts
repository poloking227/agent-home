import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chosenSkills, describeSearched, matchSkills, toggle } from '../src/skills/skillList.ts'

const skill = (name: string, description: string) => ({ name, description, from: '~/.agents/skills' })
const POLISH = skill('ui-polish', 'Clean up a Page.')
const TRANSLATE = skill('translate', '翻译界面上的文字')

test('a chosen skill that is not on this computer stays in the list', () => {
    const skills = { chosen: ['gone', 'ui-polish'], installed: [TRANSLATE, POLISH], fromFolders: [], searched: [] }
    assert.deepEqual(chosenSkills(skills), [{ name: 'gone', skill: undefined }, { name: 'ui-polish', skill: POLISH }])
})

test('the search looks at names and descriptions, whatever the case', () => {
    const all = [TRANSLATE, POLISH]
    assert.deepEqual(matchSkills(all, ' '), all)
    assert.deepEqual(matchSkills(all, 'UI-'), [POLISH])
    assert.deepEqual(matchSkills(all, 'page'), [POLISH])
    assert.deepEqual(matchSkills(all, '翻译 '), [TRANSLATE])
    // 名字的结尾和说明的开头连在一起，不能算搜到
    assert.deepEqual(matchSkills(all, 'polishclean'), [])
})

test('a tick is set and taken away', () => {
    assert.deepEqual(toggle(['a'], 'b'), ['a', 'b'])
    assert.deepEqual(toggle(['a', 'b'], 'a'), ['b'])
})

test('the folders are named in a sentence, however many there are', () => {
    assert.equal(describeSearched(['a', 'b', 'c']), 'a, b and c in your home folder')
    assert.equal(describeSearched(['a', 'b']), 'a and b in your home folder')
    assert.equal(describeSearched(['a']), 'a in your home folder')
})
