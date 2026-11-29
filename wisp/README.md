# Unboxed's Wisp relay

Browsers can't open raw network connections, so the machine in the page has
no internet of its own. unkernel sends the guest's connections over one
WebSocket using the [Wisp](https://github.com/MercuryWorkshop/wisp-protocol)
protocol, and this server (built on
[wisp-js](https://github.com/MercuryWorkshop/wisp-client-js)) opens the real
ones.

It is not an open proxy:

- **Hosts:** only those in `HOSTS` in `server.mjs` (Alpine, PyPI, npm,
  GitHub, `pokeapi.co`), plus any in `EXTRA_HOSTS`. Everything else is refused.
- **Ports:** 80 and 443 only. No UDP, no IP addresses, no private or loopback
  addresses.
- **Pages:** only those in `ALLOW_ORIGINS` may connect (the browser sends the
  page's origin).
- **Limits:** 4 WebSockets per visitor IP, 32 connections per WebSocket.

The guest does its own TLS, so the relay sees which host and port each
connection goes to, not what's sent. Every byte passes through the droplet,
so its traffic allowance is the cost to watch.

Alpine packages don't need the relay: the page gets the ones its mirror lacks
through the release proxy (`worker/`).

## Run it locally

```sh
cd wisp && npm ci
ALLOW_ORIGINS=http://localhost:8080 node server.mjs
```

Then open `http://localhost:8080/unboxed/?wisp=ws%3A%2F%2F127.0.0.1%3A5001%2F`.

## Put it on the droplet

These assume Ubuntu or Debian with Node 18 or later and Caddy installed (see
[Caddy's install guide](https://caddyserver.com/docs/install)).

1. Point `wisp.liambeckman.com` at the droplet with a DNS A record.
2. Copy this folder over, from the repo:

   ```sh
   scp -r wisp/server.mjs wisp/package.json wisp/package-lock.json wisp/unboxed-wisp.service wisp/Caddyfile root@DROPLET:/tmp/
   ```

3. On the droplet:

   ```sh
   sudo useradd --system --home /opt/unboxed-wisp --shell /usr/sbin/nologin unboxed-wisp
   sudo mkdir -p /opt/unboxed-wisp
   sudo cp /tmp/server.mjs /tmp/package.json /tmp/package-lock.json /opt/unboxed-wisp/
   cd /opt/unboxed-wisp && sudo npm ci --omit=dev
   sudo cp /tmp/unboxed-wisp.service /etc/systemd/system/
   sudo systemctl daemon-reload && sudo systemctl enable --now unboxed-wisp
   sudo sh -c 'cat /tmp/Caddyfile >> /etc/caddy/Caddyfile' && sudo systemctl reload caddy
   ```

4. Check it: `curl https://wisp.liambeckman.com/` lists the allowed hosts.
5. Set `WISP_DEPLOYED` in `public/unboxed/app.js` to `wss://wisp.liambeckman.com/`
   and deploy the site. Visitors can still turn it off with `?wisp=off`.

To allow another host, add it to `HOSTS` (or `EXTRA_HOSTS` in the unit file)
and `sudo systemctl restart unboxed-wisp`. Logs: `journalctl -u unboxed-wisp`.
