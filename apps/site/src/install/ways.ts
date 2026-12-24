/**
 * Every way to install Claudio and every command on the install page, in one place and in no
 * language: a command reads the same in English and in Spanish. The words around them live in
 * `src/i18n/install.<locale>.ts`, keyed by the ids here.
 *
 * Each command is copied from the repository, and `test/install.test.ts` checks that: every line
 * of every block must appear in one of the block's `sources`, so a change to the README, the
 * deploy guide, the installer or the compose file fails the build until this page follows.
 */

export const REPO_URL = 'https://github.com/yeyo11/claudio';
/** Where a repository file is read on GitHub */
export const repoFile = (path: string): string => `${REPO_URL}/blob/main/${path}`;

export const WAY_IDS = ['script', 'appimage', 'deb', 'apt', 'docker', 'compose', 'headless', 'helm', 'source'] as const;
export type WayId = (typeof WAY_IDS)[number];

/**
 * The fingerprint of the apt repository's key, as scripts/install.sh pins it. The page shows it in
 * groups of four, as the repository's own page does.
 */
export const APT_FINGERPRINT = '33DC4ECFD40612112D06475843E6487D3DF5098F';

/** A block of commands or of a file. `lang` colours it at build time; leaving it out draws it plain. */
export interface Block {
  /** Names its caption in the copy */
  id: string;
  code: string;
  lang?: 'bash' | 'yaml';
  /** Repository files whose text must contain every line of `code` */
  sources: string[];
  /**
   * Strings that must appear verbatim in a source instead of the lines, for a command the
   * repository only gives as a template (the chart's NOTES.txt fills in the namespace and the
   * release name).
   */
  key?: string[];
}

export interface Way {
  id: WayId;
  /** What the reader runs to install it */
  install: Block[];
  /** What the reader runs to reach it, when it is a command */
  open?: Block[];
  /** What the reader runs to update it, when it is a command */
  update?: Block[];
  /** What the reader runs to remove it, when it is a command */
  remove?: Block[];
  /** The document in the repository with the whole story, shown as a link */
  doc: string;
}

const SCRIPT = 'curl -fsSL https://raw.githubusercontent.com/yeyo11/claudio/main/scripts/install.sh | bash';
/**
 * The same, with the script's options after it, as the desktop guide gives them. The pipe goes to a
 * line of its own: the address is longer than the block is wide, and on one line every variant
 * looked the same, its option scrolled out of sight. The test joins continued lines before it
 * compares a command with its source.
 */
const SCRIPT_WITH = `${SCRIPT.replace(' | bash', ' \\\n  | bash')} -s --`;

const DOCKER_RUN = `docker run -d --init --name claudio --restart unless-stopped -p 127.0.0.1:8797:8797 \\
  -v claudio-config:/home/node/.claude \\
  -v claudio-data:/data \\
  -v claudio-workspace:/workspace \\
  ghcr.io/yeyo11/claudio`;

const DESKTOP = ['docs/desktop.md'];
const DEPLOY = ['docs/deploy.md'];
const APT_PAGE = ['packaging/apt/index.html'];

export const WAYS: Way[] = [
  {
    id: 'script',
    doc: 'docs/desktop.md',
    install: [
      { id: 'main', lang: 'bash', code: SCRIPT, sources: ['README.md', ...DESKTOP] },
      { id: 'version', lang: 'bash', code: `${SCRIPT_WITH} --version vX.Y.Z`, sources: DESKTOP },
      { id: 'appimage', lang: 'bash', code: `${SCRIPT_WITH} --appimage`, sources: DESKTOP },
      { id: 'deb', lang: 'bash', code: `${SCRIPT_WITH} --deb`, sources: DESKTOP },
    ],
    remove: [{ id: 'uninstall', lang: 'bash', code: `${SCRIPT_WITH} --uninstall`, sources: DESKTOP }],
  },
  {
    id: 'appimage',
    doc: 'docs/desktop.md',
    install: [{ id: 'main', lang: 'bash', code: 'chmod +x Claudio-<version>-x86_64.AppImage\n./Claudio-<version>-x86_64.AppImage', sources: DESKTOP }],
  },
  {
    id: 'deb',
    doc: 'docs/desktop.md',
    install: [{ id: 'main', lang: 'bash', code: 'sudo apt install ./Claudio-<version>-amd64.deb', sources: DESKTOP }],
    remove: [{ id: 'remove', lang: 'bash', code: 'sudo apt remove claudio', sources: APT_PAGE }],
  },
  {
    id: 'apt',
    doc: 'docs/decisions/apt-repository.md',
    install: [
      {
        id: 'key',
        lang: 'bash',
        code: `sudo curl -fsSLo /usr/share/keyrings/claudio-archive-keyring.gpg \\
  https://yeyo11.github.io/claudio/apt/claudio-archive-keyring.gpg
gpg --show-keys --with-fingerprint /usr/share/keyrings/claudio-archive-keyring.gpg`,
        sources: APT_PAGE,
      },
      {
        id: 'source',
        code: `Types: deb
URIs: https://yeyo11.github.io/claudio/apt
Suites: stable
Components: main
Architectures: amd64
Signed-By: /usr/share/keyrings/claudio-archive-keyring.gpg`,
        sources: APT_PAGE,
      },
      { id: 'install', lang: 'bash', code: 'sudo apt update\nsudo apt install claudio', sources: APT_PAGE },
    ],
    remove: [{ id: 'remove', lang: 'bash', code: 'sudo apt remove claudio', sources: APT_PAGE }],
  },
  {
    id: 'docker',
    doc: 'docs/deploy.md',
    install: [{ id: 'main', lang: 'bash', code: DOCKER_RUN, sources: [...DEPLOY, 'README.md'] }],
    update: [{ id: 'update', lang: 'bash', code: 'docker pull ghcr.io/yeyo11/claudio && docker stop claudio && docker rm claudio', sources: DEPLOY }],
    remove: [{ id: 'remove', lang: 'bash', code: 'docker stop claudio && docker rm claudio', sources: DEPLOY }],
  },
  {
    id: 'compose',
    doc: 'docs/deploy.md',
    install: [
      { id: 'main', lang: 'bash', code: 'git clone https://github.com/yeyo11/claudio\ncd claudio\ncp .env.example .env\ndocker compose up -d', sources: DEPLOY },
      {
        id: 'env',
        lang: 'bash',
        code: 'CLAUDIO_DOMAIN=claudio.example.com\nCLAUDIO_ALLOWED_HOSTS=claudio.example.com\nCLAUDIO_AUTH_MODE=token\nCLAUDIO_AUTH_TOKEN=<your token>',
        sources: [...DEPLOY, '.env.example'],
      },
      { id: 'tls', lang: 'bash', code: 'docker compose --profile tls up -d', sources: [...DEPLOY, 'docker-compose.yml'] },
    ],
    update: [{ id: 'update', lang: 'bash', code: 'git pull && docker compose up -d --build', sources: DEPLOY }],
  },
  {
    id: 'headless',
    doc: 'docs/deploy.md',
    install: [
      {
        id: 'compose',
        lang: 'yaml',
        code: `services:
  claudio:
    image: ghcr.io/yeyo11/claudio:<version>-headless
    init: true
    restart: unless-stopped
    environment:
      CLAUDIO_AUTH_MODE: token
      CLAUDIO_AUTH_TOKEN: \${CLAUDIO_TOKEN:?}
      CLAUDIO_DAILY_SPEND_CAP_USD: "5"
    volumes:
      - claude-config:/home/node/.claude
      - claudio-data:/data
    stop_grace_period: 30s
  app:
    environment:
      CLAUDIO_URL: http://claudio:8797
      CLAUDIO_TOKEN: \${CLAUDIO_TOKEN:?}

volumes:
  claude-config:
  claudio-data:`,
        sources: DEPLOY,
      },
      { id: 'login', lang: 'bash', code: 'docker compose exec claudio claudio login', sources: DEPLOY },
    ],
    update: [{ id: 'update', lang: 'bash', code: 'docker compose pull && docker compose up -d', sources: DEPLOY }],
  },
  {
    id: 'helm',
    doc: 'docs/deploy.md',
    install: [
      {
        id: 'main',
        lang: 'bash',
        code: `git clone https://github.com/yeyo11/claudio && cd claudio
kubectl create secret generic claudio-secret-key --from-literal=secret-key="$(openssl rand -hex 32)"
helm install claudio ./deploy/helm/claudio \\
  --set secretKey.existingSecret=claudio-secret-key
kubectl logs deploy/claudio`,
        sources: ['README.md', ...DEPLOY],
      },
    ],
    open: [
      {
        id: 'open',
        lang: 'bash',
        code: 'kubectl port-forward svc/claudio 8797:8797',
        sources: ['deploy/helm/claudio/templates/NOTES.txt'],
        key: ['port-forward svc/'],
      },
    ],
  },
  {
    id: 'source',
    doc: 'CONTRIBUTING.md',
    install: [{ id: 'main', lang: 'bash', code: 'git clone https://github.com/yeyo11/claudio && cd claudio\npnpm install\npnpm dev', sources: ['README.md'] }],
    update: [{ id: 'update', lang: 'bash', code: 'git pull\npnpm install', sources: ['README.md', ...DEPLOY] }],
  },
];

/** The command that installs Claude Code, which the installer itself prints when `claude` is missing */
export const PREREQUISITE_BLOCKS: Block[] = [{ id: 'claudeCode', lang: 'bash', code: 'curl -fsSL https://claude.ai/install.sh | bash', sources: ['scripts/install.sh'] }];

/** Every block of the page, each with where it sits, for the page and for the test that checks them */
export function allBlocks(): { where: string; block: Block }[] {
  return [
    ...PREREQUISITE_BLOCKS.map((block) => ({ where: 'prerequisites', block })),
    ...WAYS.flatMap((way) => (['install', 'open', 'update', 'remove'] as const).flatMap((phase) => (way[phase] ?? []).map((block) => ({ where: `${way.id}.${phase}`, block })))),
  ];
}

/** What each part of "After installing" points to in the repository */
export const AFTER_DOCS = {
  signin: ['docs/decisions/claude-sign-in-paste-code.md'],
  token: ['docs/securing.md'],
  phone: ['docs/pwa.md', 'docs/tunnel.md', 'docs/lan-access.md'],
} as const;
