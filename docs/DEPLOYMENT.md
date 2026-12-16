# Deployment

One Node process serves the web app and `/api` on one port. It runs under pm2 behind nginx, with PostgreSQL for all data, drawings included. There is no upload folder to mount or back up.

> **The app has no login.** Anyone who can reach it can see, edit and delete every project. Keep it on `127.0.0.1` and restrict access in nginx (step 5).

## What the server needs

- Node 22.18 or newer (it runs the TypeScript directly)
- pnpm 9 and pm2
- nginx with a TLS certificate
- PostgreSQL 16 or newer, on the same server or managed

## First deployment

### 1. Create the database

As a PostgreSQL admin:

```sql
CREATE ROLE boq LOGIN PASSWORD '<password>';
CREATE DATABASE boq OWNER boq;
```

Owning the database gives the role the right to create tables. The app creates them on first start and adds the sample rate library.

### 2. Get the code and build

```bash
git clone https://github.com/pallavisoam-nm/nm-boq-generator.git boq-generator
cd boq-generator
pnpm install --frozen-lockfile --prod=false     # the build needs the dev dependencies
pnpm build
```

### 3. Create `.env`

In the project folder, then `chmod 600 .env`:

```bash
DATABASE_URL=postgresql://boq:<password>@127.0.0.1:5432/boq
PORT=3791
HOST=127.0.0.1
```

| Variable | Default | |
|---|---|---|
| `DATABASE_URL` | none, **required** | Percent-encode special characters in the password (`@` is `%40`). If a managed database requires TLS, add `?sslmode=verify-full` |
| `PORT` | 3791 | |
| `HOST` | 127.0.0.1 | Use `0.0.0.0` only in a container, or when the proxy is on another machine |
| `PG_POOL_MAX` | 10 | Database connections per process |
| `ODA_CONVERTER` | unset | Path to ODA File Converter, to read DWG with it instead of the built-in reader |

Do not set `TEST_DATABASE_URL` on a server. The tests wipe the database it points to.

### 4. Start it

From the project folder:

```bash
pm2 start ecosystem.config.cjs
curl -s http://127.0.0.1:3791/api/libraries     # lists "Sample library"
pm2 save
pm2 startup                                     # once per server; run the command it prints
```

`pm2 save` replaces the saved process list. On a shared server, check in `pm2 ls` that the other apps are online first.

### 5. Put nginx in front

Set up a password file, or use `allow`/`deny` with the office or VPN addresses instead:

```bash
sudo apt install apache2-utils
sudo htpasswd -c /etc/nginx/boq.htpasswd <username>     # drop -c when adding more people
```

```nginx
server {
  listen 443 ssl;
  server_name <host>;
  ssl_certificate     /etc/letsencrypt/live/<host>/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/<host>/privkey.pem;

  auth_basic           "BOQ Generator";
  auth_basic_user_file /etc/nginx/boq.htpasswd;

  client_max_body_size 60m;        # the app accepts drawings up to 60 MB
  proxy_read_timeout   120s;       # large drawings are read during the upload

  location / {
    proxy_pass http://127.0.0.1:3791;
    include proxy_params;
  }
}
server { listen 80; server_name <host>; return 301 https://$host$request_uri; }
```

```bash
sudo nginx -t && sudo systemctl reload nginx
```

### 6. Check it

- [ ] `curl -s -o /dev/null -w '%{http_code}\n' https://<host>/api/projects` prints `401`, so the password is enforced.
- [ ] `http://<server-ip>:3791` does not answer from another machine.
- [ ] In the browser: create a project, upload the sample house from the Drawings page, and export the Excel file.
- [ ] Upload a real DWG.
- [ ] Import the rate library you bid on. The sample rates are illustrative, not DSR.

## Deploying an update

```bash
pg_dump -Fc "<DATABASE_URL>" -f boq-before-update.dump
git pull
pnpm install --frozen-lockfile --prod=false
pnpm build
pm2 restart boq-generator
curl -s http://127.0.0.1:3791/api/libraries
```

Database changes are applied on start, so there is no separate migration command. Expect a few seconds of downtime. After changing only `.env`, `pm2 restart boq-generator` is enough.

**Rollback:** `git checkout <previous commit>`, then install, build and restart as above. This does not undo database changes. If the update made any, also restore the dump taken before it, which loses anything entered since.

## Backups

Run `pg_dump -Fc` nightly and keep the dumps off the server. The database is the only thing to back up, apart from `.env`.

To restore, use a new, empty database owned by `boq`, then point `DATABASE_URL` at it and restart:

```bash
createdb -O boq boq_restored                    # as a PostgreSQL admin
pg_restore --no-owner --role=boq -d boq_restored boq.dump
```

## Troubleshooting

Start with `pm2 logs boq-generator --lines 100`.

| Symptom | Cause |
|---|---|
| `DATABASE_URL is not set` | `.env` is missing, or pm2 was started from another folder. Run `pm2 delete boq-generator`, then `pm2 start` from the project folder |
| `ECONNREFUSED` or `password authentication failed`, and pm2 keeps restarting | PostgreSQL is down, or `DATABASE_URL` is wrong. If pm2 shows `errored`, run `pm2 restart boq-generator` once it is fixed |
| `permission denied for schema public` | The role does not own the database. Run `ALTER DATABASE boq OWNER TO boq;` |
| Changing `.env` has no effect | The same variable is set in the shell or in `ecosystem.config.cjs`, and that wins over `.env` |
| `/api` works but the site shows "Cannot GET /" | `dist/` did not exist at start. Run `pnpm build`, then restart |
| 413 on upload | `client_max_body_size` in nginx is too small, or the drawing is over 60 MB |
| 502 from nginx | The app is not running, or `PORT` and `proxy_pass` differ |
| `pnpm build` says `vite: command not found` | Dev dependencies were skipped. Install with `--prod=false` |
