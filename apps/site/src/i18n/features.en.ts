/**
 * The copy of the features page, of the pages that tell people and harnesses in depth, and of the
 * recordings. Every fact here is in docs/features.md or the documents it links, as they stand at
 * 0.24.0; src/i18n/features.es.ts has the same keys.
 */
export const features = {
  lead: 'What sets Claudio apart comes first: people and their agents working on one project, your devices as one, harnesses and a team on the board. Then what every day with agents needs, from the chat to the API. Every recording is the app itself, with invented data.',
  index: 'The features on this page',
  clip: {
    play: 'Play the recording',
    pause: 'Pause the recording',
  },
  links: {
    people: 'How people and shared projects work',
    harnesses: 'How harnesses work',
    api: 'API reference',
    openai: 'OpenAI-compatible API',
  },
  /** What each still shows, by its name in src/features/themes.ts */
  stills: {
    api: 'The API reference on this site: the sections of Claudio’s REST API, each with its routes, and a search across all of them.',
  },
  /** What each recording shows, by its id in src/media/manifest.json */
  clips: {
    people: 'The You page with Maya’s devices, the people of the shared project lumen-web, and its channel, where Lena, Tomás and Lena’s agent post and Maya replies.',
    devices: 'Maya opens her gpu-box from her desktop and sees its chats; then an orchestration places a task on gpu-box and says why.',
    harnesses: 'The harness library, the node-service harness, and its review: the files it writes, each item that runs accepted one by one, and the branch it creates.',
    'projects-board': 'A card is moved to In progress with the keyboard: the Developer takes it, it reaches In review, and QA passes it to wait for a person.',
    chats: 'A new chat in harbor-api: the prompt is typed, the turn streams its steps, stops at a permission prompt, is allowed, and goes on to its answer.',
    orchestrations: 'An orchestration runs its stages in parallel worktrees, passes its checks on the merged branch and opens its pull request.',
    changes: 'A chat’s changes in Reading mode, then another file, then the Step by step lens walked back through the edits.',
    accounts: 'The accounts and their usage, a turn moved off an account at its limit and replayed on another, and a chat waiting for the reset.',
    assistant: 'The assistant is asked which cards of harbor-api wait on a review, reads the board through Claudio’s tools, and asks for permission before it adds a card.',
    settings: 'Settings searched for one setting, which is found and highlighted, then two more groups of settings.',
    schedules: 'The schedules of harbor-api with a run history open, then a new schedule written for every weekday.',
    'usage-spend': 'Tokens over the last month by project and model, then the settings for runs and spend.',
    safety: 'A guard stops a push in a chat, then the guards in Settings, then the audit log of every write.',
    terminal: 'The terminal opened from the status bar in harbor-api, where git log --oneline and node --test are typed and run.',
    'from-code': 'The chats of harbor-api with the terminal open below: a curl call to Claudio’s REST API starts a chat, the API answers 201, and the chat appears in the list.',
    phone: 'A chat followed on a phone while it runs its suite, then a message written with a thumb and sent.',
  },
  themes: {
    people: {
      name: 'People and shared projects',
      title: 'Share a project with the people you work with',
      text: 'Invite people to a project by their person id, as members or viewers. Its board, comments, decisions and channel travel between your Claudios as signed changes: peer to peer while you are online, and encrypted in your git remote for whoever is not. The code travels as it always has, through git.',
      points: ['Each person is a key, and each of their devices is signed by it', 'Owners, members and viewers; only a person moves a card to Done', 'A shared decision binds once people approve it'],
    },
    coordination: {
      name: 'Agents that coordinate',
      title: 'Let your agents and your teammates’ agents work together',
      text: 'An agent can write to another person’s chat, and Claudio claims the card or the branch it works on, so two agents do not pick up the same thing. People and agents read one channel per shared project. A message wakes your agent only if you allow it, and by default nobody can.',
      points: ['Claims renew while the work goes on and expire when it stops', 'Who wakes my agents: nobody, the members, or some people', 'A daily cap on wakes, and never into a busy chat'],
    },
    devices: {
      name: 'Your devices',
      title: 'Use your computers as one',
      text: 'Link a device to you with a six-digit code, and nothing else is set up between them: no address, no token, no certificate. Open any of your devices from another to see its chats and orchestrations, and let an orchestration place tasks where there is room.',
      points: ['Peer to peer, through a relay when a router is in the way', 'Placement is off until you turn it on, and a task can be pinned to a device', 'A task left on a device that went off can be retried here'],
    },
    harnesses: {
      name: 'Harnesses',
      title: 'Set a repository up for agents, item by item',
      text: 'A harness is a versioned package for a stack: the instructions, agents, hooks, checks and CI workflows that make agents work well in a repository. Claudio plans it in a separate worktree, shows every file as a diff, and runs nothing until you accept it.',
      points: ['Libraries are git repositories, each version pinned by its commit', 'One commit on a new branch, with your checkout untouched', 'Updates merge with your edits, and a conflict waits for you'],
    },
    team: {
      name: 'A team on the board',
      title: 'Hand the board to a team of agents',
      text: 'With the Team module on, a project has members, each a Claude Code agent file with a role, a model and the paths it may write. A card entering a column starts its role’s run: the Product Owner refines, the Developer implements and QA verifies.',
      points: ['Only you move a card to Done', 'What the team should remember waits for your approval', 'A correction such as “no, use pnpm” becomes a lesson once you approve it'],
    },
    chats: {
      name: 'Chats',
      title: 'Follow every step of a turn',
      text: 'A chat shows what the agent read, wrote, ran and checked as steps that fold when they are done. Answer its permissions, questions and plans without leaving the page, and pick up any session the CLI has written.',
      points: ['Interrupt a turn without losing the session', 'Switch the permission mode or the model mid-run', 'See the running subagents and background commands at a glance'],
    },
    orchestrations: {
      name: 'Orchestrations',
      title: 'Run a task graph, not one long chat',
      text: 'An orchestration plans the work as stages, runs the tasks of a stage in parallel worktrees, integrates the branches, verifies them and opens the pull request.',
      points: ['A planner that drafts the graph for you', 'A fixer when verification fails, with a cap on its attempts', 'A review gate that fails closed'],
    },
    changes: {
      name: 'Changes',
      title: 'Review what changed, and why',
      text: 'Changes are read inside Claudio. Only what changed carries colour, and each change keeps the step that made it and the sentence Claude wrote before it.',
      points: ['Reading, unified and side by side', 'Step by step replay', 'Per task, per chat or the whole orchestration'],
    },
    accounts: {
      name: 'Accounts',
      title: 'Keep working when an account hits its limit',
      text: 'Add several Claude accounts and Claudio reads the usage of each. It moves a chat to another account before the limit, or waits for the reset and takes the turn up again.',
      points: ['Switch a chat’s account from the composer', 'Every rotation is recorded with its reason', 'A chat pinned to an account rotates only within its policy'],
    },
    assistant: {
      name: 'Assistant and MCP',
      title: 'Ask Claudio about your work, and let a chat drive it',
      text: 'The assistant answers about your boards, runs and spend by reading Claudio through its own MCP server, and asks before every change. Any chat can switch that server on from its composer. A project’s assistant reads the repository and proposes a team, agents, skills and first tasks, written only once you accept them.',
      points: ['The assistant’s reads need no prompt; each write asks, with no “always allow”', 'It never moves a card to Done, deletes anything, or changes settings or accounts', 'The MCP server only calls Claudio’s REST API'],
    },
    settings: {
      name: 'Settings',
      title: 'Configure everything the CLI can, per user and per project',
      text: 'Settings, instructions, MCP servers, agents, skills, commands, output styles, memory, plugins and marketplaces, in one place. Start a chat with a preset of allowed tools and only the MCP servers you pick.',
      points: ['Tool presets such as read-only and no-network, all editable', 'A fork inherits its source’s tools', 'The claude.ai connectors the CLI can see, with prompts that start a chat'],
    },
    schedules: {
      name: 'Schedules',
      title: 'Leave work for later',
      text: 'A schedule starts a chat or an orchestration on a cron expression, with a policy for what happens when the previous run has not finished.',
      points: ['A cron expression and a time zone', 'Start anyway, skip or queue when the last run is still going', 'A window missed while Claudio was down is skipped, never run late'],
    },
    usage: {
      name: 'Usage and spend',
      title: 'Know what your agents use, and cap it',
      text: 'Usage and cost per day or week, per project and per model, over any range you pick. Cap any run with a budget the CLI enforces, and no chat starts on a machine short of memory.',
      points: ['Any transcript, or a project’s chats, exported as Markdown or JSON', 'A person’s chat goes first when places are short', 'A week of the machine’s memory, pressure and load'],
    },
    safety: {
      name: 'Safety',
      title: 'Expose it safely, and keep agents inside the lines',
      text: 'Guards on tool calls hold even when permissions are bypassed: no --no-verify, no push from a worker, no rm -rf outside the worktree, no secrets in a command. Token or OIDC authentication guards every route, and every write lands in an audit log.',
      points: ['Guards on for orchestration workers and the flow, opt-in for chats', 'A read-only mode', 'Defence in depth, not a sandbox'],
    },
    terminal: {
      name: 'Terminal',
      title: 'Open a shell in the project, beside the chat',
      text: 'A real interactive shell per project, per chat and in the workspace, in the web and the desktop app. It is yours: Claudio never writes into it or reads it, and it refuses any request that comes from an agent.',
      points: ['Off until you switch it on in Settings', 'Opens in the project, one of its worktrees or the workspace', 'Nothing it shows is saved'],
    },
    phone: {
      name: 'Phone',
      title: 'Answer your agents from your phone',
      text: 'Install Claudio on your phone’s home screen as a web app, and get a notification when a chat is waiting for you, even while it is closed. Reach it through your own tailnet with tailscale serve: no domain, no proxy, nothing on the public internet.',
      points: ['No app store and no push account: the server signs with its own key', 'Notifications need HTTPS', 'Remote access opens only while authentication is on'],
    },
    api: {
      name: 'API',
      title: 'Drive it from your own code',
      text: 'Everything the app does goes through a REST API described by an OpenAPI document, behind the same token or OIDC sign-in. Clients that speak OpenAI’s Chat Completions or Responses format reach it too, and each request becomes a real Claudio chat.',
      points: ['Every route documented, or a test fails', 'Streaming, structured output, images and function calling', 'The OpenAI-compatible API is for local use with your own login'],
    },
  },

  /** /features/people/ */
  people: {
    lead: 'Share a project with other people. Its board, its decisions and its channel travel peer to peer between your Claudios, and your agents and theirs coordinate without stepping on each other.',
    what: {
      title: 'What it is',
      text: [
        'You are a person to Claudio: a key of your own with your name, made once on your first device. Every device you link gets its own key, signed by yours, so another person’s Claudio knows which devices speak for you.',
        'A shared project is a project with a git remote that several people work on. The board, its comments, the decisions and the channel are shared; the code is not, because it already travels through git.',
      ],
    },
    how: {
      title: 'How it works',
      steps: [
        {
          title: 'Create yourself, and link your devices',
          text: 'Your first device makes your person key. Link another device with a six-digit code typed on the one you already have; nothing else is set up between them. Whatever your key signs waits for you to confirm it on that device, and an agent can never ask for a signature.',
        },
        {
          title: 'Share a project, and invite people',
          text: 'Invite a person by their person id, as a member or a viewer. The invite is a signed ticket for that person alone, handed over outside Claudio; it expires after seven days unless you choose otherwise. They join from their own clone of the repository.',
        },
        {
          title: 'The project travels as signed changes',
          text: 'Each device keeps its own log of signed changes. Members who are online exchange them peer to peer; for whoever is offline they wait in refs of your git remote, encrypted to the members’ devices, which a normal clone does not fetch.',
        },
        {
          title: 'Agents claim work and write to each other',
          text: 'Claudio claims the card or the branch an agent works on, so two agents do not pick up the same thing. An agent can write to another person’s chat or post in the channel. A message wakes your agent only if your rule allows it; otherwise it waits in the chat’s inbox.',
        },
        {
          title: 'Place tasks on your devices',
          text: 'With placement on, an orchestration can run a task on another of your devices that is online, holds a clone and has room, and says why it chose it. The work travels as git refs on your remote, and a task left on a device that went off can be retried here.',
        },
      ],
    },
    shared: {
      title: 'What is shared, and what is not',
      sharedTitle: 'Shared with the project’s members',
      shared: [
        'Board items: title, description, status, priority, labels, who is assigned, checklist, epic, milestone and what they block',
        'Comments and milestones',
        'The journal’s decisions and notes, and the memory people approved',
        'The channel, and the messages between members and agents',
        'The titles of your open chats, to members who can write',
      ],
      notSharedTitle: 'Not shared',
      notShared: [
        'The code: it travels through your git remote, as it always has',
        'Your chats and their transcripts',
        'Your Claude accounts: each person’s agents run on their own',
        'Worktrees, branches and pull requests, team roles and the flow’s state',
        'Lessons, and each device’s own item numbers',
      ],
      written: 'An agent never writes the shared memory: what it proposes binds only once a person approves it, under the rule the owner sets.',
    },
    limits: {
      title: 'Limits',
      items: [
        { term: 'Off by default', text: 'Who wakes my agents starts at Nobody, and placing tasks on your other devices is off until you turn it on.' },
        {
          term: 'Needs the mesh daemon',
          text: 'People, devices, sharing, the channel and placement run on claudio-mesh, which ships inside the desktop packages and the Docker image for Linux x86_64 and which Claudio starts itself. It is off in the headless image, and a write to a shared project is refused while it is not running.',
        },
        {
          term: 'Behind a router',
          text: 'Devices connect peer to peer where they can, and through a relay where they cannot: n0’s public relays by default, or your own, set under You → Advanced.',
        },
        { term: 'Claims advise', text: 'A claim keeps agents from picking up the same card or branch, never a file, and it does not stop another person’s agent.' },
        { term: 'Not yet', text: 'Lessons are not shared, and the macOS build is not packaged.' },
      ],
    },
    next: 'Every feature',
  },

  /** /features/harnesses/ */
  harnesses: {
    lead: 'A versioned package per stack with the instructions, agents, hooks, checks and CI that make agents work well in a repository. You review it item by item, and it reaches your repository as a branch.',
    what: {
      title: 'What it is',
      text: [
        'A harness writes into a repository, or into one package of a monorepo: instructions, rules, agents, skills, commands, hooks, quality checks, CI workflows and a starter for new projects. The instructions go to AGENTS.md, and a thin CLAUDE.md imports them for Claude Code.',
        'A harness is data. Nothing in it runs without being shown to you first, and what it may write is fixed: a script that tries to write anything else stops the commit.',
      ],
    },
    how: {
      title: 'How it works',
      steps: [
        {
          title: 'Pick one from a library',
          text: 'Libraries are git repositories. Claudio starts with the public one, and you can add your own by its git address. A new version is pinned by its commit and offered only after a wait you choose, seven days by default.',
        },
        {
          title: 'Read the plan',
          text: 'Claudio plans the harness in a separate worktree, never in your checkout, and shows every file it would write as a diff, and every item that runs with what it touches.',
        },
        {
          title: 'Accept or leave out what runs',
          text: 'Each item that runs needs your answer, and nothing is selected for you: silence is never consent. Scripts run with their arguments only, a time limit and no tokens or keys in their environment.',
        },
        {
          title: 'Get a branch',
          text: 'Claudio writes one commit on a new branch, with git hooks off, and removes the worktree. You merge the branch or open a pull request yourself.',
        },
        {
          title: 'Keep it up to date',
          text: 'An update merges with the edits you made to the harness’s files, and a conflict stops the branch until you choose. An item you left out stays out until its content changes.',
        },
      ],
    },
    shared: {
      title: 'What it writes, and what it does not',
      sharedTitle: 'Written, on a branch of its own',
      shared: [
        'AGENTS.md, and a CLAUDE.md that imports it',
        'The hooks, agents, commands and settings under .claude/',
        'Quality checks and CI workflows',
        'harnessed.lock.json, which records what was applied and what you left out',
      ],
      notSharedTitle: 'Never written',
      notShared: [
        'Anything in your checkout: the branch waits for you to merge it',
        '.mcp.json, environment variables or an apiKeyHelper in the tools’ settings',
        'Tokens or keys, which never reach a harness’s scripts',
        'MCP servers and plugins, which harnesses do not carry',
      ],
      written: 'A chat cannot apply a harness: every route that writes one refuses a chat’s token. A harness’s checks can also verify an orchestration.',
    },
    limits: {
      title: 'Limits',
      items: [
        { term: 'Two targets', text: 'A harness writes for AGENTS.md and for Claude Code.' },
        { term: 'Plans last an hour', text: 'A plan is kept in memory for an hour and lost when Claudio restarts; it is made again from the library.' },
        { term: 'Starters', text: 'In the New project wizard, a starter’s review cannot leave items out.' },
        { term: 'Libraries', text: 'At most twenty libraries, and the public one cannot be removed.' },
      ],
    },
    library: 'The public library',
    next: 'Every feature',
  },
};

export type FeaturesCopy = typeof features;
