# Building Stable on one Mac (owner decision, 2026-12-04)

A second physical Mac is **not required**. Development, isolated release builds, and the installed
Stable app can coexist safely on one MacBook. This supersedes the "Mac mini is mandatory" framing in
[ARCHITECTURE.md](ARCHITECTURE.md) and [RELEASE_WORKFLOW.md](RELEASE_WORKFLOW.md) — both still describe
the two-physical-Mac setup because it's one valid way to get the isolation this page explains, not
because it's the only way.

## Why a second Mac was ever required, and why it isn't now

`ops/doctor.sh` and `ops/release-build.sh` have always enforced isolation through checks keyed on
**`$HOME`**, never on machine hostname or identity — nothing in this repository checks which physical
computer a build runs on (verified: no release script reads `hostname`/`scutil` except a cosmetic
`builtOn` field in `manifest.json`; `ops/doctor.sh`'s own "no MacBook hostnames in config" check is
about not hardcoding a Tailscale address into the *app*, unrelated to where a build runs). The one
property that actually matters is `stable_home_independent` in
[`ops/lib/stable-guard.sh`](../../ops/lib/stable-guard.sh):

```sh
stable_home_independent() {
  [[ ! -e "$HOME/Library/Application Support/com.billieweather.client/billieweather.db" ]]
}
```

A Mac mini satisfied this by being a different computer with its own `$HOME`. **A second local, standard
macOS user account on the same Mac satisfies it exactly as well**, because macOS gives every local
account its own `$HOME` and, by default, no read access to another account's home directory
(`drwxr-x---`, enforced by the kernel, not by a script that could be skipped). `test/lib/stable_guard_test.rb`
proves this directly: it runs the real check against a synthetic "dirty" `$HOME` and a synthetic "clean"
one on the same test run, and proves the answer is governed by `$HOME` alone.

This is a genuine redesign of the isolation boundary, not a relaxation of it: the check that failed when
the owner ran `ops/release.sh stable-build` directly on the MacBook Air (2026-12-04,
`~/BillieWeather-Releases/audit/.../stable-build.log`) correctly refused to pass, for the correct reason
— that account's `$HOME` really does have the real Stable app and the owner's real ledger. Nothing here
changes that outcome for the owner's own login. What changes is that a *second* account on the same
machine, used only for building and testing, never touches that data and never will, by the same OS
guarantee a second physical Mac relied on.

## Setup (one-time, 👤 needs a person at the Mac — creating an account needs admin credentials)

1. **Create a second standard (non-admin) local account.** Either System Settings → Users & Groups →
   Add Account → *Standard* → name it e.g. `build`, or from a Terminal already running as an admin:
   ```sh
   sudo sysadminctl -addUser build -fullName "BillieWeather Build" -home /Users/build -admin off -password -
   # prompts interactively for the new account's password; needs the admin password to run at all
   ```
   Do **not** make it an admin account — it should not be able to read or modify anything outside its
   own home directory, which is the whole point.
2. **Switch to it** (Fast User Switching — no need to log out of the primary account; both can be
   logged in at once, which is what lets the primary account's Stable app keep running undisturbed).
3. **Bootstrap it**, exactly as the Mac mini instructions already describe
   ([MAC_MINI_SETUP.md](MAC_MINI_SETUP.md) §2 onward) — nothing in that bootstrap is mini-specific, it
   only ever touches the account running it:
   ```sh
   brew install gh && gh auth login
   mkdir -p ~/Developer && cd ~/Developer
   gh repo clone heyjyun/BillieWeather BillieWeather && cd BillieWeather
   git switch main
   ops/bootstrap-mac-mini.sh --check
   ops/bootstrap-mac-mini.sh
   echo devbox > ~/.billieweather-dev/role
   cp ops/env/mac-mini.env.example ~/.billieweather-dev/env && echo 'source ~/.billieweather-dev/env' >> ~/.zshrc
   ```
4. **Develop, test, and build** under the `build` account exactly as documented in
   [RELEASE_WORKFLOW.md](RELEASE_WORKFLOW.md) and [MAC_MINI_SETUP.md](MAC_MINI_SETUP.md) — every command
   is unchanged; `ops/doctor.sh`, `ops/release.sh stable-build <sha>`, and `scripts/package.mjs` all run
   the same way, because none of them ever looked at the machine, only at `$HOME`.

## Getting the built release to the primary account

There is no network hop needed (no Tailscale, no `scp`) — it's the same disk. The `build` account cannot
write into the primary account's home directory (same permission model that protects it), so hand the
artifact off through the shared drop point macOS already provides:

```sh
# as `build`, after ops/release.sh stable-build <sha> has produced ~/BillieWeather-Releases/<version>/:
mkdir -p "/Users/Shared/BillieWeather-Releases/<version>"
cp -R ~/BillieWeather-Releases/<version>/* "/Users/Shared/BillieWeather-Releases/<version>/"
```

```sh
# as the primary account, continuing docs/dual-mac/MACBOOK_STABLE.md unchanged:
~/bin/install-stable.sh --check "/Users/Shared/BillieWeather-Releases/<version>"
~/bin/install-stable.sh "/Users/Shared/BillieWeather-Releases/<version>"
```

`/Users/Shared` is world-writable with the sticky bit set (`drwxrwxrwt`), so either account can drop
files there, and `install-stable.sh` runs its full verification (checksums, identifier, version,
signature, schema compatibility) before touching anything, exactly as it would reading from a USB drive
or a Mac mini over the network.

## What this does **not** change

- Every release gate in [RELEASE_WORKFLOW.md](RELEASE_WORKFLOW.md) — `ops/release.sh`'s ten stages,
  `ops/lib/stable-guard.sh`'s bundle/dist scans and binary identity check, `install-stable.sh`'s
  backup-first install and rollback. None of it was machine-specific to begin with.
- The real Stable app and its data stay exactly where they are, owned by the primary account, never
  read or written by the `build` account, never auto-replaced by any script (`install-stable.sh` still
  requires a person to run it, and still backs up the current app and data first).
- A second physical Mac (Mac mini or otherwise) still works if the owner has or wants one —
  [MAC_MINI_SETUP.md](MAC_MINI_SETUP.md) and the Tailscale handoff in
  [RELEASE_WORKFLOW.md](RELEASE_WORKFLOW.md) are unaffected and remain valid. It is simply no longer a
  requirement.

## Optional supplementary hardening: `sandbox-exec`

The second-account boundary above (a genuine different UID, kernel-enforced file permissions) is the
primary guarantee and does not need this to be effective. For an owner who wants an additional, cheap
layer specifically around the *build commands themselves* (`ops/release.sh stable-build`,
`scripts/package.mjs`, `cargo build`), macOS's `sandbox-exec` can wrap them in a profile that denies
filesystem access outside the repo, `$HOME/.billieweather-dev`, and the toolchain directories it needs
(`~/.cargo`, `~/.rustup`, Homebrew, mise shims) — belt-and-suspenders on top of the account boundary, not
a replacement for it.

Two caveats worth stating plainly, since they're the reason this stays optional rather than a
requirement:

- `sandbox-exec` has been formally deprecated by Apple since macOS 10.? and prints a deprecation warning
  on every invocation; Apple has not committed to a replacement API for third-party scripts, only for its
  own system daemons. It still works on every currently-supported macOS release as of this writing, but
  a future OS update could remove it without notice — unlike the second-account mechanism, which rests
  on POSIX file permissions that are not going away.
- It restricts what the *build process* can touch, not what a person at the `build` account's Terminal
  can type — it is a guard against an accidentally-overbroad build script, not against a hostile actor
  who already has a shell in that account. The second account's own lack of read access to the primary
  account's `$HOME` remains the control that actually matters for data isolation.

Given those limits, this repo does not install a `sandbox-exec` profile by default. An owner who wants
one anyway can wrap any single build command, e.g.:

```sh
sandbox-exec -p '(version 1)(deny default)
  (allow process-exec*)(allow process-fork)
  (allow file-read* file-write* (subpath (param "REPO")) (subpath (param "DEVHOME")))
  (allow file-read* (subpath "/usr")(subpath "/opt/homebrew")(subpath "/System")(subpath "/Library"))
  (allow network*)' \
  -DREPO="$HOME/Developer/BillieWeather" -DDEVHOME="$HOME/.billieweather-dev" \
  ops/release.sh stable-build <sha>
```

Treat this as a documented option for a `build` account that wants extra defense in depth, not a gate
any release script checks for.

## Regression coverage

`test/lib/stable_guard_test.rb` runs `ops/lib/stable-guard.sh`'s real functions (not a reimplementation)
against synthetic fixtures: it proves `stable_home_independent` is governed by `$HOME` and not by the
machine, and that `stable_scan_bundle`/`stable_scan_dist` reject every string in `STABLE_FORBIDDEN`
(every Development localhost port, the Development Neon project identifiers, the removed
`BILLIE_ALLOW_LOCAL_SERVERS` override) while passing a bundle that names only the two pinned Production
origins. This is the automated check that a Stable build — built under any account, on any Mac — can
never be made to authenticate against Development.
