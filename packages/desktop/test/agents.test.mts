import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AGENT_IDS } from '../../core/src/agent.ts'
import { AGENTS } from '../../core/src/agents.ts'
import { AGENTS as LOOKS, AGENT_IDS as SHOWN } from '../../ui/src/agents.ts'

/** ui 不能引入 core 的运行时代码，名字和顺序各写了一份，这里核对两边是不是一样 */
test('the agents have the same names and order in core and in the interface', () => {
    assert.deepEqual(SHOWN, [...AGENT_IDS])
    for (const id of AGENT_IDS) {
        assert.equal(AGENTS[id].id, id)
        assert.equal(LOOKS[id].name, AGENTS[id].name)
    }
})
