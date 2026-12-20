# Claude Pool and ChatGPT Pool

CLIProxyAPI 8.1.0 runs on the Linux host. Local clients connect through localhost;
remote clients use its Tailscale HTTPS URL. T3 Code reads the pool's quotas through its native
CLIProxyAPI usage source in Settings > Providers. Fill-first routing keeps a
session on one account and fails over when that account becomes unavailable.
Child sessions inherit the account binding.

## Prefer the earliest weekly reset

The host ranks available Claude accounts by their next weekly reset. A user
timer refreshes the priorities every ten minutes through CLIProxyAPI's management
API. Anthropic rate-limits its usage endpoint (HTTP 429) when polled more often. Fill-first routing then selects the highest priority for new sessions and
failovers. Exhausted 5-hour or weekly quotas rank below usable accounts.
Existing session and subagent bindings stay pinned until failover or expiry.
Changing priorities does not move a live conversation to another account.

```sh
agent-proxy reset-first --enable    # apply priorities and refresh every ten minutes
agent-proxy reset-first --dry-run   # inspect the current preference without writes
agent-proxy reset-first --disable   # stop refreshes and restore original priorities
systemctl --user status cli-proxy-reset-first.timer
journalctl --user -u cli-proxy-reset-first
```

`agent-proxy host` installs the timer on new hosts. Existing hosts enable it
once with the command above. MacBook clients use the host's account selection
automatically. No account login, proxy restart, or client change is needed.
When Anthropic refuses a usage read, the host uses the rate-limit headers
CLIProxyAPI recorded from the account's last request. Missing, invalid, stale or
failed quota reads leave the previous priorities unchanged. Only enabled Claude credentials are ranked; other providers, quota
cooldowns, and overage settings are preserved. Original priorities are saved
privately in `~/.cli-proxy-api/routing-priorities.json` for rollback.

## Host, Linux

Install Bun or Node.js 22+, tar, flock (util-linux) and Tailscale. Sign in to the tailnet. From this repo:

```sh
./install.sh
agent-proxy host
agent-proxy login
```

Repeat `agent-proxy login` for each Claude account. Choose a different account
in the browser each time. The host keeps Claude's existing connection until the
first account is present; successful login then applies the proxy settings.
Start a new Claude session in T3 Code after connecting.

Run `agent-proxy login chatgpt` on the host for each ChatGPT account.
This uses Codex OAuth. OpenAI clients use the proxy API key from the private
profile and `http://127.0.0.1:8317/v1` on the host or the profile URL plus
`/v1` remotely. Check `/v1/models` for available model IDs. In OpenCode
select **ChatGPT Pool** or **Claude Pool**. Warmup and weekly reset ranking are Claude-only.

This machine's URL is https://cshed.tail360002.ts.net:8317.
The dashboard is https://cshed.tail360002.ts.net:8317/management.html.
Use the management key from the private profile to sign into the dashboard.
T3 Code already receives this key through setup and stores it in its secret store.

The listener binds to 127.0.0.1:8317. Tailscale Serve exposes HTTPS port 8317
inside the tailnet. API calls and management calls require separate random keys.
Claude and T3 on the host connect directly through localhost, so local sessions
and quota checks keep working during a tailnet outage. Remote clients use HTTPS.
Existing Tailscale Serve routes are preserved. No Funnel or public listener is configured.
Your tailnet ACLs must permit clients to reach this host on port 8317.

The user service starts on login, or at boot if lingering is enabled:

```sh
loginctl enable-linger "$USER"
systemctl --user status cli-proxy-api
journalctl --user -u cli-proxy-api
```

## Client, MacBook or Linux

Install the dotfiles, Bun or Node.js 22+, and Tailscale. `./install.sh --full` installs
both runtimes through mise. Sign in to the same tailnet. With SSH access to the host:

```sh
./install.sh
mkdir -p ~/.cli-proxy-api
chmod 700 ~/.cli-proxy-api
scp carl@cshed.tail360002.ts.net:.cli-proxy-api/client.json ~/.cli-proxy-api/host-profile.json
chmod 600 ~/.cli-proxy-api/host-profile.json
agent-proxy client ~/.cli-proxy-api/host-profile.json
rm ~/.cli-proxy-api/host-profile.json
agent-proxy status
```

The private profile carries the API and management keys, but no account OAuth
credentials. Transfer it through SSH or your password manager; never commit it.
A client uses the shared service and does not install or run a local proxy.
If T3 Code was not installed during setup, run `agent-proxy apply` after its
first launch. Start a new Claude session to use the proxy.
The host and tailnet connection must remain available while using it.

## Configuration and rollback

`agents/proxy/config.json` is the host seed, written as valid YAML to
`~/.cli-proxy-api/config.yaml`. Existing host configuration survives repeated
setup. The pinned release is downloaded from GitHub and checked against its
published SHA-256 checksum before installation. To upgrade, change `VERSION` in
`scripts/proxy/agent.js`, then run `agent-proxy host` and restart the service.

`~/.cli-proxy-api/client.json` holds this machine's role, URL and keys. OAuth
credentials stay in `~/.cli-proxy-api/accounts/` on the host. Generated files are
private and remain outside the repo. Setup detaches `~/.claude/settings.json`
from its tracked symlink before adding secrets. `./install.sh` reapplies the
tracked Claude template with the local proxy settings, without relinking secrets
into the repo. T3's unrelated settings and usage sources are preserved.

```sh
agent-proxy status
agent-proxy apply
agent-proxy disable
```

`disable` removes the Claude connection and T3 usage source on this machine.
It restores previous Claude proxy environment values from the initial backup.
It retains the host service and accounts so other clients keep working.
Run `agent-proxy host` or reimport the profile to reconnect. To shut down the host:

```sh
systemctl --user disable --now cli-proxy-api
tailscale serve --https=8317 off
```

## Resume after quota resets

`agent-proxy apply` enables T3's automatic limit recovery and selects the
`claude-proxy` adapter as its Claude executable. The original Claude executable
stays in the private client profile; regular terminal sessions keep using it.
The adapter forwards Claude's stream and translates the proxy's explicit
`cooling down ... (reset after ...)` errors into Claude reset events that T3
can schedule. It adds a two-second margin before retrying. Native reset metadata
is preserved. Unknown deadlines stay unknown rather than creating retry loops.

New Claude sessions use the adapter. Existing failures with no reset time need
one manual or scheduled retry before T3 can capture the deadline. `disable`
restores T3's original Claude executable. The adapter does not change the model,
clear account cooldowns, enable overage, or send continuation messages itself.

## Daily ChatGPT warm-up

`agent-proxy-chatgpt.timer` sends one short request to each enabled Codex login at
07:00 host time every day, including weekends. A missed run catches up at startup.
The host records successful requests by login in `~/.cli-proxy-api/chatgpt-warmup.json`,
so retries skip completed seats even when both share one workspace. Check the log with
`journalctl --user -u agent-proxy-chatgpt` or run `agent-proxy warmup-chatgpt` manually.

## Aligned Claude 5h windows

Each account's 5h window starts at its first message. Fill-first routing reaches
the next account only once the previous one is exhausted, so windows would
otherwise start, and reset, hours apart. The host keeps them together:

- `agent-proxy-warmup.timer` runs `agent-proxy warmup --follow` every five
  minutes. It starts idle accounts when another account has just opened a window
  and there are at least five hours before the next scheduled warm-up.
- `agent-proxy-warmup-schedule.timer` runs `agent-proxy warmup` on weekdays at
  07:00 and 12:01 local time. An idle account can get two windows ending at
  12:00 and 17:00. If an account already has an open window, its current reset
  time still applies.

A warm-up is one Haiku message of about 200 output tokens, sent with that account's
token through CLIProxyAPI's management `api-call`, bypassing routing. A 1-token
reply would start the window too, but usage reporting ignores it and T3 would show
no reset time. Started windows are also recorded in `~/.cli-proxy-api/warmup.json`
because usage can lag behind.
Warm-ups read usage the same way, falling back to the recorded headers, so a
rate-limited usage endpoint doesn't stop them. An account whose recorded 5h window
has expired counts as idle and is warmed up. Warm-ups skip disabled accounts, non-Claude accounts, and accounts that have
exhausted their weekly quota. `agent-proxy host` installs both timers.

```sh
agent-proxy warmup            # start all idle windows now
systemctl --user list-timers 'agent-proxy-warmup*'
systemctl --user edit agent-proxy-warmup-schedule.timer   # [Timer] OnCalendar= then e.g. OnCalendar=Mon..Fri 06:30
journalctl --user -u agent-proxy-warmup -u agent-proxy-warmup-schedule
```

Source and configuration reference:
https://github.com/router-for-me/CLIProxyAPI
https://github.com/router-for-me/CLIProxyAPI/blob/main/config.example.yaml

written with gpt-6.1-sol in Codex
