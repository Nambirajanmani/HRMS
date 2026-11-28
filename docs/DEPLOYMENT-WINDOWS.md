# HRMS go-live on a Windows server

For whoever installs and looks after the HRMS server. Follow the steps in order and tick each one. Commands run in PowerShell inside `D:\HRMS\Backend` unless stated otherwise.

## What runs where

- **One Node.js process** serves both the screens and the API, on one port (default 3001). It is installed as the Windows scheduled task **HRMS Server**, which starts at boot and restarts if it stops.
- **PostgreSQL 17** holds the data in the `hrms` database. The app connects with its own `hrms_app` login, not `postgres`.
- **Nightly backup:** the scheduled task **HRMS Nightly Backup** writes the database and documents to `BACKUP_DIR`.
- **Addresses:**
  - Admins: `http://<server-name>:3001/admin/login`, HR: `/hr/login`, Managers: `/manager/login`
  - Employees: `http://<server-name>:3001/login`

## 1. Prerequisites (once)

- [ ] Node.js 20 or newer: run `node -v`.
- [ ] PostgreSQL 17 running, with the `hrms` database and the `hrms_app` login. The setup script grants `hrms_app` ownership.
- [ ] `npm ci` in both `Backend` and `Frontend`.
- [ ] The server has a fixed IP or DNS name on the office network.
- [ ] **Network exposure:** in `C:\Program Files\PostgreSQL\17\data\postgresql.conf`, set `listen_addresses = 'localhost'` and restart the `postgresql-x64-17` service. Only the HRMS process on this machine needs the database; today it listens on every network card.

## 2. Final backup of the old system

- [ ] `npm run backup`, while still on the old database.
- [ ] Copy the new folder under `backups\` to a second place, such as a USB drive or cloud drive.

## 3. Configuration

- [ ] Copy `.env.production.example` to `.env` and fill it in:
  - PostgreSQL URL
  - two new random JWT secrets
  - `FRONTEND_URL`
  - `DOCUMENT_STORAGE_DIR` and `BACKUP_DIR`
  - email, if used
- [ ] Build the screens: `cd ..\Frontend` then `npm run build`. This creates `Frontend\dist`.

## 4. Move the data into PostgreSQL

1. Check the code and the database work together:
   - Run `npm test`. It uses a throw-away `hrms_test_…` database, which `hrms_app` can create.
   - All tests must pass.
2. Preview the copy: `npm run migrate:postgres -- --exclude cleanup.json`.
   - `cleanup.json` lists the test logins, sample employees and history to leave out. See the header of `scripts/migrate-sqlite-to-postgres.js`.
   - Check the table of counts.
3. Copy: `npm run migrate:postgres -- --exclude cleanup.json --yes`.
   - The tables in `hrms` must be empty.
   - The script creates them, copies, and verifies every table's row count.
4. Set `DATABASE_URL` in `.env` to the PostgreSQL URL.

## 5. Real accounts

- [ ] Create the real Admin logins, two people if possible: `npm run create-admin -- name@company.com`. The password is typed at the prompt.
- [ ] Sign in as the real Admin. Under **Users & Roles**, disable `admin@example.com` and any remaining test logins.
- [ ] **HR staff:** add each HR person as an employee, approve their login, then change their role to **HR** under **Users & Roles**. They sign in at `/hr/login`. An HR account added directly under **Users & Roles** starts **Pending approval** until an Admin approves it.
- [ ] **Managers:** give team leads the **Manager** role, and set them as the manager of their team members (employee profile › Edit, or **Org Chart**).

## 6. Company data

- [ ] **Settings › Company:** name, address, currency, time zone, financial year, employee ID format.
- [ ] **Settings › Attendance:** work hours, late-after minutes, half-day and absent thresholds, weekly offs.
- [ ] **Settings › Payroll:** cycle, PF %, professional tax, loss-of-pay basis, whether absent days cut pay.
- [ ] **Settings › Employment:** probation length (default 6 months) and notice period (default 30 days).
- [ ] **Settings › Attendance:** how far back employees may request corrections (default 30 days).
- [ ] **Settings › Holidays:** this year's holidays.
- [ ] **Settings › Leave types:** casual, sick and others, with days per year and carry-forward.
- [ ] **Departments and designations.**
- [ ] **Employees:**
  - Import them with **Employees › Import** (CSV template on that screen).
  - Then add salary structures and bank details.
  - Then approve logins.
- [ ] **Leave › Balances › Allocate** for the current year.

## 7. Install and start

- [ ] PowerShell **as Administrator**: `powershell -ExecutionPolicy Bypass -File scripts\windows\install-windows-tasks.ps1`.
- [ ] `npm run preflight` must report no FAIL lines; review the WARN lines.
- [ ] From another office PC, open the Admin address and sign in.
- [ ] Next morning, check that a new folder appeared in `BACKUP_DIR`.

## 8. Manager access

Do this after the system is live and backed up, one team at a time if you prefer.

- [ ] **Back up first:** `npm run backup`.
- [ ] **Check the reporting lines:** `npm run check:managers`. It lists every manager and their team, and flags:
  - people with no manager;
  - teams whose manager has left;
  - managers without a login or still on the Employee role;
  - loops.
  Fix every FAIL. HR then confirms each team on the list is correct.
- [ ] **Manager accounts:** give each team lead the **Manager** role under **Users & Roles**. If they have no login yet, approve one first. Run `npm run check:managers` again: no WARN should remain about manager roles.
- [ ] **Settings › Approvals:** confirm the reminder (2 days), escalation (5 days), "too many away" threshold and minimum notice.
- [ ] **Training:** 15 to 30 minutes per manager or group, using the training notes at the end of `docs/MANAGER-GUIDE.md`, and give them page 1 of that guide.
- [ ] **Phone test:** at least one manager approves a request from their phone during training.

## Day-to-day operations

| Task | How |
|---|---|
| HR alerts | Probation-ending and document-expiry notifications are checked at start-up and every 6 hours. They are sent once each. |
| Recruitment resumes | Stored privately under `DOCUMENT_STORAGE_DIR\_candidates`; included in the nightly backup. |
| Is it running? | Open `http://<server>:3001/api/health`. It should show `"database":"Connected"`. |
| Restart | `Restart-ScheduledTask "HRMS Server"`, or reboot |
| Logs | `Backend\logs\error.log` and `combined.log` |
| Manual backup | `npm run backup` |
| Restore | Stop the server task, then `npm run restore -- <backup folder> --yes`, then start it again. Practise once on a copy first: `--to hrms_restore_test`. |
| Update the software | Back up → stop the task → replace files → `npm ci` → `npx prisma db push` → `npm test` → `npm run build` in Frontend → start the task |
| Forgotten Admin password | `npm run create-admin -- name@company.com` resets it |
| Remove the service | `scripts\windows\uninstall-windows-tasks.ps1`. Data is kept. |

Never run `npm run prisma:seed` or `npm test` with `DATABASE_URL` edited by hand to point at the live database. The tests create and drop their own database automatically.

## First two weeks after launch

- Run payroll for the first month in parallel with the old method, and compare every payslip before approving.
- Check the nightly backup folder daily, and copy it off the machine weekly.
- Collect user questions; most will be answered by the user guides.
- **Managers (first one to two weeks):** check daily that no request is stuck. HR's leave page **With managers** view and the escalation notifications show anything waiting. Ask one manager for feedback after a few days.
