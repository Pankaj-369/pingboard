# Deploying Pingboard to an Oracle Cloud Always Free VM

This guide takes you from nothing to Pingboard running at `https://yourname.duckdns.org`,
on a free Oracle Cloud ARM server, with automatic HTTPS and daily database backups. It is
written for a first deployment. Every command is meant to be copied as is; replace the
parts in `<angle brackets>`.

**Cost:** €0. The VM, its disk and network traffic fit in Oracle's Always Free tier,
DuckDNS subdomains are free, and Let's Encrypt certificates are free. Oracle asks for a
credit card at sign-up to verify your identity; an Always Free account isn't charged. See
[Cost note](#cost-note) for the details that can change that.

Contents:

1. [What you are building](#1-what-you-are-building)
2. [Create the Oracle Cloud account and VM](#2-create-the-oracle-cloud-account-and-vm)
3. [SSH into the VM from Windows](#3-ssh-into-the-vm-from-windows)
4. [Open ports 80 and 443 (twice!)](#4-open-ports-80-and-443-twice)
5. [Install Docker](#5-install-docker)
6. [Get a free domain with DuckDNS](#6-get-a-free-domain-with-duckdns)
7. [Configure Pingboard](#7-configure-pingboard)
8. [First deploy](#8-first-deploy)
9. [Create the first account and check health](#9-create-the-first-account-and-check-health)
10. [Updating to a new version](#10-updating-to-a-new-version)
11. [Reading logs](#11-reading-logs)
12. [Backups and a restore test](#12-backups-and-a-restore-test)
13. [Rotating ALERT_SECRET_KEY](#13-rotating-alert_secret_key)
14. [Troubleshooting](#14-troubleshooting)
15. [Deployment checklist](#15-deployment-checklist)
16. [Cost note](#cost-note)
17. [Follow-ups](#follow-ups)

---

## 1. What you are building

```
Internet ──443/80──▶ caddy ──/api/*──▶ api ──┬──▶ postgres
                       │                      └──▶ redis ◀── worker ──▶ monitored sites
                       └──everything else──▶ web (static app)
```

Everything runs in Docker containers from `docker-compose.prod.yml`:

| Container  | Job                                                                                 |
| ---------- | ----------------------------------------------------------------------------------- |
| `caddy`    | The only thing reachable from the internet. HTTPS certificates, routing, headers.   |
| `web`      | Serves the built React app.                                                         |
| `api`      | The Express API.                                                                    |
| `worker`   | Runs the checks, sends alerts, daily maintenance. Same image as the API.            |
| `migrate`  | Runs once on every `up`: applies database migrations, then exits.                   |
| `postgres` | The database. Not reachable from outside the server, not even from the server host. |
| `redis`    | Queues and live events. Not reachable from outside either.                          |

The images are built on the server itself from this repository. Oracle's free ARM
servers are `arm64`, and the Dockerfiles build for both `arm64` and `amd64` (CI checks
both on every pull request).

## 2. Create the Oracle Cloud account and VM

### 2.1 Account

1. Go to <https://www.oracle.com/cloud/free/> and sign up.
2. **Choose your home region carefully: you can't change it later**, and Always Free
   resources only exist in the home region. Pick one near you. Popular regions often have
   no free ARM capacity (next section); a less popular region nearby can be easier.
3. Oracle verifies a credit card. Free-tier accounts are not charged.

### 2.2 The VM (Ampere A1, Ubuntu)

In the Oracle Cloud console: **☰ menu → Compute → Instances → Create instance**.

1. **Name:** `pingboard`.
2. **Image and shape → Edit:**
   - Image: **Canonical Ubuntu 24.04** (or 22.04). Not "Minimal" unless you're comfortable
     installing extra tools yourself.
   - Shape: **Ampere → VM.Standard.A1.Flex**. Choose **2 OCPUs and 12 GB memory**
     (the Always Free allowance is 4 OCPUs and 24 GB in total across all A1 instances, so
     2/12 leaves room for a second VM later). 1 OCPU / 6 GB also runs Pingboard fine.
3. **Networking:** keep "Create new virtual cloud network" and "Assign a public IPv4
   address".
4. **Add SSH keys:** "Upload public key files" and choose the `.pub` file from
   [section 3.1](#31-create-an-ssh-key) (create the key first, then come back).
5. **Boot volume:** the default (~47 GB) is fine and within the free 200 GB.
6. **Create.** After a minute or two the instance is "Running". Note its **Public IP
   address**.

### 2.3 "Out of capacity"?

Creating an A1 instance often fails with **"Out of capacity for shape VM.Standard.A1.Flex
in availability domain …"**. Oracle simply has no free ARM servers left in that place at
the moment. It is common and not your fault. Try, in this order:

1. **Another availability domain** (the "Placement" section of the form) if your region
   has several.
2. **A smaller shape**: 1 OCPU / 6 GB.
3. **Try again later** (early morning in the region's time zone often works). Capacity
   is freed all the time.
4. **Upgrade the account to "Pay As You Go"** (Billing → Upgrade). Always Free resources
   stay free, and A1 capacity is much easier to get. Then you *can* be charged if you
   create paid resources, so set a budget alert (Billing → Budgets, e.g. €1) and stick
   to Always Free shapes.
5. **Fallback: the AMD shape `VM.Standard.E2.1.Micro`** (also Always Free, `amd64`). It
   has only 1 GB of RAM: it can run Pingboard for light use, but build the images
   elsewhere or add swap first (`sudo fallocate -l 2G /swapfile && sudo chmod 600
   /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile`). The images work on
   amd64 too.

## 3. SSH into the VM from Windows

Windows 10 and 11 include OpenSSH, so no extra software is needed. Use **PowerShell**.

### 3.1 Create an SSH key

```powershell
ssh-keygen -t ed25519 -f $HOME\.ssh\oracle_pingboard -C "pingboard"
```

Press Enter for no passphrase, or set one (safer; you type it when connecting). This
creates two files:

- `C:\Users\<you>\.ssh\oracle_pingboard`: the **private** key. Never share or upload it.
- `C:\Users\<you>\.ssh\oracle_pingboard.pub`: the **public** key. This one goes to Oracle
  (section 2.2, step 4).

### 3.2 Connect

```powershell
ssh -i $HOME\.ssh\oracle_pingboard ubuntu@<public-ip>
```

The user on Oracle's Ubuntu images is `ubuntu`. Answer `yes` the first time. To shorten
this to `ssh pingboard`, add to `C:\Users\<you>\.ssh\config`:

```
Host pingboard
    HostName <public-ip>
    User ubuntu
    IdentityFile ~/.ssh/oracle_pingboard
```

Then, on the VM, update it once:

```bash
sudo apt update && sudo apt upgrade -y
sudo reboot   # reconnect after ~30 s
```

## 4. Open ports 80 and 443 (twice!)

Traffic to the VM passes **two firewalls**, and both block web ports by default. Opening
only the first is the most common first-deploy mistake: everything looks right, and the
site still times out.

### 4.1 Oracle's security list (the cloud firewall)

Console: **Instances → pingboard → the subnet link (under "Primary VNIC") → Security
Lists → Default Security List → Add Ingress Rules**. Add:

| Source CIDR | IP protocol | Destination port | Why                                   |
| ----------- | ----------- | ---------------- | ------------------------------------- |
| `0.0.0.0/0` | TCP         | `80`             | Let's Encrypt validation, HTTP→HTTPS  |
| `0.0.0.0/0` | TCP         | `443`            | HTTPS                                 |
| `0.0.0.0/0` | UDP         | `443`            | HTTP/3 (optional, but cheap to allow) |

Port 22 (SSH) is already open. Never add rules for 5432 (Postgres), 6379 (Redis), 3000 or
9464: nothing outside the server should reach them.

### 4.2 The VM's own iptables rules

Oracle's Ubuntu images ship with an `iptables` firewall that only allows SSH and rejects
everything else. On the VM:

```bash
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p udp --dport 443 -j ACCEPT
sudo netfilter-persistent save   # keep the rules after a reboot
```

`-I INPUT 6` inserts the rules **before** Oracle's final `REJECT` rule (rules are checked
top to bottom, and a rule after the REJECT would never be reached). Check with
`sudo iptables -L INPUT -n --line-numbers`: your three `ACCEPT` lines must come before the
line with `REJECT … icmp-host-prohibited`.

Don't run `ufw` on top of this; two firewall tools fighting over the same rules is the
second most common source of confusion.

## 5. Install Docker

Docker's official install script sets up the Docker apt repository and installs Docker
Engine with the Compose plugin:

```bash
curl -fsSL https://get.docker.com -o get-docker.sh
sudo sh get-docker.sh
sudo usermod -aG docker ubuntu   # run docker without sudo
exit                             # log out and SSH in again so the group applies
```

Check:

```bash
docker run --rm hello-world
docker compose version          # needs v2.20 or newer
```

## 6. Get a free domain with DuckDNS

Let's Encrypt only issues certificates for domain names, not bare IP addresses.

1. Go to <https://www.duckdns.org> and sign in (GitHub, Google, ...).
2. Under "domains", type a name, e.g. `pingboard-yourname`, and **add domain**.
3. In the **current ip** field next to it, enter the VM's public IP and **update ip**.
4. Check from your own computer (PowerShell): `nslookup pingboard-yourname.duckdns.org`
   must answer with the VM's IP. It can take a minute or two.

Your site address is `pingboard-yourname.duckdns.org`. The VM's public IP stays the same
while the instance exists (stopping and starting keeps it); if you ever recreate the VM,
update the IP on DuckDNS.

## 7. Configure Pingboard

On the VM:

```bash
git clone https://github.com/<your-github-user>/pingboard.git
cd pingboard
cp .env.production.example .env.production
chmod 600 .env.production        # only you can read the secrets
```

Generate each secret **on the server** and paste it into `.env.production`
(`nano .env.production`; save with Ctrl+O, Enter, exit with Ctrl+X):

| Variable                | Command / value                                       |
| ----------------------- | ----------------------------------------------------- |
| `SITE_ADDRESS`          | `pingboard-yourname.duckdns.org` (no `https://`)       |
| `POSTGRES_PASSWORD`     | `openssl rand -hex 24`                                |
| `JWT_ACCESS_SECRET`     | `openssl rand -base64 48`                             |
| `ALERT_SECRET_KEY`      | `openssl rand -base64 32`                             |
| `METRICS_TOKEN`         | `openssl rand -hex 32`                                |
| `REGISTRATION_INVITE_CODE` | `openssl rand -hex 16` (recommended; see section 9) |
| `TRUST_PROXY`           | `1` (already set)                                     |
| `ALLOW_PRIVATE_TARGETS` | `false` (already set; must stay false)                |
| `SMTP_*`                | optional; without them, emails go to the worker log   |

**Save `ALERT_SECRET_KEY` in your password manager now.** It encrypts webhook URLs and
secrets in the database: a database backup without the key can't send those webhooks.

Every `docker compose` command needs the production file and the env file. Save typing
with an alias (add it to `~/.bashrc` so it survives logouts):

```bash
echo "alias dc='docker compose -f docker-compose.prod.yml --env-file .env.production'" >> ~/.bashrc
source ~/.bashrc
```

The rest of this guide uses `dc`, run from the `pingboard` folder.

## 8. First deploy

```bash
dc up -d --build
```

The first build takes a few minutes (it compiles the app inside Docker). Then, in order:

1. `postgres` and `redis` start and become healthy.
2. **`migrate`** runs `node dist/db/migrate.js`: creates the tables, then exits.
3. **Only if `migrate` exited successfully**, `api` and `worker` start.
4. `web` starts; `caddy` starts last and requests the HTTPS certificate.

Watch it: `dc ps` (everything `healthy`, `migrate` shows `Exited (0)`), and
`dc logs -f caddy` until you see `certificate obtained successfully`. Then open
`https://pingboard-yourname.duckdns.org`.

### Why the migration runs before the new version starts

New code expects the new database schema: a new column, a new table. If the new API
started first, its first queries would fail until someone remembered to migrate. So the
migration is a **separate one-shot container** that api and worker depend on with
`condition: service_completed_successfully`:

- `dc up` always runs it first, on the first deploy and on every update. It's safe to
  run repeatedly: applied migrations are recorded and skipped.
- If it **fails**, compose stops there: the new api and worker are not started, and the
  old ones keep running. A broken migration never leaves you with new code on an old
  schema. Read `dc logs migrate`, fix, run `dc up -d` again.
- It also re-encrypts webhook settings after a key change ([section 13](#13-rotating-alert_secret_key)).

You can run it by hand at any time (it uses the same image and settings):

```bash
dc run --rm migrate
```

(In development, `npm run db:migrate` does the same with `tsx`; the production image has
no dev tools, so it runs the compiled `dist/db/migrate.js` directly.)

The flip side: for a short moment during an update, the **old** api may run against the
**new** schema. Migrations should therefore only add things (new tables, new nullable
columns) and remove old ones in a later release, never rename or drop in one go.

## 9. Create the first account and check health

1. Open `https://<your-site>/register` and create your account. It creates your
   organisation too, with you as owner.
2. Add a monitor; within a minute its first check shows up live on the dashboard.

   If `REGISTRATION_INVITE_CODE` is set, the page asks for it: paste the code from
   `.env.production`.

**Who can sign up.** With `REGISTRATION_INVITE_CODE` set, only people you give the code
to can create an account. Without it, registration is open: anyone who finds the site can
create an account and their own organisation (they can't see yours), and the API logs a
warning at every start. Each new organisation gets its own monitor quota, so open sign-up
lets one person create many organisations and many monitors, all checked from your server.
Set a code unless you want strangers using your VM:

```bash
# Fills in the empty REGISTRATION_INVITE_CODE= line from .env.production.example
sed -i "s/^REGISTRATION_INVITE_CODE=.*/REGISTRATION_INVITE_CODE=$(openssl rand -hex 16)/" .env.production
grep REGISTRATION_INVITE_CODE .env.production   # the code to share
dc up -d   # recreates api with the new setting
```

To let new people in later, give them the code; to stop someone from using an old code,
generate a new one and run `dc up -d` again. Existing accounts are not affected.

**Health check** (the endpoints aren't routed through Caddy, so ask the API directly):

```bash
dc exec api node -e "fetch('http://127.0.0.1:3000/readyz').then(r => r.text()).then(console.log)"
# {"status":"ok","checks":{"database":"ok","redis":"ok"}}
```

`dc ps` shows each container's health too; Docker restarts crashed containers by itself
(`restart: unless-stopped`), including after a VM reboot.

### 9.1 Demo data and a read-only demo account (optional)

For a public demo, for example a link in your CV, you can create a demo organisation that
visitors look at without being able to change anything:

- **Demo: Acme Cloud**, with a public status page at `https://<your-site>/status/acme-demo`
- four monitors with 30 days of made-up history: two resolved incidents, a slow period and
  one paused monitor. The history is written straight to the database; no requests are sent
  to build it
- one account with the **member** role. Members can read everything in the organisation
  but get `403` on every change (creating, editing, pausing or deleting monitors and alert
  channels, sending test alerts, renaming the organisation)

The seed deletes and recreates an organisation, so it refuses to run in production unless
you set `ALLOW_DEMO_SEED=true` for that one command:

```bash
dc run --rm --no-deps -e ALLOW_DEMO_SEED=true api node dist/db/seed-demo.js
# Demo data ready: 4 monitors, 33124 checks, 2 incidents.
# Status page: /status/acme-demo
# Read-only login: demo@example.com
# Password (shown once, save it now): ...
```

The password is made up and printed **once**: save it. To choose the email or password,
add `-e DEMO_MEMBER_EMAIL=demo@yourdomain.com` and/or `-e DEMO_MEMBER_PASSWORD=...` (at
least 12 characters). A password passed this way ends up in your shell history, so the
printed one is usually the better choice. `ALLOW_DEMO_SEED` is deliberately **not** in
`.env.production`: it is allowed for this one command only, never left switched on.

Run the same command again to reset the demo, for example to get a fresh 30 days of
history or a new password. It only deletes and recreates the demo organisation, and it
ends every session of the demo account. It refuses to run if the demo email belongs to a
real account (a member of another organisation), or if a real organisation (one with an
owner or admin) uses the `acme-demo` slug.

Good to know:

- The three active demo monitors keep checking the IANA example domains (`example.com`,
  `example.org`, `example.net`) every 5 minutes. That is light traffic to sites made for
  this purpose; the paused monitor sends nothing.
- The demo's alert channel is a disabled email channel, so the demo never sends real email.
- With `REGISTRATION_INVITE_CODE` set, visitors use the demo account and can't sign up.
  This is the safer setup for a public demo: a read-only account can't create monitors,
  while every open sign-up gets a new organisation with its own monitor quota.
- Everyone shares the demo login, so it is rate limited like any other login: 10 attempts
  per IP per 15 minutes.

## 10. Updating to a new version

```bash
cd ~/pingboard
./scripts/backup-db.sh          # a fresh backup before every update
git pull
dc up -d --build
```

Compose rebuilds the images, runs `migrate`, then replaces api and worker (the worker
gets up to 40 s to finish checks in progress), and leaves untouched services alone.
Check `dc ps` and the site.

Clean up old image layers now and then: `docker image prune -f`.

**Rolling back:** `git checkout <previous-commit>` and `dc up -d --build`. This works if
the update's migrations only added things (section 8). If a migration changed data in a
way the old version can't read, restore the backup from before the update
([section 12.3](#123-restoring-for-real)).

## 11. Reading logs

```bash
dc logs -f api worker              # follow live; Ctrl+C to stop
dc logs --since 1h caddy           # last hour of the proxy
dc logs --tail 100 migrate         # why did the migration fail?
dc logs worker | grep '"errorCode":"TIMEOUT"'
```

The API and worker write one JSON object per line. Every check and every alert attempt
logs a line with stable fields (`monitorId`, `ok`, `statusCode`, `responseTimeMs`,
`errorCode`; `deliveryId`, `channelType`, `attempt`, `status`); URLs and secrets are never
logged. For readable output, install `jq` (`sudo apt install -y jq`) and pipe into it:
`dc logs --no-log-prefix worker | jq -c '{time, msg, monitorId, ok, errorCode}'`.

Logs rotate automatically (5 × 10 MB per container), so they can't fill the disk.

## 12. Backups and a restore test

### 12.1 Daily backups, 7 kept

`scripts/backup-db.sh` dumps the database with `pg_dump` (inside the postgres container,
no open port needed) to `backups/pingboard-YYYY-MM-DD.dump` and keeps the newest 7.

Try it once by hand:

```bash
./scripts/backup-db.sh
ls -lh backups/
```

Then run it every night at 03:15 (UTC on Oracle's images) with cron:

```bash
crontab -e     # choose nano if asked
```

Add this line at the end, save and exit:

```
15 3 * * * cd /home/ubuntu/pingboard && ./scripts/backup-db.sh >> backups/backup.log 2>&1
```

Check the next morning: `tail backups/backup.log`.

**Copy backups off the server.** A backup on the same VM doesn't survive losing the VM.
The simplest copy, from your Windows PC (PowerShell), now and then:

```powershell
scp -i $HOME\.ssh\oracle_pingboard "ubuntu@<public-ip>:pingboard/backups/*.dump" .
```

(Oracle Object Storage, also in the free tier, is the automated option for later.)

### 12.2 Restore test (do it once now, and after big changes)

A backup you have never restored is a hope, not a backup. This restores the newest dump
into a **separate, temporary database** next to the real one, compares row counts, and
deletes it again. The live database is not touched.

```bash
latest=$(ls -1 backups/pingboard-*.dump | sort | tail -n 1); echo "testing $latest"

dc exec -T postgres createdb -U pingboard restore_test
dc exec -T postgres pg_restore -U pingboard -d restore_test --no-owner < "$latest"

for db in pingboard restore_test; do
  echo "$db: $(dc exec -T postgres psql -U pingboard -d $db -tAc \
    "select (select count(*) from users) || ' users, ' || (select count(*) from monitors) || ' monitors, ' || (select count(*) from drizzle.__drizzle_migrations) || ' migrations'")"
done

dc exec -T postgres dropdb -U pingboard restore_test
```

The two lines should match (the live one may be slightly ahead if users changed things
since the backup). If `pg_restore` printed errors or the numbers are far apart, the
backups are not good: find out why before you need them.

### 12.3 Restoring for real

Only when the live database is lost or broken:

```bash
dc stop api worker                                        # nothing writes meanwhile
dc exec -T postgres dropdb -U pingboard pingboard
dc exec -T postgres createdb -U pingboard pingboard
dc exec -T postgres pg_restore -U pingboard -d pingboard --no-owner < backups/<file>.dump
dc up -d                                                  # migrate, then api and worker
```

Webhook channels work again only with the same `ALERT_SECRET_KEY` as when the backup was
made.

## 13. Rotating ALERT_SECRET_KEY

Do this if the key may have leaked (e.g. `.env.production` was shared by mistake), or
yearly as hygiene. Every webhook URL and secret is stored as
`enc:v<version>:…`; the version says which key encrypted it.

1. Back up first: `./scripts/backup-db.sh`.
2. Generate a new key: `openssl rand -base64 32`.
3. In `.env.production`, if the current lines are:

   ```
   ALERT_SECRET_KEY=<old key>
   ALERT_SECRET_KEY_VERSION=1
   ALERT_SECRET_PREVIOUS_KEYS=
   ```

   change them to:

   ```
   ALERT_SECRET_KEY=<new key>
   ALERT_SECRET_KEY_VERSION=2
   ALERT_SECRET_PREVIOUS_KEYS=1:<old key>
   ```

4. `dc up -d`. The changed settings make compose run `migrate` again, which re-encrypts
   every webhook setting with key version 2; then api and worker restart with the new key.
   `dc logs migrate` shows `secretsEncrypted` with the number of channels updated.
5. Once that's done, remove the old key: `ALERT_SECRET_PREVIOUS_KEYS=` and `dc up -d`.
6. Update the key in your password manager. Backups made before the rotation need the
   old key: keep it alongside them until they have aged out (7 days).

Next time: version 3, `ALERT_SECRET_PREVIOUS_KEYS=2:<old key>`.

## 14. Troubleshooting

**The site times out in the browser.**
Almost always a firewall. Check both from section 4: the security list (TCP 80 and 443
from `0.0.0.0/0`) **and** the VM's iptables (`sudo iptables -L INPUT -n --line-numbers`,
ACCEPT lines before the REJECT). From your PC: `Test-NetConnection <public-ip> -Port 443`
(PowerShell) should say `TcpTestSucceeded : True`.

**Caddy can't get a certificate** (`dc logs caddy` shows `challenge failed`,
`no such host`, `timeout`).
Let's Encrypt must reach `http://<your-site>/.well-known/…` on port 80. Check that
`nslookup <your-site>` returns the VM's IP (section 6), that port 80 is open in both
firewalls, and that `SITE_ADDRESS` has no `https://` or trailing slash. After several
failures Let's Encrypt rate-limits you for an hour; fix the cause, wait, then
`dc restart caddy`.

**`migrate` exited with an error; api and worker don't start.**
`dc logs migrate`. "password authentication failed": `POSTGRES_PASSWORD` changed after
the database volume was created (Postgres only reads it on first start). Put the old
password back, or change it inside Postgres
(`dc exec postgres psql -U pingboard -c "ALTER USER pingboard PASSWORD '<new>'"`).

**api restarts in a loop.**
`dc logs api`. "Invalid environment variables" lists exactly which setting is wrong or
missing (e.g. `ALERT_SECRET_KEY: must be 32 bytes encoded as base64`, `METRICS_TOKEN:
must be set in production`).

**`502 Bad Gateway`.**
Caddy is up but the api or web container isn't. `dc ps`, then the logs of the unhealthy one.

**Live updates on the dashboard don't arrive.**
`dc logs worker` (are checks running?) and `dc logs api`. The proxy does not buffer the
event stream (`flush_interval -1`, no compression on `/api`); if you add your own proxy
or CDN in front, it must not buffer `text/event-stream` either.

**All checks fail with DNS errors.**
The worker reaches the internet through the `egress` network. Check
`dc exec worker node -e "require('dns').promises.lookup('example.com').then(console.log)"`.

**Emails don't arrive.**
Without `SMTP_HOST` they are only logged: `dc logs worker | grep 'SMTP not configured'`.
Oracle may block outbound port 25; use your mail provider's port 587 (STARTTLS) or 465.

**Disk full.**
`df -h`. Usually old Docker images: `docker image prune -af` (unused images only) and
`docker builder prune -f`. Check `backups/` too.

**The VM disappeared or was stopped by Oracle.**
Oracle may reclaim Always Free instances it considers idle for a long time; it announces
this by email first. A Pay As You Go account (section 2.3) is not subject to that.
Restore from your off-server backup copy.

## 15. Deployment checklist

From `docs/PLAN.md` (PR 12), for the first deploy and whenever settings change:

- [ ] `ALERT_SECRET_KEY`: 32 random bytes, base64 (`openssl rand -base64 32`), saved in a
      password manager. Required in production.
- [ ] `TRUST_PROXY=1`: the API is behind Caddy, so per-IP rate limits see the real
      client IP.
- [ ] `METRICS_TOKEN`: long and random (`openssl rand -hex 32`). Required in production.
      `/metrics` (API) and port `9464` (worker) are reachable only on the internal Docker
      networks, never through Caddy or from the host.
- [ ] `REGISTRATION_INVITE_CODE`: set (`openssl rand -hex 16`) unless open sign-up is
      intended. Without it the API logs a warning at startup.
- [ ] Demo data (optional): seeded with `ALLOW_DEMO_SEED=true` on the command only
      ([9.1](#91-demo-data-and-a-read-only-demo-account-optional)); never set in
      `.env.production`.
- [ ] `npm run db:migrate` runs **before** the new api and worker start: here the
      `migrate` service does this automatically on every `dc up`
      ([why](#why-the-migration-runs-before-the-new-version-starts)).
- [ ] `ALLOW_PRIVATE_TARGETS=false`.
- [ ] Ports 80 and 443 open in the Oracle security list **and** in iptables.
- [ ] Daily backup cron job in place, and one restore test done.

## Cost note

Everything here is within Oracle's Always Free tier as long as you stay within its limits
(check Oracle's current Always Free page; the main ones at the time of writing):

- Ampere A1 compute: up to 4 OCPUs and 24 GB memory in total.
- Block storage: up to 200 GB in total (boot volumes count).
- Outbound traffic: 10 TB per month, far beyond what an uptime monitor uses.

DuckDNS and Let's Encrypt are free. On a Pay As You Go account, creating anything that
isn't Always Free (a bigger shape, a load balancer beyond the free one, extra storage) is
billed, so set a budget alert.

## Follow-ups

- **Automatic deploys:** a GitHub Actions job that SSHes into the VM on every merge to
  `main` and runs `git pull && dc up -d --build`. Deliberately not added yet: do the
  first deploy by hand, so you know every step the automation will perform and can debug
  it when it fails.
- Prometheus and Grafana on the internal network to scrape `/metrics` (API) and
  `worker:9464`.
- Automated off-server backups to Oracle Object Storage.
