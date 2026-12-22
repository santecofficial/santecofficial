# Santec — Private Operations Workspace

A zero-dependency, private enterprise ticketing, assignment, and document management workspace built with **Node.js 22+**, **Vanilla HTML/CSS/JS (PWA)**, and **Server-Sent Events (SSE)** for real-time synchronization.

> **Important:** Keep this GitHub repository **Private**. Runtime records, uploaded documents, backups, and credentials are excluded via `.gitignore`.

## Key Features

- **3-Tier Role-Based Access Control**
  - **Super Admin:** Full workspace administration, creates/manages **Admin** and **User** accounts, controls backups and server storage.
  - **Admin:** Manages companies, tickets, documents, reviews, contacts, expiries, reports, audit logs, and **User** accounts (cannot modify Super Admin, other Admins, or backups).
  - **User:** Strictly scoped to assigned/raised tickets and explicitly granted permissions. Internal history, pre-assignment comments, planning fields, and admin pages are stripped server-side.
- **Enforced Ticket Workflow**
  - `Open → Assigned → In progress → Waiting for response → In review → Correction required → Closed`
  - Tickets cannot enter active stages without an assignee; unassigning resets active tickets to `Open`.
  - Assigned users can start work, pause, update checklist items, post comments, and submit to `In review`. Only Admin/Super Admin (or `review` permission) can close or return tickets.
- **Real-Time Multi-Device Sync**
  - Centralized server storage with live **Server-Sent Events** (`/api/events`) and 20s fallback polling. Open forms are protected from background refreshes.
- **Compact Enterprise UI & Private PWA**
  - Monochrome SVG icons, compact Task Board (latest item per stage + `View all` modal), collapsible ticket history, unread reply tracking, and installable mobile/desktop PWA (no public app store listing required).
- **Security Hardening**
  - Mandatory login, `scrypt` + `timingSafeEqual` password hashing, `HttpOnly` + `SameSite=Strict` cookies (`Secure` on HTTPS), rate-limited login, strict `Content-Security-Policy` (no inline scripts), `Permissions-Policy`, `X-Robots-Tag: noindex, nofollow, noarchive`, and `/robots.txt`.

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | HTML5, CSS3, Vanilla JavaScript (ES6+), inline SVG, PWA |
| Backend | Node.js 22+ built-in `http`, `fs`, `path`, `crypto` (zero npm packages) |
| Real-Time | Server-Sent Events (`/api/events`) + fallback polling |
| Storage | Atomic JSON storage (`records.json`) + disk file storage + 24h backups |

## Deploy on Render (Recommended for Company Use)

This repository includes a [`render.yaml`](render.yaml) Blueprint.

1. Keep this GitHub repository **Private**.
2. Sign in to [Render](https://render.com) → **New → Blueprint** (or **New → Web Service**) and select this repository.
3. Configure the service:
   - **Runtime:** `Node`
   - **Build Command:** *(leave empty)*
   - **Start Command:** `npm start`
   - **Health Check Path:** `/healthz`
   - **Persistent Disk:** Mount `/var/data` (required so records & uploads persist across restarts/redeploys).
4. Set Environment Variables in the Render dashboard (**never commit secrets to Git**):

| Variable | Example / Purpose |
|---|---|
| `WORKDESK_STORAGE` | `/var/data` |
| `SANTEC_BACKUP` | `/var/data/backups` |
| `SANTEC_ADMIN_NAME` | Full name for initial Super Admin |
| `SANTEC_ADMIN_USER` | Username (3–40 chars: letters, numbers, `.`, `_`, `-`) |
| `SANTEC_ADMIN_PASSWORD` | Strong password (12–128 characters) |
| `SANTEC_PUBLIC_URL` | Optional custom HTTPS origin (Render auto-provides `RENDER_EXTERNAL_URL`) |

5. Once deployed, open the HTTPS URL and sign in with the bootstrapped **Super Admin** credentials.
6. Remove `SANTEC_ADMIN_PASSWORD` from the Render dashboard after confirming login, and change the password inside **Account** if needed.

## Install as a Private App (Android, iOS, Desktop)

- **Android Chrome:** Open the HTTPS URL → menu **⋮** → **Install app** / **Add to Home screen**.
- **iPhone Safari:** Open the HTTPS URL → **Share** → **Add to Home Screen**.
- **Windows / Mac (Chrome or Edge):** Open the HTTPS URL → click the **Install** icon in the address bar.
- **Optional private Android `.apk`:** After deploying on HTTPS, wrap the live URL using [PWABuilder](https://www.pwabuilder.com) (Android package) for direct sideload distribution without Play Store.

## Running Locally

```bash
npm start
```

Open `http://127.0.0.1:4173`. On Windows, you can also use:
- `START-SANTEC.bat` — local host mode (`127.0.0.1:4173`)
- `START-LAN-TEST.bat` — private office Wi-Fi testing (`0.0.0.0:4173`)
- `START-REMOTE.bat` — loopback mode behind an HTTPS tunnel / reverse proxy

## Backups

- **Manual:** Super Admin → **Storage & Security → Create backup now**
- **Automatic:** Every 24 hours of continuous uptime under `SANTEC_BACKUP` (or sibling `data-backups/`).
