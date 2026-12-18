# ccssmnn - .dotfiles

## New machine

```bash
xcode-select --install
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"

git clone https://github.com/carlassmann/dotfiles ~/Developer/dotfiles
cd ~/Developer/dotfiles
./install.sh --full
```

`--full` runs `brew bundle` against `Brewfile`, installs node and bun via mise, bun globals and herdr, and applies `macos/defaults.sh` (keyboard, dock, finder). Without it, `install.sh` only creates symlinks.

### Omarchy (Arch)

```bash
git clone https://github.com/carlassmann/dotfiles ~/Developer/dotfiles
cd ~/Developer/dotfiles
./install.sh --full
```

`--full` installs `arch-packages.txt` via `omarchy pkg add`, links `hx` to `helix`, makes zsh the login shell, then node and bun via mise and bun globals. Omarchy already ships gh, mise, starship, zoxide, fzf, lazygit, lazydocker, ghostty and herdr.

Themes follow `omarchy theme set`: Ghostty, Helix (`omarchy` theme), Claude Code (`custom:omarchy`), opencode (`system`) and herdr (`terminal`) all retint. Omarchy owns `~/.config/ghostty/config` and `~/.config/herdr/config.toml`; install.sh only appends an include of `ghostty/shared.conf`. Font: `omarchy font set "GeistMono Nerd Font"`.

Afterwards (both):

```bash
$EDITOR ~/.config/secrets/env   # export KEY="value" per line, sourced by zshenv
exec zsh
```

### Manual checklist

Sign in: 1Password, `gh auth login`, `claude`, `codex`, `opencode auth login`, Wispr Flow, browsers.

For Claude Pool and ChatGPT Pool across the tailnet, see [proxy setup](agents/proxy/README.md).
Run `agent-proxy host` on the Linux host and import its private profile with
`agent-proxy client` on macOS or Linux. T3 Code shows the pooled accounts under Providers.

Grant in System Settings → Privacy & Security:

| app | permission |
| --- | --- |
| Karabiner-Elements | Input Monitoring, driver extension (Login Items & Extensions) |
| Wispr Flow | Accessibility, Microphone |
| 1Password | Accessibility (autofill), browser extension |
| Ghostty | Full Disk Access (optional) |

Log out once so keyboard defaults take effect.

## Layout

| path | linked to |
| --- | --- |
| `zsh/.zshenv` | `~/.zshenv` (PATH, env, secrets) |
| `zsh/.zshrc` | `~/.zshrc` (interactive: prompt, completions, aliases; sources untracked `~/.zshrc.local` for machine-only lines) |
| `git/.gitconfig` | `~/.gitconfig` (includes `~/.gitconfig.local` for machine state) |
| `git/.gitignore_global` | `~/.gitignore_global` |
| `spaceman/config.toml` | `~/Library/Application Support/Spaceman/config.toml` (macOS only; edits from the Spaceman settings UI land here) |
| `karabiner/` | `~/.config/karabiner` (macOS only) |
| `ghostty/config` | `~/.config/ghostty/config` (macOS only) |
| `ghostty/shared.conf` | `~/.config/ghostty/shared.conf`, included by either config |
| `herdr/config.toml` | `~/.config/herdr/config.toml` (macOS only) |
| `lazygit/config.yml` | `~/Library/Application Support/lazygit/config.yml`, `~/.config/lazygit/config.yml` on Linux |
| `macos/defaults.sh` | run by `install.sh --full`, not linked |
| `linux/bin/*` | `~/.local/bin/*` (Linux only: `t3code-watchdog`, `t3code-update`) |
| `linux/systemd/*` | copied to `~/.config/systemd/user/` (Linux, when T3 Code is installed); `t3code-watchdog.timer` restarts T3 Code when `:3773` stops answering; `t3code-update.timer` installs the latest release as `~/Applications/T3-Code.AppImage` at 04:30 and restarts T3 Code into it. First install on a new machine: run `t3code-update`, then `./install.sh` |
| `linux/autostart/com.t3tools.T3Code.desktop` | copied once to `~/.config/autostart/`; starts the T3 Code AppImage with `--ozone-platform=x11` (on Wayland it hangs before its backend starts) |
| `Brewfile`, `arch-packages.txt` | packages for `install.sh --full` on macOS / Arch |
| `helix/` | `~/.config/helix`; `themes/omarchy.toml` is generated (Omarchy theme, or github_dark on macOS) |
| `agents/AGENTS.md` | `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.config/opencode/AGENTS.md` |
| `agents/skills/*` | each skill into `~/.claude/skills/`, `~/.codex/skills/`; whole dir to `~/.config/opencode/skills` |
| `agents/claude/settings.json` | `~/.claude/settings.json`; copied with private local settings when `agent-proxy` is configured |
| `agents/proxy/config.json` | seed for `agent-proxy host`; local keys and OAuth tokens stay outside the repo |
| `agents/opencode/*` | `~/.config/opencode/*` |
| `scripts/bin/*` | `~/.local/bin/*` (on PATH: `pr-review`, `hex-settings-save`) |
| `hex/settings.json` | copied once to Hex's data folder (`~/.local/share/hex`, macOS `~/Library/Application Support/hex`); Hex saves by rename, so no symlink. `hex-settings-save` copies the live file back |

## Workflow

- Ghostty is the terminal, herdr manages agent sessions.
- Helix is used as a file browser, not an IDE. `L d` / `L l` toggle dark / light theme.
- Karabiner maps Caps Lock to `Ctrl-Option-Cmd` (Hyper, as Spaceman expects; Spaceman adds Shift for moves), tap alone for Escape.
- Agents write throwaway output to `.scratch/` in the repo they are working in. It is in
  `~/.gitignore_global`, so it stays inside the workspace without showing up as repo changes.
  `pr-review` uses it.

### Not in Homebrew

- herdr: installed by `install.sh --full` via `curl -fsSL https://herdr.dev/install.sh | sh`
- Node and bun via `mise`
- `work` (from GitHub), `portless`, `opencode`, `agent-browser` via bun globals; `--full` installs the portless proxy service (sudo, port 443)
