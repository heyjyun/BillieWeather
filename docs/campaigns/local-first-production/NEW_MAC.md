# Moving local Production to a new Mac (for example a future Mac mini)

Everything comes from Git plus one encrypted package. Nothing secret is stored in Git. Each command is idempotent and
`--dry-run` shows what it would do. Run commands from the checkout (`git clone <repo> && cd BillieWeather`, branch `main`).
Replace `NEW` and `OLD` with the two Macs' hostnames.

## 0. Before you start (old Mac, while it is healthy)
Know the passphrase or have the package GPG key on the old Mac. Keep the backup GPG **secret** key safe offline: it is
never inside a package, and without it daily backups cannot be decrypted.

## 1. New Mac: bootstrap
    ops/local-production/bin/billie-production install --dry-run     # preview, prints the brew command
    ops/local-production/bin/billie-production install
It checks the hardware, installs Homebrew packages (postgresql@18 cloudflared gnupg mise tmux uv), the ruby and node
pinned in the repo (mise), the identity virtualenv (uv), and records progress in `$BASE/state/install.json`. It stops and
prints what only you can do. Do them, then rerun `install` until it ends with "NEXT: billie-production deploy":

    sudo ops/local-production/bin/privileged-setup.sh                # the single sudo command (path printed by install)
    gcloud auth login && gcloud config set project billieweather
    neonctl auth
    npx -y wrangler@4 login
    cloudflared tunnel login

## 2. New Mac: secrets and release
    ops/local-production/bin/billie-production configure --dry-run   # lists Secret Manager names only
    ops/local-production/bin/billie-production configure             # writes $BASE/secrets/*.env (0640, group _billieprod)
    ops/local-production/bin/billie-production deploy --sha <release sha printed by the package, or main>

## 3. Old Mac: fence and export
    billie-production export --fence --to ssh://NEW/absolute/path/billie-migration.tar.gpg --recipient <KEY>
or to a file, then copy it: `billie-production export --symmetric --output ~/BillieWeather-Migration/pkg.tar.gpg`.
`--fence` closes the old Mac's write gate and seals it (`billie-production failover --fence-local`, Mac-agent workstream)
before the dump, so the package holds every committed write. It prints the package sha256. `--include-secrets` puts
`$BASE/secrets` inside the encryption when you cannot reach Secret Manager. Without `--fence` the package is a
point-in-time copy and cannot be combined with `--take-ownership`.

## 4. New Mac: verify and import
    billie-production import PKG --verify-only --expect-sha256 <printed sha> [--require-signature --signer <FPR>]
    billie-production import PKG --expect-sha256 <printed sha>        # restore beside, compare with the manifest, switch
It refuses if this cluster already holds a writable primary (override with `--replace`; the old database is renamed
`billie_production_old_<ts>`, never dropped, and old storage moves to `storage.old-<ts>`). Tamper or wrong passphrase
stops before anything changes. Services stay stopped after a plain import.

## 5. Take over write ownership (planned handover)
    billie-production import PKG --take-ownership
The package must come from `export --fence` (the coordinator epoch recorded in it must still be current). The new Mac
then calls the coordinator's claim (compare-and-swap on the epoch), and only after success starts the services; its agent
obtains the lease on the next heartbeat. If the old Mac is dead, export from the last backup is not fenced: use
`--accept-stale-package --old-unreachable` (waits for the old lease to expire plus 30 s at the coordinator) or
`--old-mac ssh://OLD` (fences it over ssh first). Data written on the old Mac after that package is not in it; the Neon
standby holds it up to the last applied batch (RPO <= 30 min), so compare before announcing the move.
Status today: the coordinator client and `failover --fence-local` belong to the Mac-agent workstream. Until
`billie_prod.coordinator.client()` exists, `import --take-ownership` stops before changing anything, and a plain
import plus the agent's own procedure is the path (exit code 6 means "restored, ownership not taken").

## 6. After the import
1. `billie-production start && billie-production health`.
2. Re-create the Neon standby feed: `sync` setup/seed for the new cluster (new replication slot; LSNs in the package are history).
3. Cloudflare: point the tunnel and origin records at the new Mac (`cloudflared tunnel login`, tunnel token or config in `$BASE/secrets/cloudflared/`), then verify public `/up`.
4. Run `billie-production backup` once and a restore rehearsal.
5. On the old Mac when satisfied: `billie-production uninstall` (data kept) and later `--purge-data --confirm "delete billie production data on <host>"`. Backups are never deleted by the CLI.

## Releases afterwards
    billie-production upgrade --sha <sha>             # plan: migration safety, images that would rebuild, commands
    billie-production upgrade --sha <sha> --apply     # backup, deploy, migrate local prod, restart, health; rolls back on failure
    ... --apply --neon                                # also `ops/release.sh migrate` for the Neon standby (owner-authorized)
Cloud Run builds/deploys are never run by `upgrade`; it prints the `ops/release.sh` commands when image inputs changed.
