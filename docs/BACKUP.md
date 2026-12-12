# Daily backup and restore

Every night at 23:30 (Dhaka time), GitHub makes a copy of the live database. Each copy is:

- **encrypted** with your passphrase (AES-256), so nobody can open it without the passphrase;
- **tested**: GitHub restores it into a scratch database and checks that the books balance. A backup that can't be restored fails the run, and GitHub emails you;
- **kept for 30 days** on GitHub, away from the app server and the database host.

You need: the app's GitHub repository, the live database's connection string, and about 15 minutes.

The scripts are [scripts/backup.sh](../scripts/backup.sh), [scripts/restore.sh](../scripts/restore.sh) and [scripts/verify-backup.sql](../scripts/verify-backup.sql). The nightly job is [.github/workflows/backup.yml](../.github/workflows/backup.yml).

---

## 1. Turn on the nightly backup (once)

1. **Make a passphrase.** Use at least 5 random words, for example `river-mango-cotton-seven-lantern-blue`.
   - Write it on paper and keep it in the office safe. Store it in a password manager too.
   - **Without the passphrase, no backup can ever be opened.** Nobody can recover it for you.
   - The repository is public, so anyone signed in to GitHub can download the encrypted files. The passphrase is what protects members' data.
2. **Get the database connection string.**
   - In Neon, open the project and click **Connect**.
   - Turn **Connection pooling off**, so the host name has no `-pooler`, and copy the string. Backups need this direct connection.
3. **Add two secrets on GitHub.** Go to the repository, then **Settings → Secrets and variables → Actions → New repository secret**:

   | Name | Value |
   |---|---|
   | `BACKUP_DATABASE_URL` | the direct connection string from step 2 |
   | `BACKUP_PASSPHRASE` | the passphrase from step 1 |

4. **Check the Postgres version.** The job assumes Postgres 17.
   - If your Neon project uses another version, go to the **Variables** tab on the same page.
   - Add a repository variable `PG_MAJOR` with that version number, for example `18`.
5. **Run it once now.** Open **Actions → Daily backup → Run workflow**. After about 2 minutes, it should show a green tick.
   - Open the run. The **Test restore** step shows how many members, loans and journal entries were restored. It ends with `backup check ok: books balance`.
   - The encrypted file appears under **Artifacts** at the bottom of the run.

From now on it runs every night by itself.

## 2. Check on it (once a week, 1 minute)

- Open **Actions → Daily backup**. The last seven runs should all have green ticks. A red cross means that night's backup failed, and GitHub also emails you about it. Open the run and read the red step.
- **Keep a copy offline once a month.** Download the latest backup from **Artifacts** and save it on an office computer or a USB drive.
  - GitHub keeps each backup for only 30 days, so this is your long-term copy.
  - The download is a `.zip` containing one `progoti-YYYY-MM-DD_HHMM.dump.gpg` file.
- In a public repository, GitHub switches scheduled jobs off after **60 days with no new commits**. It emails a warning first.
  - If that happens, open **Actions → Daily backup** and press **Enable workflow**.

## 3. Restore drill: practise once, before the pilot starts

Do this once while nothing is wrong. The real thing (section 4) then uses the same steps.

You need a computer with **Docker Desktop** and a copy of this repository. The commands below are for **PowerShell**, run inside the repository folder.

1. **Get a backup.** Download one from **Artifacts** (section 2). Unzip it into the repository folder.
   - Backup files there are ignored by git and are never committed.
2. **Make an empty database to restore into.** In Neon, open your project → **Databases → New database**, and name it `restore_test`.
   - Click **Connect**, choose the `restore_test` database, and copy its direct connection string.
3. **Run the restore.** Replace the three values in quotes:
   ```powershell
   $env:RESTORE_DATABASE_URL = "postgresql://...restore_test?sslmode=require"
   $env:BACKUP_PASSPHRASE    = "your passphrase"
   docker run --rm -v "${PWD}:/work" -w /work -e RESTORE_DATABASE_URL -e BACKUP_PASSPHRASE postgres:18 `
     bash -c "apt-get update -qq && apt-get install -y -qq gnupg >/dev/null && bash scripts/restore.sh progoti-2026-12-11_2330.dump.gpg"
   ```
   Use the image that matches your Postgres version (`postgres:18` here; `postgres:17` if Neon shows 17).
4. **Check the result.** It prints a table with the number of organizations, branches, members, loans, journal entries and the last posting date. It ends with:
   ```
   NOTICE:  backup check ok: books balance (… debit = … credit)
   restore ok: progoti-….dump.gpg
   ```
   Compare the counts with the live app: the members list, and the date of the last day you worked.
5. **Clean up.** In Neon, delete the `restore_test` database, because it uses your free storage. Delete the unzipped backup file from your computer, or move it to the office USB drive.
6. Write down the date of the drill and who did it.

If the restore stops with an error, nothing is half-restored: it runs as one transaction. Read the first error line. The usual causes are:

| Message | Fix |
|---|---|
| `decryption failed: Bad session key` | Wrong passphrase. |
| `restore refused: the target database already has … tables` | The database isn't empty. Make a new one. This check is there so a restore can never overwrite live data. |
| `unsupported version` / `server version mismatch` | Use the image for your Postgres version, for example `postgres:18`. |

## 4. Real restore: the live database is lost or damaged

1. **Stop new work.** Tell the branch to keep paper records until the app is back.
2. **Pick the backup.** Use the last good backup: last night's, from **Actions → Daily backup → Artifacts**.
   - Anything entered after 23:30 that night is not in it. Re-enter it from the paper records and receipts.
   - *Tip:* Neon also keeps a few hours of history. If the damage happened within the last few hours, Neon's **Restore** page may bring the database back to a moment just before it, which loses less. Try that first.
3. **Make a new empty database.** Create a new Neon project in the Singapore region, or a new database in the current project.
4. **Restore into it** with the command from section 3, using the new database's connection string. Check that the counts and the balance message look right.
5. **Point the app at it.**
   - On Render, open the web service → **Environment**. Change `DATABASE_URL` to the new database's connection string (the pooled one is fine for the app) and save. Render restarts the app.
   - On GitHub, change the `BACKUP_DATABASE_URL` secret to the new database's **direct** connection string, so tonight's backup copies the right database.
6. **Check the app.**
   - Sign in as an admin. Open the dashboard and a few members' loans.
   - Run a trial balance in **Reports**.
   - Then let the branch continue. Enter the missing work from paper first, dated on the day it happened (managers can back-date a little).

## Notes

- **Making a backup by hand at any time** (Linux, macOS or Git Bash, with `pg_dump` and `gpg` installed):
  `DATABASE_URL="..." BACKUP_PASSPHRASE="..." bash scripts/backup.sh`
  The file is written to `./backups/`.
- **The backup contains everything**: members, loans, the books, staff accounts with their password hashes, the audit log, and the record of which database updates were applied. A restored database starts the app with no extra steps.
- **Every push to `main` also runs a drill.** The CI job "Backup and restore drill" backs up a demo database and restores it. A future change that breaks restore is caught before it ships.
