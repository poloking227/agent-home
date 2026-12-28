import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { SessionConfigOption, SessionUpdate } from '@agentclientprotocol/sdk'
import { toAgentEvent, toModelSettings, toPermissionTitle } from '../src/translate.ts'

const APP = path.resolve('/work/app')
const API = path.resolve('/work/api')
const FOLDERS = [APP, API]

test('text becomes deltas, everything the page cannot show is dropped', () => {
    assert.deepEqual(toAgentEvent({ sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text: 'Hi' } }, FOLDERS), {
        type: 'message_delta',
        messageId: 'm',
        text: 'Hi',
    })
    assert.deepEqual(toAgentEvent({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Hm' } }, FOLDERS), {
        type: 'thought_delta',
        messageId: undefined,
        text: 'Hm',
    })
    assert.equal(toAgentEvent({ sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: '', mimeType: 'image/png' } }, FOLDERS), null)
    assert.equal(toAgentEvent({ sessionUpdate: 'plan', entries: [] }, FOLDERS), null)
})

test('compacting the chat is shown as a step', () => {
    const compact = (status: string) => toAgentEvent({ sessionUpdate: 'compaction_update', compactionId: 'c', status }, FOLDERS)
    assert.deepEqual(compact('in_progress'), { type: 'tool_call', toolCallId: 'c', title: 'Compact conversation', status: 'in_progress' })
    assert.deepEqual(compact('completed'), { type: 'tool_call_update', toolCallId: 'c', status: 'completed' })
    assert.deepEqual(compact('cancelled'), { type: 'tool_call_update', toolCallId: 'c', status: 'failed' })
})

test('paths are shortened, but stay full outside the project', () => {
    const outside = path.resolve('/work/app-old/a.ts')
    const locations = [path.join(APP, 'src', 'a.ts'), path.join(API, 'b.ts'), outside].map((file) => ({ path: file }))
    assert.deepEqual(toAgentEvent({ sessionUpdate: 'tool_call', toolCallId: 't', title: 'Read files', kind: 'read', locations }, FOLDERS), {
        type: 'tool_call',
        toolCallId: 't',
        kind: 'read',
        title: [path.join('src', 'a.ts'), path.join('api', 'b.ts'), outside].join(', '),
        status: 'pending',
    })
})

test('a doc of the project is named without the long path to it', () => {
    const docsFolder = path.resolve('/data/projects/1/docs')
    const named = [{ folder: docsFolder, name: 'Project docs' }]
    const doc = path.join(docsFolder, 'Coupon rules.md')
    const memory = path.resolve('/data/projects/1/memory.md')
    const shown = path.join('Project docs', 'Coupon rules.md')
    // 用户代码里也可能有 docs 文件夹，要分得清。旁边别的文件不算文档
    const locations = [doc, path.join(APP, 'docs', 'Coupon rules.md'), memory].map((file) => ({ path: file }))
    for (const kind of ['read', 'edit'] as const) {
        assert.deepEqual(toAgentEvent({ sessionUpdate: 'tool_call', toolCallId: 't', title: 'Files', kind, locations }, FOLDERS, named), {
            type: 'tool_call',
            toolCallId: 't',
            kind,
            title: [shown, path.join('docs', 'Coupon rules.md'), memory].join(', '),
            status: 'pending',
        })
    }
    const update: SessionUpdate = { sessionUpdate: 'tool_call_update', toolCallId: 't', title: 'Files', kind: 'read', locations: [{ path: doc }] }
    assert.deepEqual(toAgentEvent(update, FOLDERS, named), { type: 'tool_call_update', toolCallId: 't', kind: 'read', title: shown, status: undefined })
    assert.deepEqual(toAgentEvent(update, FOLDERS), { type: 'tool_call_update', toolCallId: 't', kind: 'read', title: doc, status: undefined })
    // 批准之前必须看清楚是哪个文件，所以权限请求里仍然是完整路径
    assert.equal(toPermissionTitle({ toolCallId: 't', title: 'Editing files', kind: 'edit', locations: [{ path: doc }] }), `Edit ${doc}`)
})

test('a doc is named in a command, too, but the command to approve stays as it is', () => {
    const docsFolder = path.resolve('/data/projects/1/docs')
    const named = [{ folder: docsFolder, name: 'Project docs' }]
    const doc = path.join(docsFolder, 'Coupon rules.md')
    const shown = path.join('Project docs', 'Coupon rules.md')
    const title = (text: string, more: object = {}): unknown => {
        const event = toAgentEvent({ sessionUpdate: 'tool_call', toolCallId: 't', title: text, ...more }, FOLDERS, named)
        return event && 'title' in event ? event.title : undefined
    }
    // Codex 常把读文档和别的命令拼成一条
    const run = { kind: 'execute', content: [{ type: 'terminal', terminalId: 'x' }] }
    assert.equal(title(`sed -n '1,240p' '${doc}' && rg coupon src && cat '${doc}'`, run), `sed -n '1,240p' '${shown}' && rg coupon src && cat '${shown}'`)
    // 没有对应动作的步骤是 agent 的原话，文件夹本身也换
    assert.equal(title(`Search for 'coupon' in ${docsFolder}`), "Search for 'coupon' in Project docs")
    assert.equal(title(`ls ${docsFolder}; ls ${docsFolder}-old ${docsFolder}2`), `ls Project docs; ls ${docsFolder}-old ${docsFolder}2`)
    // 不知道文档在哪时原样显示
    assert.deepEqual(toAgentEvent({ sessionUpdate: 'tool_call', toolCallId: 't', title: `cat ${doc}` }, FOLDERS), { type: 'tool_call', toolCallId: 't', title: `cat ${doc}`, status: 'pending' })
    assert.equal(toPermissionTitle({ toolCallId: 't', title: `cat ${doc}`, kind: 'execute' }), `cat ${doc}`)
})

test('a skill is named without the long path to it, next to the docs', () => {
    const skill = path.resolve('/home/me/.agents/skills/notes')
    const docsFolder = path.resolve('/data/projects/1/docs')
    const named = [
        { folder: docsFolder, name: 'Project docs' },
        { folder: skill, name: 'Skills/release-notes' },
    ]
    const step = (more: object): unknown => {
        const event = toAgentEvent({ sessionUpdate: 'tool_call', toolCallId: 't', title: 'Read', ...more }, FOLDERS, named)
        return event && 'title' in event ? event.title : undefined
    }
    assert.equal(step({ kind: 'read', locations: [{ path: path.join(skill, 'SKILL.md') }] }), path.join('Skills/release-notes', 'SKILL.md'))
    const run = { kind: 'execute', content: [{ type: 'terminal', terminalId: 'x' }] }
    assert.equal(step({ ...run, title: `sh ${path.join(skill, 'run.sh')} && ls ${skill}-old ${docsFolder}` }), `sh ${path.join(skill, 'run.sh').replace(skill, 'Skills/release-notes')} && ls ${skill}-old Project docs`)
})

test('an edit names each file once, whether it comes from locations or the diff', () => {
    const file = path.join(APP, 'a.ts')
    const event = toAgentEvent(
        {
            sessionUpdate: 'tool_call',
            toolCallId: 't',
            title: 'Editing files',
            kind: 'edit',
            status: 'in_progress',
            locations: [{ path: file }],
            content: [
                { type: 'diff', path: file, newText: '' },
                { type: 'diff', path: path.join(APP, 'b.ts'), newText: '' },
            ],
        },
        FOLDERS,
    )
    assert.deepEqual(event, { type: 'tool_call', toolCallId: 't', kind: 'edit', title: 'a.ts, b.ts', status: 'in_progress' })
})

test('only a step with a terminal is shown as a command', () => {
    const step = { sessionUpdate: 'tool_call', toolCallId: 't', title: 'pnpm test', kind: 'execute' } as const
    assert.deepEqual(toAgentEvent({ ...step, content: [{ type: 'terminal', terminalId: '1' }] }, FOLDERS), {
        type: 'tool_call',
        toolCallId: 't',
        kind: 'run',
        title: 'pnpm test',
        status: 'pending',
    })
    // 调用插件工具也是 execute，但不是命令
    assert.deepEqual(toAgentEvent(step, FOLDERS), { type: 'tool_call', toolCallId: 't', title: 'pnpm test', status: 'pending' })
})

test('a command written in the input is shown in full, whatever the title says', () => {
    const command = { toolCallId: 't', title: 'Run a script', kind: 'execute', rawInput: { CommandLine: 'pnpm test && rm -rf dist' } } as const
    assert.deepEqual(toAgentEvent({ sessionUpdate: 'tool_call', ...command }, FOLDERS), { type: 'tool_call', toolCallId: 't', kind: 'run', title: 'pnpm test && rm -rf dist', status: 'pending' })
    // 批准之前必须看得到全部
    assert.equal(toPermissionTitle(command), 'pnpm test && rm -rf dist')
})

test('deleting a file is not shown as an edit', () => {
    const event = toAgentEvent({ sessionUpdate: 'tool_call', toolCallId: 't', title: 'Delete a.ts', kind: 'delete', locations: [{ path: path.join(APP, 'a.ts') }] }, FOLDERS)
    assert.deepEqual(event, { type: 'tool_call', toolCallId: 't', title: 'Delete a.ts', status: 'pending' })
})

test('null in an update means unchanged', () => {
    const event = toAgentEvent({ sessionUpdate: 'tool_call_update', toolCallId: 't', title: null, status: null }, FOLDERS)
    assert.deepEqual(event, { type: 'tool_call_update', toolCallId: 't', status: undefined })
})

test('a permission request names the files in full', () => {
    const outside = path.resolve('/work/app/a.ts')
    const step = { toolCallId: 't', title: 'Editing files', kind: 'edit' } as const
    assert.equal(toPermissionTitle({ ...step, locations: [{ path: path.join(homedir(), 'app', 'a.ts') }, { path: outside }] }), `Edit ${path.join('~', 'app', 'a.ts')}, ${outside}`)
    assert.equal(toPermissionTitle(step), 'Editing files')
    assert.equal(toPermissionTitle({ toolCallId: 't', kind: 'execute', title: 'rm -rf dist' }), 'rm -rf dist')
    assert.equal(toPermissionTitle({ toolCallId: 't' }), 'The agent wants to perform an action')
})

test('model settings are read from the config options of the agent', () => {
    const effort: SessionConfigOption = { id: 'e', name: 'Effort', category: 'thought_level', type: 'select', currentValue: 'low', options: [{ value: 'low', name: 'Low' }] }
    const model: SessionConfigOption = {
        id: 'm',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: 'm1',
        // 分了组的选项要摊平
        options: [
            { group: 'new', name: 'New', options: [{ value: 'm1', name: 'M1', description: 'Fast' }] },
            { group: 'old', name: 'Old', options: [{ value: 'm2', name: 'M2' }] },
        ],
    }
    const high = [{ id: 'high', label: 'High', description: undefined }]
    const low = [{ id: 'low', label: 'Low', description: undefined }]
    // 当前模型 m1 的强度以 agent 刚给的为准，不用查到的 high
    assert.deepEqual(
        toModelSettings(
            [effort, model],
            new Map([
                ['m1', high],
                ['m2', high],
            ]),
        ),
        {
            models: [
                { id: 'm1', label: 'M1', description: 'Fast', efforts: low },
                { id: 'm2', label: 'M2', description: undefined, efforts: high },
            ],
            modelId: 'm1',
            efforts: low,
            effortId: 'low',
        },
    )
    assert.equal(toModelSettings([effort], new Map()), undefined)
})
