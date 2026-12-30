import type { AgentTool } from '../src/agentTools.ts'
import { Briefing, chatInstructions, type KnownNotes, type ProjectNotes } from '../src/briefing.ts'

/**
 * 没有共享的项目发给 agent 的全部文字，写成一份，和 unsharedTexts.txt 比。
 * 那个文件是加共享功能之前的代码写出来的：这些措辞都用真实的 agent 试过，加了共享以后一个字都不能变。
 * 文件名不带 .test，所以不会被当成测试运行。
 */
const FOLDER = '/data/docs'
const EMPTY: ProjectNotes = { memory: '', docs: '', skills: '' }
const FULL: ProjectNotes = {
    memory: '- 2026-12-24 15:30 Amounts are stored in cents.\n- 2026-12-24 15:30 [bot: Reviewer] Use pnpm.',
    docs: '- 2026-12-24 15:30:07.042 Coupon rules.md',
    skills: '- polish: Clean up a page. (file: /home/.agents/skills/polish/SKILL.md)',
}
const ROLE = 'The user set you up as a bot named "Frontend" with this role:\n\nReview code.'

/** 告诉 agent 从 known 变成了 latest */
const update = (known: KnownNotes, latest: ProjectNotes, canSave: boolean): string => new Briefing(FOLDER, latest, canSave, { ...known, docsFolder: FOLDER }).update(latest)?.note ?? '(nothing)'

export function unsharedTexts(tools: AgentTool[]): string {
    const texts: Record<string, string | undefined> = {
        'start, with everything': chatInstructions(ROLE, FULL, FOLDER, true),
        'start, without the tools': chatInstructions(ROLE, FULL, FOLDER, false),
        'start, with memory only': chatInstructions(undefined, { ...EMPTY, memory: FULL.memory }, FOLDER, true),
        'start, with nothing': chatInstructions(undefined, EMPTY, FOLDER, true),
        'update, everything is new': update({ ...EMPTY, saving: '' }, FULL, true),
        'update, the memory changed': update({ ...FULL, memory: '- Old.', saving: '1' }, FULL, true),
        'update, everything is gone': update({ ...FULL, saving: '1' }, EMPTY, false),
        'update, not sure what it knows': update({ memory: null, docs: null, skills: null, saving: null }, FULL, true),
        'update, nothing changed': update({ ...FULL, saving: '1' }, FULL, true),
        tools: JSON.stringify(tools.map(({ name, description, parameters }) => ({ name, description, parameters })), null, 2),
    }
    return Object.entries(texts)
        .map(([name, text]) => `=== ${name} ===\n${text}\n`)
        .join('\n')
}
