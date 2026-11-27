# Art of Matcha — Secure Staff Reservation Dashboard & Cloudflare Access Setup Guide

This guide covers the architecture, least-privilege role permissions, Cloudflare Access setup, employee onboarding/revocation, and audit trail for the protected **`/staff`** reservation dashboard.

---

## 1. Security Architecture

- **Edge + Origin Defense-in-Depth (Cloudflare Access Zero Trust):**
  - Cloudflare Access Free tier supports **up to 50 employees at $0/month** with individual Google Workspace or One-Time Email PIN (OTP) sign-in.
  - Cloudflare Access protects both `/staff` and `/api/staff/*` at the edge and attaches an RS256-signed JWT in `Cf-Access-Jwt-Assertion` (and `CF_Authorization` cookie).
  - Our Cloudflare Worker (`worker/staff/auth.ts`) **never trusts headers blindly**: every `/api/staff/*` request cryptographically verifies the RS256 JWT signature against `https://<CF_ACCESS_TEAM_DOMAIN>/cdn-cgi/access/certs` (Web Crypto `RSASSA-PKCS1-v1_5` + SHA-256), plus exact `alg === "RS256"`, `iss`, `aud`, `exp`, `nbf`, and `email`.
- **Zero Secrets in Frontend JavaScript:** `STAFF_API_TOKEN` and all backend secrets never appear in React, Vite bundles, or browser `localStorage`/`sessionStorage`.
- **Guest Privacy on Host Stand Screens:** Guest emails and phone numbers are masked by default (`a***@example.com`, `•••-•••-0123`) with a per-row **Show Contact** toggle so walk-by customers cannot read other guests' PII.
- **Persistent SQLite Audit Trail:** Every status change, blocked/unblocked date, table/hours update, and data export writes an atomic row to `reservation_audit_log` inside `ReservationLedgerDO` recording timestamp, employee email, role, action, target reference, and summary.

---

## 2. Least-Privilege Role Permissions

| Capability | Host (`STAFF_HOST_EMAILS`) | Owner (`STAFF_OWNER_EMAILS`) | Unlisted / Revoked User |
|---|---|---|---|
| View `/api/staff/me` & daily bookings by date/location | Allowed | Allowed | **Denied (`403`)** |
| View table inventory & live availability | Allowed (read-only) | Allowed | **Denied (`403`)** |
| Mark guests `Seated`, `Completed`, `No-Show`, `Cancelled`, `Confirmed` | Allowed (audit-logged) | Allowed (audit-logged) | **Denied (`403`)** |
| Block / unblock reservation dates | **Denied (`403`)** | Allowed (audit-logged) | **Denied (`403`)** |
| Edit table inventory / capacities / weekly hours | **Denied (`403`)** | Allowed (audit-logged) | **Denied (`403`)** |
| Export guest reservation backups (JSON / CSV) | **Denied (`403`)** | Allowed (audit-logged) | **Denied (`403`)** |
| View persistent staff Audit Log | **Denied (`403`)** | Allowed | **Denied (`403`)** |

---

## 3. Café Owner Setup Instructions (Cloudflare Access)

> **Do not create real employee accounts until the café owner approves the exact employee list.**

### Step 1 — Create the Cloudflare Access Application (Once)
1. Sign in to **Cloudflare Zero Trust Dashboard** (`one.dash.cloudflare.com`) on the client's Cloudflare account.
2. Note your **Team Domain** under **Settings → Custom Pages / General** (e.g. `artofmatcha.cloudflareaccess.com`).
3. Under **Settings → Authentication → Login methods**, enable **One-time PIN** (works with any email address, zero extra cost) and/or **Google Workspace**.
4. Go to **Access → Applications → Add an application → Self-hosted**:
   - **Application name:** `Art of Matcha Staff Dashboard`
   - **Session duration:** `12 hours` (matches a café shift)
   - **Application domain:** your production domain (e.g. `your-cafe-domain.example`) with two protected paths:
     - `/staff`
     - `/api/staff/*`
5. Add an **Access Policy** (`Allow`):
   - Include **Emails** for approved Owner and Host employees.
6. Save the application and copy its **Application Audience (AUD) Tag**.

### Step 2 — Configure Production Worker Environment
Set these values on the production Worker (`art-of-matcha`):
- `CF_ACCESS_TEAM_DOMAIN` = `<your-team>.cloudflareaccess.com`
- `CF_ACCESS_AUD` = `<copied AUD tag>`
- `STAFF_OWNER_EMAILS` = `owner@your-cafe-domain.example` (comma-separated if multiple owners)
- `STAFF_HOST_EMAILS` = `host1@your-cafe-domain.example,host2@your-cafe-domain.example`

Using Wrangler secrets for email lists / AUD (recommended so employee emails aren't committed to git):
```bash
npx wrangler secret put CF_ACCESS_TEAM_DOMAIN --env production
npx wrangler secret put CF_ACCESS_AUD --env production
npx wrangler secret put STAFF_OWNER_EMAILS --env production
npx wrangler secret put STAFF_HOST_EMAILS --env production
```

---

## 4. Inviting & Revoking Staff Members

### Inviting a New Host or Manager
1. In **Cloudflare Zero Trust → Access → Applications → Art of Matcha Staff Dashboard → Policies**, add the new employee's email address to the `Allow` policy.
2. Add their email to `STAFF_HOST_EMAILS` (or `STAFF_OWNER_EMAILS` for a co-owner) via `wrangler secret put` (or Cloudflare Dashboard → Workers → Settings → Variables & Secrets).
3. Send the employee `https://<your-domain>/staff`. They sign in with their own email + one-time PIN (or Google Workspace) — no shared password is ever used.

### Revoking a Departing Employee (Immediate 2-Step Revocation)
1. **Remove their email from `STAFF_HOST_EMAILS` / `STAFF_OWNER_EMAILS`** in Cloudflare Workers Secrets. Even if they still hold an active Cloudflare Access cookie, our Worker immediately rejects every request with `403 staff_role_denied`!
2. **Remove their email from the Cloudflare Access `Allow` policy** and click **Revoke existing tokens** under **Zero Trust → Access → Users** to terminate their edge session immediately.

---

## 5. Verification Boundary: Local Testing vs. Live Cloudflare Access

| Scope | What Was Verified | What Still Requires Live Cloudflare Account Setup |
|---|---|---|
| **Automated Cryptographic Unit Tests (`tests/worker/staffAuthAndDashboard.test.ts`)** | Real 2048-bit RSA (`RS256`) keypair signing & verification via Web Crypto, JWKS key matching, tampered signatures, payload-swap tampering, wrong `iss`, wrong `aud`, expired `exp`, `alg: "none"` rejection, unlisted/revoked user `403`, Host vs. Owner RBAC on real SQLite DO, SQLite audit logging, and production lockdown (`404`) of dev preview endpoints. | Live edge redirect from Cloudflare Access login UI (`one.dash.cloudflare.com`) on the client's production domain. |
| **Live Local Workerd Check (`npm run staff:check` via `.wrangler/checks/staff-check.ps1`)** | Built `/staff` SPA route serving with preserved CSS bundle, real SQLite Durable Object booking + Host `seated → completed` + Host `403` denials + Owner blocked-dates + persistent SQLite audit log via HttpOnly local dev preview cookies. | End-to-end sign-in test with a real owner email OTP / Google login once Cloudflare Access is configured on the client's Cloudflare account. |
