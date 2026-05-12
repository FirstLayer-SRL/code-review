FROM node:22-bookworm

# Install system dependencies
RUN apt-get update && apt-get install -y \
  git \
  curl \
  jq \
  ripgrep \
  && rm -rf /var/lib/apt/lists/*

# Install GitHub CLI
RUN curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
  | dd of=/usr/share/keyrings/githubcli-archive-keyring.gpg \
  && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
  | tee /etc/apt/sources.list.d/github-cli.list > /dev/null \
  && apt-get update && apt-get install -y gh \
  && rm -rf /var/lib/apt/lists/*

# Build-args for UID/GID alignment: sandcastle docker build-image
# defaults these to the host user's UID/GID so image-built files
# and bind-mounted files share an owner without runtime chown.
ARG AGENT_UID=1000
ARG AGENT_GID=1000

# Rename the base image's "node" user to "agent" and align UID/GID.
# macOS commonly uses primary GID 20 ("staff"), which already exists in Debian
# images as "dialout"; reuse the existing group when the requested GID exists.
RUN set -eux; \
  if getent group "$AGENT_GID" >/dev/null; then \
    usermod -u "$AGENT_UID" -g "$AGENT_GID" -d /home/agent -m -l agent node; \
  else \
    groupmod -g "$AGENT_GID" node; \
    usermod -u "$AGENT_UID" -g "$AGENT_GID" -d /home/agent -m -l agent node; \
  fi

# Install Codex CLI (run as root before USER agent). Update this pin only with
# corresponding review-runner parser and flag contract verification.
ARG CODEX_CLI_VERSION=0.130.0
RUN npm install -g "@openai/codex@${CODEX_CLI_VERSION}"
RUN npm install -g bun@1.3.13
RUN corepack enable && corepack prepare pnpm@10.33.0 --activate

USER ${AGENT_UID}:${AGENT_GID}

WORKDIR /home/agent

# In worktree sandbox mode, Sandcastle bind-mounts the git worktree at /home/agent/workspace
# and overrides the working directory to /home/agent/workspace at container start.
# Structure your Dockerfile so that /home/agent/workspace can serve as the project root.
ENTRYPOINT ["sleep", "infinity"]
