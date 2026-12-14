import { expect, test } from 'claude-code/testing'

import { CAUSES } from '../hooks/inchworm'
import { bitePrompt, nextMeal } from '../hooks/janitor'
import { HISTORY_MARK, isInstructionFile, leadOwned, retiredRefs } from '../hooks/rot'
import { KINDS, senseLines } from '../hooks/silk'

// Plan saprel-sight SS6: an instruction line that still sends work to a retired tool is rot; history is not.

const FORGE = { name: 'Skill Forge', match: 'skill ?forge|debug-part\\.js|flag-now\\.js', use: 'hub-tools/sight', since: '2026-12-08' }
const PLANTED = 'Check the part with Skill Forge `debug-part.js --all`.'

test('retired reference: a planted line in each instruction file is found, with its line and the successor', () => {
  const files = {
    'CLAUDE.md': `# x\n${PLANTED}`,
    'LESSONS.md': `- one\n- two\n- run node C:/x/skillforge/scripts/flag-now.js`,
    'docs/superpowers/stage/HANDOFF.md': PLANTED,
    '.claude/skills/lsx-workflow/references/plain-plan.md': `a\r\nb\r\n${PLANTED}`,
  }
  const found = retiredRefs(files, [FORGE])
  expect(found.map(f => f.where)).toEqual([
    'CLAUDE.md:2',
    'LESSONS.md:3',
    'docs/superpowers/stage/HANDOFF.md:1',
    '.claude/skills/lsx-workflow/references/plain-plan.md:3',
  ])
  expect(found.every(f => f.kind === 'retired reference')).toBe(true)
  expect(found[0]!.text).toBe(PLANTED)
  expect(found[0]!.why).toContain('hub-tools/sight')
})

test('retired reference: history files are skipped, and so are repointed and [history] lines', () => {
  const history = {
    'docs/superpowers/stage/HANDOFF-log.md': PLANTED,
    '.claude/skills/lsx-workflow/skill-version.json': PLANTED,
    'hub-tools/stage/plain/old-plan.json': PLANTED,
    '.work/transcripts/a.jsonl': PLANTED,
    'docs/superpowers/specs/2026-12-08-saprel-sight.md': PLANTED,
  }
  expect(retiredRefs(history, [FORGE])).toEqual([])
  expect(isInstructionFile('.claude/skills/lsx-workflow/SKILL.md')).toBe(true)
  expect(isInstructionFile('.claude/skills/lsx-workflow/skill-version.json')).toBe(false)
  const kept = {
    'LESSONS.md': [
      '- Skill Forge counted the window wrong; fixed in hub-tools/sight (SS3).',
      `- Skill Forge's plainRuns read top-level transcripts only ${HISTORY_MARK}`,
      '- no tool named here',
    ].join('\n'),
  }
  expect(retiredRefs(kept, [FORGE])).toEqual([])
  expect(retiredRefs({ 'LESSONS.md': 'SKILLFORGE broke' }, [FORGE]).length).toBe(1) // case-insensitive
})

test('retired reference: the user\'s files are never prey; HANDOFF and LESSONS lines are, with their rule', () => {
  const found = retiredRefs({ 'CLAUDE.md': PLANTED, '.claude/skills/lsx-workflow/SKILL.md': PLANTED, 'LESSONS.md': PLANTED }, [FORGE])
  expect(leadOwned('CLAUDE.md:1')).toBe(true)
  expect(leadOwned('.claude/skills/lsx-workflow/SKILL.md:1')).toBe(true)
  expect(leadOwned('LESSONS.md:1')).toBe(false)
  const meal = nextMeal(found, [])
  expect(meal.map(f => f.where)).toEqual(['LESSONS.md:1'])
  const prompt = bitePrompt('C:/x-caterpillar', meal)
  expect(prompt).toContain(HISTORY_MARK)
  expect(prompt).toContain('Never delete a lesson')
  expect(nextMeal(found.slice(0, 2), [])).toEqual([])
})

test('retired reference: sensed in Silk, and the inchworm names its habit', () => {
  expect(KINDS).toContain('retired reference')
  expect(senseLines({}, { 'retired reference': 4 })).toEqual(['SENSE retired-reference 4'])
  expect(CAUSES['retired-reference']).toBe('OLDPATH')
})
