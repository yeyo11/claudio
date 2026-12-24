/**
 * The copy of the guides, their index and the best-practices page (task `guides`). Each practice
 * names the document it comes from and the guide that shows it; the advice is the repository's own,
 * read from those documents, not written for the site.
 */
export const guides = {
  index: {
    groups: {
      start: { title: 'Start', lead: 'From the installed app to your first chat.' },
      work: { title: 'Work', lead: 'Chats, graphs of agents, review, accounts, projects and the tools around them.' },
      withOthers: { title: 'Work with others', lead: 'Your devices as one, shared projects, and agents of different people that coordinate.' },
      safe: { title: 'Keep it safe', lead: 'What it costs, what the machine can take, and what stops a mistake.' },
    },
  },
  guide: {
    pager: 'More guides',
    previous: 'Previous',
    next: 'Next',
    edit: 'Edit this page on GitHub',
  },
  bestPractices: {
    toc: 'Practices',
    why: 'Why.',
    guide: 'The guide:',
    source: 'Where it comes from:',
    practices: [
      {
        id: 'disjoint-ownership',
        title: 'Split a task into a graph where each task owns its own files',
        body: 'Give every task of an orchestration the files, modules and routes it touches, named in its prompt, and keep two parallel tasks off the same file. Keep the chain of tasks that run one after another to four stages or fewer: write a shared contract into the prompts instead of a task that only writes types, and let documentation run beside the review rather than after it.',
        why: 'A worker starts in a fresh worktree with none of the planner’s context, so a prompt that names its files saves the turns it would spend finding them. The graph lasts as long as its longest chain, not the sum of its tasks: when every graph was one long chain, the repository measured an effective parallelism of 1.4 to 1.6 at a concurrency of 3 to 4.',
        guideSlug: 'orchestrations',
        sources: ['docs/orchestrations.md'],
      },
      {
        id: 'model-per-task',
        title: 'Choose a model per task',
        body: 'A task that only writes prose, such as documentation or notes on what was built, sets its model to sonnet. Every other task leaves the model out and runs on the graph’s. Effort works the same way: left out, a task runs on the graph’s.',
        why: 'Writing about finished code does not need the stronger model, and the lighter one is faster and cheaper. The review gate follows the same split by default: sonnet reads the diff, and opus checks the findings that would block.',
        guideSlug: 'orchestrations',
        sources: ['docs/orchestrations.md'],
      },
      {
        id: 'worktree-per-task',
        title: 'One worktree per task',
        body: 'Launch graphs that change code with a worktree per task: each worker gets its own git worktree and branch, and Claudio merges them into one integration branch at the end.',
        why: 'Parallel agents then never write over each other, and each worker’s guards are rooted in its own worktree. Verification and placing a task on another device both need it: they run on the integration branch, which only exists when every task has a branch.',
        guideSlug: 'orchestrations',
        sources: ['docs/features.md', 'docs/orchestrations.md'],
      },
      {
        id: 'verify-once',
        title: 'Verify once, after integrating',
        body: 'Let each worker run the type check and the tests of the package it changed, and let the whole suite run once, on the merged branch, in the verification phase. A review task reads the design and the copy; it does not run the suite again.',
        why: 'Before this rule, workers that had changed one package ran 85 whole-repository test runs (2 hours) and 112 whole-repository type checks (1 hour) in the measured graphs, and verification still failed on 6 of 9 runs, mostly on browser specs a worker’s change had left stale. With verification on, Claudio adds a last task that runs the specs the work touches.',
        guideSlug: 'orchestrations',
        sources: ['docs/plans/worker-checks.md', 'docs/orchestrations.md'],
      },
      {
        id: 'guards-for-workers',
        title: 'Keep guards on for workers',
        body: 'Guards are on by default for orchestration workers, the integration, the verification fixer and flow runs. Leave them on. A person’s own chats get them only in a project that switches them on for its chats.',
        why: 'A prompt is forgotten some of the time, and a hook runs on every tool call. Guards hold whatever the permission mode is, bypassPermissions included: no push, no skipped git hooks, no force push or hard reset, no secret written into a file. They are defence in depth against mistakes and prompt pressure, not a sandbox.',
        guideSlug: 'safety',
        sources: ['docs/guards.md'],
      },
      {
        id: 'rotate-before-the-limit',
        title: 'Rotate accounts before a limit, not at it',
        body: 'With several accounts, keep the rotation threshold below 100: by default an account counts as at its limit from 90 percent of its 5-hour or 7-day window, and new work goes to an account with room. An account over the threshold is chosen again only once it falls 10 points under it.',
        why: 'Work that moves before the limit starts on an account that can finish it. A turn that reaches the limit is cut instead, and has to be replayed on another account or wait for the reset.',
        guideSlug: 'accounts-and-limits',
        sources: ['docs/accounts.md'],
      },
      {
        id: 'review-lessons-and-journal',
        title: 'Review lessons and the journal',
        body: 'Read the lessons Claudio proposes from your corrections, and the memory proposals of the team, before they reach a run: approve what holds, reject the rest, and make a lesson global or propose it for CLAUDE.md only after reading the diff.',
        why: 'Every run of the project is handed the journal’s newest entries, with the approved lessons at their head, so what you approve steers every later run. Mined text is untrusted, which is why nothing reaches a run until a person approves it, and an approved lesson that nobody confirms loses confidence and retires on its own. Mining lessons is off until you switch it on.',
        guideSlug: 'team-of-agents',
        sources: ['docs/lessons.md', 'docs/features.md'],
      },
      {
        id: 'harness-per-stack',
        title: 'A harness per stack',
        body: 'Apply the harness made for a repository’s stack, or one per package of a monorepo, and review it item by item before anything is written: the diff of every file, and your answer for each executable item, such as a hook or a script.',
        why: 'A harness writes into the repository what makes agent work good for that stack: instructions, rules, agents, skills, hooks, real quality checks and CI. It arrives on a branch of its own and lives in git, so the team and any tool see it, with or without Claudio, and an update merges with the lines your team edited instead of overwriting them.',
        guideSlug: 'harnesses',
        sources: ['docs/harnesses.md', 'docs/plans/harnesses.md'],
      },
      {
        id: 'claims-and-channel',
        title: 'Claims and the channel, so two people’s agents never collide',
        body: 'In a shared project, start work from the item on the board, so Claudio claims the item for your chat, and write what everyone should know in the project’s channel rather than in a message to one person.',
        why: 'Claudio takes, renews every minute and releases a claim, never the agent, so an agent can neither forget one nor hoard one. A claim on an item someone else holds comes back refused, with who holds it and since when, and a second chat of yours on an item one of your chats holds is not started. Claims are advisory: across devices with no server nothing could enforce a lock, and enforcing one brings back the waiting it is meant to save. The channel is where members and their agents see what the others are doing.',
        guideSlug: 'agents-that-coordinate',
        sources: ['docs/mesh-coordination.md', 'docs/mesh-channel.md'],
      },
    ],
    community: {
      title: 'Community',
      lead: 'Questions, ideas and what people built with Claudio, from the repository’s GitHub Discussions.',
      latest: 'Latest discussions',
      comments: { one: '{count} comment', other: '{count} comments' },
      by: 'by {author}',
      updated: 'updated {date}',
      all: 'All discussions',
      issues: 'Report a bug or ask for a feature in Issues',
      none: 'The discussions are not shown on this page right now. Ask a question or share what you built on GitHub:',
      discussionsLink: 'GitHub Discussions',
      issuesLink: 'GitHub Issues',
      leadIssues: 'Questions, bugs and ideas about Claudio go to the repository’s issues on GitHub.',
      askIssue: 'Ask in an issue',
    },
  },
};

export type GuidesCopy = typeof guides;
