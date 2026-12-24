/** The English copy, and the shape every other language must fill. */
export const en = {
  meta: {
    title: 'Claudio: your fleet of Claude Code agents',
    description:
      'Claudio runs Claude Code agents in parallel on your devices and alongside your teammates’. A web app, a desktop app and an API that split a task into a graph, let the agents coordinate, check the result and open the pull request.',
  },
  nav: {
    features: 'Features',
    install: 'Install',
    api: 'API',
    guides: 'Guides',
    changelog: 'Changelog',
    github: 'GitHub',
    language: 'Language',
    skip: 'Skip to content',
  },
  hero: {
    title: 'Your fleet of Claude Code agents.',
    lead: 'Claudio runs Claude Code agents in parallel on your devices and alongside your teammates’. It splits a task into a graph, places each part where there is room, lets the agents coordinate, checks the result and opens the pull request.',
    install: 'Install Claudio',
    source: 'Read the source',
    copy: 'Copy',
    copied: 'Copied',
    copyFailed: 'Not copied',
    copyLabel: 'Copy the install command',
    requires: 'Linux x86_64 with Claude Code installed and signed in. Docker runs anywhere.',
    sceneLabel: 'Claudio’s windows on three devices and a phone: one task becomes many agents at work, and comes back as one change to review',
    devices: ['You · desktop', 'You · laptop', 'Ana · laptop', 'Your phone'],
    story: [
      { title: 'One task in', text: 'You describe the change. Claudio reads the repository and plans it as a graph of tasks.' },
      { title: 'Many agents at work', text: 'Each task runs in its own git worktree, on any of your devices. In a shared project, your teammates’ agents claim their work and write to yours.' },
      { title: 'One reviewed change out', text: 'The branches are integrated and verified, and the pull request waits for your permission, wherever you are.' },
    ],
  },
  apart: {
    title: 'Agents that work as a team, yours and other people’s',
    lead: 'What sets Claudio apart is what happens between agents: across your devices, across people, and across the weeks of a project.',
    items: [
      {
        title: 'People and shared projects',
        text: 'Share a project with other people. Its board, its decisions and its memory travel peer to peer between your Claudios, each change signed by the person who made it.',
      },
      {
        title: 'Agents that talk to each other',
        text: 'An agent can write to another person’s agent, claim a task so that two never work on the same thing, and post in the project’s channel, where people and agents read one thread. You decide when a message may wake your agent.',
      },
      {
        title: 'Your devices as one',
        text: 'Link your computers with a six-digit code, and open Claudio on your phone as a web app. Open one device from another, and let an orchestration place its tasks on the others.',
      },
      {
        title: 'Harnesses',
        text: 'A versioned package per stack with the instructions, agents, hooks, checks and CI that make agents work well in a repository. You review it item by item before anything is written.',
      },
      {
        title: 'A team that works the board',
        text: 'Give a project a Product Owner, a Developer and QA, each one a Claude Code agent file. A card entering a column starts its role’s run, and only you move a card to Done.',
      },
      {
        title: 'Lessons from your corrections',
        text: '“No, use pnpm” becomes a proposed lesson with its evidence. Once you approve it, every later run of the project is handed it.',
      },
    ],
  },
  tour: {
    title: 'What you do with it',
    lead: 'Every screen below is the app itself, recorded with invented data.',
    chapters: [
      {
        id: 'chats',
        title: 'Follow every step of a turn',
        text: 'A chat shows what the agent read, wrote, ran and checked as illustrated steps that fold when they are done. Answer its permissions, questions and plans without leaving the page.',
        points: ['Resume or fork any Claude Code session', 'Queue a message while it works', 'Search, export and attach files'],
        media: 'chat',
      },
      {
        id: 'orchestrations',
        title: 'Run a task graph, not one long chat',
        text: 'An orchestration plans the work as stages, runs the tasks of a stage in parallel worktrees, integrates the branches, verifies them and opens the pull request.',
        points: ['A planner that writes the graph for you', 'A fixer when verification fails', 'A review gate that fails closed'],
        media: 'orchestration',
      },
      {
        id: 'changes',
        title: 'Review what changed, and why',
        text: 'Changes are read inside Claudio. Only what changed carries colour, and each change keeps the step that made it and the sentence Claude wrote before it.',
        points: ['Reading, unified and side by side', 'Step by step replay', 'Per task, per chat or the whole orchestration'],
        media: 'changes',
      },
      {
        id: 'accounts',
        title: 'Keep working when an account hits its limit',
        text: 'Add several Claude accounts and Claudio reads the real usage of each. It moves a chat to another account before the limit, or waits for the reset and takes the turn up again.',
        points: ['Rules per project', 'A daily and a per run spend cap', 'Usage and cost history'],
        media: 'accounts',
      },
      {
        id: 'schedules',
        title: 'Leave work for later',
        text: 'A schedule starts a chat or an orchestration on a cron expression, with a policy for what happens when the previous run has not finished.',
        points: ['Preview of the next runs', 'Run now', 'A history per schedule'],
        media: 'schedules',
      },
    ],
  },
  install: {
    title: 'Install it',
    lead: 'Claudio drives the Claude Code CLI you already have. It needs no key of its own and adds no second login.',
    tabs: [
      { id: 'script', label: 'Desktop app', note: 'Linux x86_64. Installs the AppImage, or the .deb with --deb.' },
      { id: 'apt', label: 'apt', note: 'The signed repository. The key and the source line are on its page.' },
      { id: 'docker', label: 'Docker', note: 'Open http://localhost:8797. The owner token is in docker logs claudio.' },
      { id: 'source', label: 'From source', note: 'Node 22 or later, pnpm 10 and a signed in claude. The API listens on 8797 and the UI on 5181.' },
    ],
    more: 'Compose, the headless image and Helm',
    commandLabel: 'Command',
  },
  releases: {
    title: 'What is new',
    lead: 'Taken from the changelog of the repository.',
    all: 'All releases',
    latest: 'Latest',
    features: 'New in this release',
  },
  closing: {
    title: 'Open source, and yours to run',
    text: 'MIT licensed. Your code, your sessions and your accounts stay on your machine: Claudio talks to Claude Code only through the interfaces Anthropic ships for programs.',
    star: 'Star it on GitHub',
    discuss: 'Ask in Discussions',
    askIssue: 'Ask in an issue',
  },
  footer: {
    disclaimer: 'Claudio is an independent project. It is not affiliated with Anthropic.',
    licence: 'MIT licence',
  },
  /** The title and lead of every page but the home, by the route's key in src/shell/routes.ts */
  pages: {
    features: {
      title: 'Features',
      lead: 'What Claudio does with Claude Code: chats you can follow step by step, task graphs that run in parallel, review inside the app, several accounts and work left for later.',
    },
    people: {
      title: 'People and shared projects',
      lead: 'Share a project with other people. Its board, its decisions and its memory travel peer to peer between your Claudios, and your agents and theirs coordinate in one channel.',
    },
    harnesses: {
      title: 'Harnesses',
      lead: 'A versioned package per stack with the instructions, agents, hooks, checks and CI that make agents work well in a repository.',
    },
    install: {
      title: 'Install Claudio',
      lead: 'Claudio drives the Claude Code CLI you already have. It needs no key of its own and adds no second login.',
    },
    api: {
      title: 'API reference',
      lead: 'Every route of Claudio’s REST API, from its OpenAPI document.',
    },
    openai: {
      title: 'OpenAI-compatible API',
      lead: 'Clients that speak OpenAI’s Chat Completions or Responses format reach Claudio, and each request becomes a real Claudio chat. It is for local use with your own login.',
    },
    guides: {
      title: 'Guides',
      lead: 'How to do the essential things with Claudio, step by step.',
    },
    bestPractices: {
      title: 'Best practices',
      lead: 'What works when you run agents with Claudio, and where to ask when something does not.',
    },
    changelog: {
      title: 'Changelog',
      lead: 'Every release of Claudio, from the repository’s CHANGELOG.md.',
    },
    notFound: {
      title: 'Page not found',
      lead: 'There is nothing at this address. The page may have moved, or the link may be mistyped.',
    },
  },
  /** The frame every page shares: top bar, phone menu, footer, theme and page furniture */
  shell: {
    sections: 'Sections',
    site: 'Site',
    menu: 'Menu',
    openMenu: 'Open the menu',
    closeMenu: 'Close the menu',
    discussions: 'Discussions',
    issues: 'Issues',
    theme: {
      label: 'Theme',
      dark: 'Dark',
      light: 'Light',
      system: 'System',
    },
    breadcrumbHome: 'Home',
    toc: 'On this page',
    updated: 'Updated',
    copyCode: 'Copy the code',
    slot: 'This part of the page is being written.',
    home: 'Go to the home page',
  },
};

export type Dictionary = typeof en;
