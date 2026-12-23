/**
 * The install commands, word for word as README.md gives them. They are not translated: a command
 * is the same in every language.
 */
export const INSTALL_COMMANDS: Record<string, string> = {
  script: 'curl -fsSL https://raw.githubusercontent.com/yeyo11/claudio/main/scripts/install.sh | bash',
  apt: 'sudo apt install claudio',
  docker:
    'docker run -d --init --name claudio --restart unless-stopped -p 127.0.0.1:8797:8797 \\\n  -v claudio-config:/home/node/.claude -v claudio-data:/data -v claudio-workspace:/workspace \\\n  ghcr.io/yeyo11/claudio',
  source: 'git clone https://github.com/yeyo11/claudio && cd claudio\npnpm install\npnpm dev',
};

export const APT_PAGE = 'https://yeyo11.github.io/claudio/apt/';
export const DEPLOY_DOC = 'https://github.com/yeyo11/claudio/blob/main/docs/deploy.md';
