# Moonwave server

One small VPS runs everything the app needs from its own side:

| Part | Where | What |
|---|---|---|
| **Proxy** | `caddy/` | HTTPS forward proxy for SoundCloud only (site, API, audio, artwork, bot protection). Anything else is refused. Without the password it looks like an ordinary site. |
| **API** | `api/` | `/v1/*`: the track messenger (friend codes, no accounts), the theme workshop, a pseudonymous count of running apps (off unless the person turns it on). Node 24, SQLite, no packages. |

Caddy takes the certificate from Let's Encrypt itself and renews it (no e-mail needed: Let's Encrypt no longer sends expiry notices).

## What it stores

- **Messenger:** a random friend code, the name the user typed, friendships, and the tracks sent (SoundCloud id, title, artist, cover and page links). "Listening now" only when the user turns it on, and only the current track. Deleting the profile in the app (`DELETE /v1/me`) removes all of it.
- **Workshop:** published themes — name, description, the appearance knobs, optional CSS (colours, gradients, the app's own fonts, corners and shadows only — nothing that places, sizes or hides an element, no `url()`, `@import` or scripts; checked here and again in the app), an optional background image or video (up to 25 MB, type checked by its bytes) and a preview image. Three reports hide a theme until a moderator looks.
- **Counter:** only while the person keeps it on (Settings → Messenger; a new install starts with it off). Once a day
  per install — a random install id and the app version. No IP, no account, nothing else. Rows older than 35 days
  are deleted (the stats look back 30).
- **Listening:** only while the person keeps it on. A track id, no device secret, no account — "Listening on
  Moonwave" is written without asking anyone who listened. Kept for 7 days.

## Deploy

> **A server set up before the rename (as sc player) stays where it is — in `/opt/sc-player`.** Docker Compose names
> the project after its folder and the volumes after the project (`sc-player_api-data`, `sc-player_caddy-data`): the
> same files started from another folder are a new, empty server — no friends, messages or backups — and the old one
> still holds ports 80 and 443. Update it in place, as in [Updating](#updating). The folder below is for a new server.

On a fresh Ubuntu/Debian VPS (1 vCPU / 1 GB is plenty):

```bash
ssh -i ~/.ssh/moonwave-vps root@<ip>      # a key of your own (ssh-keygen -f ~/.ssh/moonwave-vps)
curl -fsSL https://get.docker.com | sh
ufw allow 22,80,443/tcp && ufw allow 443/udp && ufw --force enable
mkdir -p /opt/moonwave
```

From this folder on your PC:

```bash
scp -i ~/.ssh/moonwave-vps -r caddy api docker-compose.yml .env.example root@<ip>:/opt/moonwave/
```

On the server:

```bash
cd /opt/moonwave
cp .env.example .env && nano .env      # domain, proxy password and secret name, admin token
docker compose up -d --build
curl https://<domain>/v1/health         # {"ok":true}
```

**The domain.** Let's Encrypt needs a name, not a bare IP. Any domain works (an A record to the IP). Free and with no account: [sslip.io](https://sslip.io), whose names point at the IP written in them (`203-0-113-5.sslip.io`).

## Hooking up the app

The official Moonwave CI, test and release builds are intentionally produced without `proxy.local.json` or
`server.local.json`. Configure these ignored files only when building a custom app. Proxy credentials are compiled into
that custom binary and must be considered public; the app's `auto` mode may send SoundCloud traffic through that proxy
when a direct connection fails. The proxy server is restricted to SoundCloud traffic.

At build time, next to `package.json` (both files are in `.gitignore`):

- `server.local.json` — `{ "api": "https://<domain>" }`: turns on Inbox, Send to friends, the Workshop and the counter.
- `proxy.local.json` — `{ "host": "<domain>", "port": 443, "username": "<SCP_USER>", "password": "<SCP_PASS>", "secret": "<SCP_SECRET_HOST>" }`: the built-in proxy.

## Day to day

```bash
docker compose logs -f api                       # what the API is doing
curl https://<domain>/v1/stats                   # running apps today / week / month
```

Moderation (the token from `.env`):

```bash
curl -H "Authorization: Admin $ADMIN_TOKEN" https://<domain>/v1/admin/themes          # reported or hidden
curl -X POST -H "Authorization: Admin $ADMIN_TOKEN" https://<domain>/v1/admin/themes/<id>/keep   # fine, show again
curl -X POST -H "Authorization: Admin $ADMIN_TOKEN" https://<domain>/v1/admin/themes/<id>/hide
curl -X DELETE -H "Authorization: Admin $ADMIN_TOKEN" https://<domain>/v1/themes/<id>
```

Backup (the database and theme files live in the `api-data` volume; run it in the server's folder — the volume's name
starts with the folder's, `sc-player_api-data` or `moonwave_api-data`):

```bash
docker run --rm -v "$(basename "$PWD")_api-data":/d -v "$PWD":/b alpine tar czf /b/api-data-$(date +%F).tgz -C /d .
```

## Updating

From this folder on your PC, into the folder the server already runs from (`/opt/sc-player` for a server set up
before the rename, `/opt/moonwave` for a new one; the key is whichever you made, e.g. `~/.ssh/sc-player-vps`). Only the
code is copied — `.env` and the data volumes are left alone:

```bash
scp -i ~/.ssh/<key> -r caddy api docker-compose.yml root@<ip>:/opt/<folder>/
```

On the server, a backup first (the command above), then:

```bash
cd /opt/<folder>
docker compose up -d --build
curl https://<domain>/v1/health                  # {"ok":true}
```

## Developing

```bash
cd api
DATA_DIR=./data-dev ADMIN_TOKEN=dev-admin-token-0123456789 node src/main.ts   # TRUST_PROXY is off unless set
ADMIN_TOKEN=dev-admin-token-0123456789 node test/smoke.ts     # the whole API end to end
```

**`TRUST_PROXY`.** The rate limits are counted per client address, and the address comes from `X-Forwarded-For` only
when `TRUST_PROXY=1`. It is off by default — behind a proxy that is not Caddy, a client could otherwise pick its own
bucket and every limit would be pointless. `docker-compose.yml` sets it to `1` for the Caddy in front; when you run
the API directly, leave it unset (or `0`) and send requests to it without a proxy. With a proxy in front on your own,
set `1` and make sure nothing can reach the API's port without going through it.

## API

All JSON. A device registers once and keeps its secret; requests carry `Authorization: Bearer <secret>`.

| | |
|---|---|
| `POST /v1/register` `{name}` | → `{code, secret, name}` |
| `GET/PUT/DELETE /v1/me` | profile: `{name, shareNow}`; DELETE forgets everything |
| `PUT /v1/me/now` `{track\|null}` | what is playing (kept only with shareNow) |
| `GET /v1/friends`, `POST /v1/friends` `{code}` | list; add by code (a request, or friends at once if they asked first) |
| `POST /v1/friends/:code/accept`, `DELETE /v1/friends/:code` | accept; decline / cancel / unfriend |
| `POST /v1/send` `{to: [codes], track}` | send a track to friends |
| `GET /v1/updates?since=<msgId>&v=<friendsV>` | new tracks, unread per friend, states, friends' "now", the list when it changed |
| `GET /v1/chat/:code?before=<id>`, `POST /v1/chat/:code/seen` | the conversation with one friend; mark read |
| `POST /v1/messages/:id/state` `{state}` | heard / liked / queued (the recipient) |
| `POST /v1/ping` `{install, version}`, `GET /v1/stats` | the counter |
| `GET /v1/themes?sort=new\|top&page=&q=&mine=1` | workshop list |
| `POST /v1/themes` `{name, description, look, css}` | a new theme (hidden until it has a preview) |
| `PUT /v1/themes/:id/background`, `PUT /v1/themes/:id/preview` | raw file bodies |
| `GET /v1/themes/:id`, `…/background`, `…/preview` | a theme and its files |
| `POST /v1/themes/:id/like\|install\|report`, `DELETE /v1/themes/:id` | |

### Storage limits

Each device can keep up to 30 themes. Theme files (including orphaned files) share a 1 GiB quota, and encrypted
backup payloads share a separate 1 GiB quota. Uploads over a quota return HTTP 507; theme replacement requires room for
both the old and new file until the replacement is saved. Existing data is not deleted when limits are reached.
These are application-level limits, not filesystem reservations: SQLite, its WAL, other data and temporary files use
additional space, and multiple API processes must not write the same data directory. Operators should also enforce a
filesystem/container volume quota, monitor free space and arrange backups/cleanup.

New backup slots use a SHA-256 proof-of-work challenge; existing backups remain readable and writable with their transfer
key/write token and do not require proof. The 1 GiB quota reserves 15% for growth of existing copies; new slots also
have a 20,000-slot ceiling and rolling global limits (200/hour, 1,000/day, 128 MiB/day). Proof challenges expire in ten
minutes and are bound to the backup ID. IP and optional device limits are supplementary friction only: IP limits can
penalize NAT users, device registration is free, and neither blocks a distributed attacker. Global budgets can still
be exhausted deliberately, so they limit impact rather than eliminate denial of service.

`BACKUP_CREATE_MODE=compat` (default) accepts old clients in a separate, tighter legacy budget (2 new slots/day/IP,
50/day and 16 MiB/day globally). Deploy the server first in compat mode, then release clients. After adoption, set
`BACKUP_CREATE_MODE=enforce`; missing proof then returns HTTP 428 for new slots only. Set a persistent random
`BACKUP_SERVER_SECRET` and keep it unchanged across restarts: otherwise outstanding challenges expire on restart.
Existing backup IDs, transfer keys, write tokens, and SCB1 AES-GCM payloads are unchanged. SQLite schema additions are
created at startup; no backup-table rewrite is required. Keep server replicas on the same SQLite-backed storage only
if the existing single-writer deployment constraint is respected.

The listening endpoint uses hourly anonymous track counters, at most 100,000 distinct track/hour buckets. It includes
the partially overlapping first hour, so counts may overestimate the last 24 hours by up to one hour. When the limit
is reached, existing buckets continue counting but new buckets are not recorded until cleanup frees space. Earlier
individual events from development builds are discarded on migration.

Unpublished workshop drafts inactive for 48 hours are removed hourly, together with their referenced files. The row
is claimed before removing files; failed removals are recorded and retried later, including after a restart. A retry
can still create a duplicate if publication succeeded but its response was lost.

Ordered now-playing updates require the new server and client together. New clients acquire server-issued generations
and sequences. Legacy clients can still send unversioned updates, but ordering cannot be guaranteed when a legacy and
new client use the same device secret; a legacy update invalidates the new client's session, which it then renews.
