import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface BuiltInSkill {
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
}

/**
 * @primitive BUILT_IN_SKILLS
 * @invariants The skills that come with Usagii. Users switch them on or off but can't edit them; a skill of the
 * user's own with the same name takes their place. Texts are for agents, so they stay in English; Settings shows
 * `skills.builtIn.<name>` from the catalog instead.
 * @consumers `packages/engine/src/app/skills.ts`
 */
export const BUILT_IN_SKILLS: readonly BuiltInSkill[] = [
  {
    name: 'review-changes',
    description:
      'Reviews the uncommitted changes in this repo for bugs. Use when the user asks to review, check or look over their changes or diff before a commit.',
    instructions: `# Review changes

1. Run \`git status --short\` and \`git diff HEAD\`. Read new untracked files too; they are not in the diff.
2. For each change, read enough of the surrounding code and its callers to know what it affects.
3. Look for, in this order: wrong results, crashes and unhandled errors, lost data, security holes, behavior that changed without being asked for, missing tests for new behavior.
4. Check a suspicion before you report it: follow the values through the code or run the relevant test. Drop it if it does not hold.

Report only problems that matter, worst first. For each: the file and line, what goes wrong and when, and the smallest fix. Leave out style remarks a formatter would handle. If you found nothing, say so and name what you did not check.

Do not change any files unless the user asks for the fixes.`,
  },
  {
    name: 'find-the-cause',
    description:
      'Finds out why something fails before changing code. Use for bugs, errors, failing tests, crashes and things that got slow, above all when an earlier fix did not work.',
    instructions: `# Find the cause

1. Reproduce it. Get one command or a short list of steps that fails every time, and note the exact error. If you can't reproduce it, say so and ask for what is missing.
2. Read the whole error and the code it points to. Check what changed recently: \`git log --oneline -15\` and \`git diff\`.
3. Write down one possible cause that explains everything you saw, and what you would see if it were wrong.
4. Test exactly that, with a log line, a debugger or a smaller case. Change one thing at a time. If it was wrong, undo the change and go back to step 3.
5. When you know the cause, write a test that fails because of it, fix the cause and not the symptom, and run the test and the steps from step 1 again.

Remove logging you added. Tell the user what the cause was, what you changed, and how you know it works. Never call a guess the cause.`,
  },
  {
    name: 'use-subagents',
    description:
      'How to hand parts of a task to Usagii subagents with the spawn_subagent tool. Use when a task has independent parts, needs a wide search, or the user asks for subagents or parallel work.',
    instructions: `# Use subagents

Needs the \`spawn_subagent\` tool. If you don't have it, subagents are switched off: tell the user they can turn them on in Settings, Subagents, and do the work yourself.

Do small tasks yourself. A subagent starts without this conversation and answers with a short summary, so it pays off for wide searches, a second opinion, and parts that don't depend on each other.

- \`profileId\`: \`explore\` searches and reads, \`review\` looks for problems, \`verify\` runs checks, \`implement\` edits files. The user may have renamed, removed or added roles.
- \`task\`: say everything it needs: the goal, the files or places to look, what is already known, what it must not touch, and what to answer with.
- \`claimFilePaths\`: required when it edits files. List every file, relative to the project folder. Two subagents running at once must never share a file.

Start several at once only when none of them needs another's result. The tool's description says how many may run at once; calls above that are refused, so wait for one to finish.

Check what comes back before you rely on it: open the lines it names, run the test it says passes. Then answer the user yourself, in one piece.`,
  },
  {
    name: 'make-a-skill',
    description:
      'Writes a new Usagii skill or slash command. Use when the user wants to save instructions, a workflow or a prompt for later, or asks for a new skill or command.',
    instructions: `# Make a skill or command

Pick one:
- **Command**: a prompt the user sends by typing \`/name\`. For something they start themselves.
- **Skill**: know-how for one kind of task. Agents can pick it by themselves, and the user can type \`$name\`.

If it is not clear what it should do or when, ask first. Check that the name is free.

## Command

File: \`~/.usagii/commands/<name>.md\`. The name uses small letters, numbers and dashes.

\`\`\`
---
description: Shown in the menu
group: "Git"
---
The prompt. $ARGUMENTS becomes what the user types after the name.
\`\`\`

\`group\` is optional and is the heading it stands under.

## Skill

File: \`~/.usagii/skills/<name>/SKILL.md\`. Longer reference material goes in files next to it that the skill points to.

\`\`\`
---
name: <name>
description: What it does, and when to use it
---
The instructions.
\`\`\`

Agents decide by the description alone, so name the situations and words that should lead to it. Add \`disable-model-invocation: true\` when only the user should start it. Keep the instructions short: steps, facts the agent can't know, and how to tell it worked. Leave out what any agent already does.

To use either in one project only, put it in that project's \`.usagii\` folder instead. Afterwards, tell the user the name and what to type.`,
  },
];

/** The skill as a `SKILL.md` file. */
export function builtInSkillFile(skill: BuiltInSkill): string {
  return `---\nname: ${skill.name}\ndescription: ${skill.description}\n---\n${skill.instructions}\n`;
}

/** Writes the built-in skills below `dir`, where agents read them, and returns each one's file by name. */
export function writeBuiltInSkills(dir: string): ReadonlyMap<string, string> {
  const files = new Map<string, string>();
  for (const skill of BUILT_IN_SKILLS) {
    const folder = join(dir, skill.name);
    const file = join(folder, 'SKILL.md');
    const text = builtInSkillFile(skill);
    let current: string | undefined;
    try {
      current = readFileSync(file, 'utf8');
    } catch {
      // Not written yet.
    }
    if (current !== text) {
      mkdirSync(folder, { recursive: true });
      writeFileSync(file, text, 'utf8');
    }
    files.set(skill.name, file);
  }
  return files;
}
