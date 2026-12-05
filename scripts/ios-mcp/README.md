# iOS MCP endpoint on the Mac mini

Discobox boxes run on Linux and their egress proxy passes only HTTP and TLS,
so they cannot `ssh m1`. Instead the Mac mini serves two MCP servers over HTTP
at `http://10.1.1.66:8765`, and the repository's `.mcp.json` points Claude Code
at them:

| Server (`.mcp.json`) | Route | What it is |
|---|---|---|
| `ios-checkout` | `/checkout/mcp` | `checkout-server.mjs`: one tool, `checkout`, which fetches a pushed `main` or `discobox/issue-<N>` branch from GitHub into its own worktree under `~ai/rabble-mcp/wt` and returns the Xcode `projectPath`, `scheme` and `bundleId`. |
| `ios-xcode` | `/xcode/mcp` | [MobileBuildMCP](https://github.com/getsentry/XcodeBuildMCP) (Sentry's, formerly XcodeBuildMCP) with the `simulator`, `simulator-management`, `ui-automation`, `project-discovery` and `coverage` workflows: build, run and test on the iOS Simulator, screenshots, video, taps and typing by accessibility element. |

[mcp-proxy](https://github.com/TBXark/mcp-proxy) turns the two stdio servers
into streamable HTTP and refuses any request without the bearer token in
`~ai/rabble-mcp/token`.

## Who runs it

Everything runs as `ai`, a standard (not administrator) macOS user made for
this. It logs in only with the key `~/.ssh/m1-ai_ed25519` on s, from s's LAN
address (`ssh m1-ai`), cannot read `/Users/jgarr`, and has its own simulators.
Box-written code builds and runs on the Mac as that user, which is why it is
not the owner's account. Left out on purpose: macOS apps, physical devices,
LLDB (it can run shell commands) and MobileBuildMCP's per-session defaults
(one process serves every box). Sentry telemetry is off.

## How a box uses it

1. Push the branch (`git push origin HEAD:discobox/issue-<N>`); m1 fetches
   from GitHub, not from the box.
2. `checkout` with that branch; repeat after every push.
3. `build_run_sim` with the returned `projectPath` and `scheme` and
   `simulatorName: "iPhone 17 Pro"`; a first build takes about four minutes,
   later ones reuse the derived data.
4. `screenshot` (`returnFormat: "base64"` to see it), `snapshot_ui` then
   `tap` / `type_text` to drive it, `test_sim` for the UI tests. The app
   talks to its built-in server; a box's own `localhost:3000` is not reachable
   from the Mac.

The token reaches a box as the sentinel `IOS_MCP_TOKEN` (discobox secret
`ios-mcp`, bound project-wide; its routes allow only these two paths on
10.1.1.66), and the box's pool swaps it for the value on the way out. The
harness configs list both servers in `enabledMcpjsonServers` so they load
without a prompt. Run from a laptop, the servers answer 401 unless
`IOS_MCP_TOKEN` holds the real token.

## Pruning

Every `checkout` call prunes before it fetches, so a closed issue doesn't sit
around filling the disk (#608, #628):

- A `discobox/issue-<N>` worktree is removed once its branch is gone from
  GitHub, or once nothing has checked it out in 2 days (tracked in
  `~ai/rabble-mcp/state`, not the worktree's own mtime). `main` is never
  removed.
- Afterwards, every MobileBuildMCP `DerivedData/Rabble-*` folder whose
  `info.plist` `WorkspacePath` names a checkout that's gone (or that has no
  `info.plist`) is removed too, along with `test-products` and
  `result-bundles` entries older than 2 days.
- What was removed, and how much space it freed, is appended to
  `~ai/rabble-mcp/logs/prune.log`.

## Install or update

```sh
scripts/ios-mcp/install.sh     # from this repo on Linux; installs under ~ai on m1
```

Once, as an administrator on m1 (a LaunchDaemon, because `ai` never logs in
to the desktop):

```sh
sudo install -m 644 -o root -g wheel /Users/ai/rabble-mcp/radio.rabble.ios-mcp.plist /Library/LaunchDaemons/
sudo launchctl bootstrap system /Library/LaunchDaemons/radio.rabble.ios-mcp.plist
```

After `install.sh` changes the config: `sudo launchctl kickstart -k
system/radio.rabble.ios-mcp`. Logs: `~ai/rabble-mcp/logs/proxy.log`. A new
token: delete `~ai/rabble-mcp/token`, rerun `install.sh`, restart, and
`discobox secret refresh ios-mcp`.
