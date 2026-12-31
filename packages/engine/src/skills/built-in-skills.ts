import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { textField } from '../app/frontmatter';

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
The prompt. {{arguments}} becomes what the user types after the name.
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
  {
    name: 'change-settings',
    description:
      'Reads and changes the settings of Usagii, the app this chat runs in: theme, fonts, language, notifications, agents, subagents, their instructions and models, permissions, skills, browser and computer use. Use when the user asks how Usagii is set up or wants something in the app to look or work differently.',
    instructions: `# Change Usagii's settings

Needs the \`read\` and \`change\` tools of \`usagii-settings\`. A read-only chat has no \`change\`; without either tool, tell the user where in Settings to look.

1. Call \`read\` without arguments to see the areas, then with the \`area\` you need. For one agent or subagent, add its id as \`item\`. The answer has the values now and what each field accepts.
2. If the wish can mean several settings, ask which one. Don't pick a permission for the user.
3. Call \`change\` once with everything that belongs together in one area. The user sees all values before and after on a card in the chat and allows or rejects it, so don't ask in text first.
4. If it was rejected, stop and ask what they want instead. Don't send it again.

Where things are:
- How one agent works or talks: area \`agents\`, that agent's \`instructions\`. Send the whole new text, with the old lines the user keeps.
- What a subagent does: area \`subagents\`. New one: \`action: "add"\`, an id as \`item\`, and at least \`name\` and \`role\` in \`set\`.
- Something for this project only: area \`project\`, or \`project: true\` for the fields \`read\` lists as such.
- Rules for a project that every agent and tool should follow: its \`AGENTS.md\`, a normal file.
- A new skill or command: use the skill \`make-a-skill\`.

Ask only for what the user wanted, and never for more access so that your own task gets easier.

Not possible from here: API keys, sign-ins, passwords, adding MCP servers or plugins, keyboard shortcuts and providers. Name the Settings page and let the user do it.`,
  },
  {
    name: 'uraura-automations',
    description:
      'Sets up work Usagii starts by itself: on a schedule, after a Git, chat or app event, or as a hook around prompts and tools. Use when the user wants something to happen every day, automatically, whenever X, or to change or stop such a rule.',
    instructions: `# Automations

Needs \`automations_propose\`. Without it, this chat was started by an automation or is a subagent: tell the user what you would suggest instead. Never use cron, Task Scheduler or a sleeping script in its place.

1. For a change, get the id from \`automations_list\`.
2. If the time, the project or what should happen is unclear, ask. Don't guess.
3. Call \`automations_propose\` with \`operation\`, a short \`reason\` for the user and the \`rule\`. An error says what to fix.
4. The user sees a card and approves, edits or dismisses it. Say in one sentence what you proposed and when it runs next. Don't ask in text first, don't claim it is active, and don't propose it again after a dismissal.

\`update\` takes \`automationId\` and only the fields that change. \`toggle\` switches the rule on or off. \`delete\` removes it.

## Rule

\`\`\`json
{
  "name": "Morning review",
  "trigger": { "kind": "schedule", "schedule": { "type": "daily", "time": "09:00", "weekdaysOnly": true } },
  "action": { "type": "prompt", "prompt": "Review yesterday's commits on {{git.branch}}." }
}
\`\`\`

Left out, a rule is on, has no conditions, works as described under Target and skips a run while the last one still works. \`concurrencyPolicy\`: \`skip\`, \`queue_one\` or \`cancel_previous\`.

## Triggers

- \`schedule\`: \`{type: "once", at: "2026-03-01T09:00"}\`, \`{type: "interval", every: 30, unit: "minutes" | "hours"}\` (at least 5 minutes), \`daily\`, \`{type: "weekly", daysOfWeek: [1, 5], time}\` (0 is Sunday), \`{type: "monthly", daysOfMonth: [1, 15], lastDayOfMonth: true, time}\`, \`{type: "cron", expression}\` with 5 fields. For the end of every month use \`daysOfMonth: []\` with \`lastDayOfMonth: true\`, not day 31. Optional next to \`schedule\`: \`timezone\` (default: this computer's) and \`missedRunPolicy\`: \`skip\` or \`run_once\`.
- \`event\`: \`app.startup\`, \`app.updated\`, \`git.push\`, \`git.pull\`, \`git.merge\`, \`git.fetch\`, \`git.commit\`, \`git.branch_switch\`, \`session.created\`, \`session.completed\`, \`session.failed\`, \`subagent.spawned\`, \`subagent.completed\`.
- \`hook\`: \`hook.before_prompt\`, \`hook.before_tool\`, \`hook.after_tool\`, \`hook.after_tool_failure\`, \`hook.turn_stop\`, \`hook.pre_compact\`. \`toolMatcher\` limits it to tools, such as \`fs_write|apply_patch|terminal_exec\`.

\`\`\`json
{
  "name": "Lint after edits",
  "trigger": { "kind": "hook", "hook": "hook.after_tool", "toolMatcher": "fs_write|apply_patch" },
  "conditions": { "matchMode": "all", "predicates": [{ "type": "modified_files_glob", "value": "src/**/*.ts" }] },
  "action": { "type": "shell", "command": "bun run lint" }
}
\`\`\`

## Target

\`target\` says where a rule works and who does it. Send only the parts that differ from the defaults. Projects, sessions and agents can be given by their exact name or id.

\`\`\`json
{
  "name": "Weekly wrap-up",
  "trigger": { "kind": "schedule", "schedule": { "type": "weekly", "daysOfWeek": [5], "time": "17:00" } },
  "action": { "type": "prompt", "prompt": "Sum up what changed this week and what is still open." },
  "target": {
    "sessionTarget": { "type": "existing_session", "threadId": "this_session" },
    "agentAssignment": { "type": "settings_agent", "agentId": "Ask" }
  }
}
\`\`\`

- \`projectScope\`: \`{type: "pinned", projectId}\` (default for schedules and \`app.*\`: this chat's project; other events then only count there), \`{type: "trigger_project"}\` (default for the rest: any project, the one it happens in) or \`{type: "global"}\` (no project; not for \`shell\`).
- \`sessionTarget\`, for prompts: \`{type: "ephemeral"}\` (default: a hidden session, removed after 7 days unless the user keeps it), \`{type: "new_session"}\` or \`{type: "existing_session", threadId, onMissingSession}\`. \`threadId\` can be \`"this_session"\`, or \`"trigger_session"\` with session, subagent and hook triggers. A busy session gets the prompt after its turn. \`onMissingSession\`: \`skip\` (default), \`create_new\` or \`ephemeral\`.
- \`agentAssignment\`, for prompts: \`{type: "default"}\` or \`{type: "settings_agent", agentId}\`, one of the user's agents in Settings. It brings its own model, tool rules and instructions.
- \`model\`, only when the user asks for one: \`{harnessId, modelId, effort}\`. It is used in place of the agent's.
- \`workspaceMode\`, for prompts: \`read-only\` (default), \`worktree\` (its own copy of the project, for changes nobody watches; not in an existing session), \`workspace\` (default in an existing session: asks before risky steps, so it waits for the user) or \`full-access\` (only when the user asked for exactly that).

## Conditions

\`matchMode\` is \`all\` or \`any\`. Each predicate is \`{type, value}\`: \`project_name\`, \`project_id\`, \`git_branch\` (name or glob), \`git_dirty\` (true or false), \`harness_id\`, \`tool_name\`, \`modified_files_glob\`, \`min_quota_remaining_pct\` (0 to 100). \`only_when_idle\` has no value. \`time_window\` has \`startHHmm\` and \`endHHmm\`.

## Actions

- \`prompt\`: gives an agent the text in \`prompt\`. \`target\` says which one and where.
- \`shell\`: \`command\`, optional \`cwd\` below the project. Prefer \`prompt\` unless a fixed command does the job.
- \`script\`: \`code\`, JavaScript without files or network.
- \`blocking: true\` on \`shell\` or \`script\` works only with \`hook.before_prompt\`, \`hook.before_tool\` and \`hook.turn_stop\`: the step waits up to 10 seconds, and a failure refuses it (the end of a turn is only delayed). Tools a harness runs without asking can't be stopped.

Prompts and commands can use \`{{project.name}}\`, \`{{project.path}}\`, \`{{git.branch}}\`, \`{{git.headSha}}\`, \`{{session.id}}\`, \`{{session.title}}\`, \`{{trigger.type}}\` and \`{{timestamp}}\`.

Unless it works in this session, the agent of an automation starts without this conversation, so its prompt has to say everything it needs. What an automation does never sets off another one. For \`shell\`, \`script\` and \`full-access\` the card shows a warning, so say why it is needed.`,
  },
];

/** The skill as a `SKILL.md` file. */
export function builtInSkillFile(skill: BuiltInSkill): string {
  const front = [...textField('name', skill.name), ...textField('description', skill.description)];
  return `---\n${front.join('\n')}\n---\n${skill.instructions}\n`;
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
