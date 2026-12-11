# Going live for the pilot branch

Progoti runs as one Render web service with a Neon PostgreSQL database. Both have free plans. The address is `https://<name>.onrender.com`; HTTPS comes with it, so a domain of your own is optional (section 6).

Work through the sections in order. Sections 1–5 take about an hour; section 7 is a morning with the field officers.

---

## 1. Render settings

Open the service on [dashboard.render.com](https://dashboard.render.com).

**Settings → Build & Deploy**

| Setting | Value |
|---|---|
| Build command | `npm ci --include=dev && npm run build` (the build tools are dev dependencies, which `npm ci` skips when `NODE_ENV=production`) |
| Start command | `npm start` |
| Health check path | `/api/ready` |
| Auto-Deploy | **On Commit**. Without it, pushes to `main` don't reach the live site: use **Manual Deploy → Deploy latest commit**. |

**Environment**

| Variable | Value | Why |
|---|---|---|
| `NODE_ENV` | `production` | Production security settings. |
| `DATABASE_URL` | Neon connection string, **pooled** (host contains `-pooler`), ending `?sslmode=require` | The database. |
| `DEMO_MODE` | `false` (or leave it out) | **Never `true`**: demo mode publishes the demo passwords. |
| `TRUST_PROXY` | the number found in section 2 | So each user is counted by their own address. |
| `SETUP_TOKEN` | delete it once the first-time setup is done | Only used by the setup page. |

After changing a variable, Render restarts the service.

**Check:** `https://<name>.onrender.com/api/public/config` shows `{"demoMode":false,"needsSetup":false}`.

## 2. Set `TRUST_PROXY`

Render sends every request through its own proxies. Without `TRUST_PROXY`, the server sees the proxy's address instead of the user's. All staff then share one sign-in limit, so one person mistyping a password locks out the whole branch for 15 minutes.

1. On a phone or computer, open `https://<name>.onrender.com/api/public/client-ip`. It shows `ip`, the address the server uses, and `forwardedFor`, the chain of addresses the proxies passed on.
2. Find your own public address, for example by searching "what is my IP" in Google.
3. Set `TRUST_PROXY` to `1`, wait for the restart, and open the page again. If `ip` is now your own address, you're done. If not, try `2`, then `3`.
4. Use the **smallest** number that shows your own address. A larger number would let anyone choose the address they appear to come from.

## 3. Free plan: the server falls asleep

A free Render service sleeps after 15 minutes without visitors, and the next visitor waits 30–60 seconds while it starts. A field officer at a meeting may think the app is broken. Choose one:

- **Keep it awake during working hours (free).** On GitHub, go to **Settings → Secrets and variables → Actions → Variables → New repository variable**. Name: `KEEPALIVE_URL`. Value: `https://<name>.onrender.com`. The **Keep awake** workflow then pings the app every 10 minutes from 07:00 to 22:00 Dhaka time. That uses about 450 of the free plan's 750 hours a month. GitHub sometimes runs late, so an occasional slow start can still happen.
- **Render Starter plan (about US$7 a month).** It never sleeps. This is the better choice once the branch depends on the app every day.

Neon's free database also pauses when idle, but it wakes in under a second.

Collection sheets are safe either way: if the server doesn't answer within 45 seconds, the sheet is kept on the phone and sent again automatically.

## 4. Turn on the nightly backup

Follow [BACKUP.md](BACKUP.md) sections 1 and 3: add the `BACKUP_DATABASE_URL` and `BACKUP_PASSPHRASE` secrets, run the backup once by hand, then do the restore drill. Use Neon's **direct** connection string here, not the pooled one.

## 5. First-time setup and data

1. Open the app and complete the setup page (organization, first branch with its **opening cash**, admin). Then delete `SETUP_TOKEN` (section 1).
2. As admin, in **Samities & Org** [সমিতি ও শাখা]: add the loan products, check the loan approval limit, and add the samities.
3. In **Staff** [কর্মী], create the branch manager, field officers and accountant. Give each person their temporary password privately.
4. Move the paper records in: [USER_GUIDE.md](USER_GUIDE.md) section 2.5.

## 6. A domain of your own (optional)

Not needed for the pilot. Later, in Render, go to **Settings → Custom Domains** and add, for example, `app.your-ngo.org`. At your domain registrar, add the CNAME record Render shows. Render issues the HTTPS certificate itself.

## 7. Test on the field officers' own phones

Do this with each field officer, on their phone, before the first real meeting. Use a test samity and test member, and reverse the test entries afterwards (or do it before the paper records are moved in).

| # | What to do | What should happen |
|---|---|---|
| 1 | Open the address in **Chrome**. Chrome menu (⋮) → **Add to Home screen**. | A Progoti icon appears on the home screen. |
| 2 | Sign in, change the temporary password. | The dashboard appears. Bangla text is clear, not boxes. |
| 3 | ☰ → **আদায় শিট**, choose the samity and today's date. | The members and today's amounts appear. |
| 4 | Turn on **aeroplane mode**. Close Chrome completely, then open Progoti from the home-screen icon. | The app opens. **আদায় শিট** shows the sheet with an **অফলাইন** badge. |
| 5 | Enter an amount and press **অফলাইনে সংরক্ষণ**. | "অফলাইনে সংরক্ষিত" appears. |
| 6 | Turn aeroplane mode off. Wait up to a minute (or press **এখন পাঠান**). | "অফলাইন শিট জমা হয়েছে" appears. The entry is in **হিসাব লেজার**, **once**. |
| 7 | Walk to a spot with one bar of signal and post a small sheet. | It posts, or after at most 45 seconds it is kept offline and goes later. Never twice. |
| 8 | Open a receipt, press **প্রিন্ট / PDF**, save as PDF, share it on WhatsApp. | The PDF opens on another phone and is readable. |
| 9 | Open **নির্দেশিকা**. | The Bangla guide opens. |

Write down for each phone: its model and Android version, and anything that was slow or confusing. That is the first entry in the pilot feedback list ([TODO.md](TODO.md) section 2).

**Already checked in a simulated phone** (412-pixel Chrome screen with slowed network): the app opens with no network once it has been opened online; a sheet saved offline goes by itself when the signal returns; when the server records a sheet but the reply is lost, the retry does **not** record it twice. On a narrow phone the amount columns of the collection sheet need a sideways scroll: ask the field officers whether that is a problem.
