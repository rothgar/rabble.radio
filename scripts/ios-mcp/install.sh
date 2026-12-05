#!/bin/bash
# Install or update the iOS MCP endpoint on the Mac mini, as the standard user
# `ai` (scripts/ios-mcp/README.md). Run from this repository on Linux:
#
#   scripts/ios-mcp/install.sh            # copies itself and the server, then runs on m1
#
# On m1 it installs MobileBuildMCP and mcp-proxy under ~ai, writes
# ~/rabble-mcp/config.json with the access token (created once, chmod 600),
# and restarts the service if the launchd job is loaded.
set -euo pipefail

HOST="${IOS_MCP_HOST:-m1-ai}"
MCP_PROXY_VERSION=1.6.0

if [ "$(uname)" != Darwin ]; then
  here="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
  ssh "$HOST" 'mkdir -p ~/rabble-mcp'
  scp -q "$here/install.sh" "$here/checkout-server.mjs" "$here/radio.rabble.ios-mcp.plist" "$HOST:rabble-mcp/"
  exec ssh "$HOST" 'bash ~/rabble-mcp/install.sh'
fi

export PATH="/opt/homebrew/bin:$HOME/.npm-global/bin:$HOME/bin:/usr/bin:/bin:/usr/sbin:/sbin"
cd "$HOME/rabble-mcp"
mkdir -p "$HOME/.npm-global" "$HOME/bin" logs
npm config set prefix "$HOME/.npm-global"
npm install -g mobilebuildmcp@latest >logs/npm-install.log 2>&1
if ! "$HOME/bin/mcp-proxy" --version 2>/dev/null | grep -q "$MCP_PROXY_VERSION"; then
  curl -fsSL -o /tmp/mcp-proxy.tgz \
    "https://github.com/TBXark/mcp-proxy/releases/download/v$MCP_PROXY_VERSION/mcp-proxy_${MCP_PROXY_VERSION}_darwin_arm64.tar.gz"
  tar -xzf /tmp/mcp-proxy.tgz -C "$HOME/bin" mcp-proxy
  rm -f /tmp/mcp-proxy.tgz
fi

umask 077
[ -s token ] || openssl rand -hex 32 > token

# One MobileBuildMCP process serves every box, so no session defaults (each
# call names its project and simulator) and only the workflows a box needs:
# no macOS apps, no physical devices, no LLDB (it can run shell commands).
node - <<'NODE'
const fs = require('fs');
const home = process.env.HOME;
const token = fs.readFileSync('token', 'utf8').trim();
const path = `/opt/homebrew/bin:${home}/.npm-global/bin:/usr/bin:/bin:/usr/sbin:/sbin`;
const config = {
  mcpProxy: {
    baseURL: 'http://10.1.1.66:8765',
    addr: ':8765',
    name: 'rabble-ios',
    version: '1.0.0',
    type: 'streamable-http',
    // Without this, mcp-proxy never respawns a dead stdio child (#642): one
    // crash of mobilebuildmcp wedges /xcode/mcp until the proxy itself is
    // restarted. Set at this level so both servers inherit it.
    options: { logEnabled: true, authTokens: [token], autoReconnect: true },
  },
  mcpServers: {
    xcode: {
      command: `${home}/.npm-global/bin/mobilebuildmcp`,
      args: ['mcp'],
      timeout: '1200s',
      // Shared process: per-session defaults would leak between boxes.
      options: {
        toolFilter: {
          mode: 'block',
          list: ['session_set_defaults', 'session_clear_defaults', 'session_show_defaults', 'session_use_defaults_profile'],
        },
      },
      env: {
        HOME: home,
        PATH: path,
        MOBILEBUILDMCP_SENTRY_DISABLED: 'true',
        SENTRY_DISABLED: 'true',
        MOBILEBUILDMCP_DISABLE_SESSION_DEFAULTS: 'true',
        MOBILEBUILDMCP_ENABLED_WORKFLOWS: 'simulator,simulator-management,ui-automation,project-discovery,coverage',
      },
    },
    checkout: {
      command: '/opt/homebrew/bin/node',
      args: [`${home}/rabble-mcp/checkout-server.mjs`],
      timeout: '900s',
      env: { HOME: home, PATH: path },
    },
  },
};
fs.writeFileSync('config.json', JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
NODE

if launchctl print system/radio.rabble.ios-mcp >/dev/null 2>&1; then
  echo "config written; restart with: sudo launchctl kickstart -k system/radio.rabble.ios-mcp"
fi
echo "mobilebuildmcp $(mobilebuildmcp --version 2>/dev/null | tail -1), mcp-proxy $("$HOME/bin/mcp-proxy" --version 2>/dev/null | head -1)"
