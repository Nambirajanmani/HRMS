# HRMS Admin portal: testing

## 1. Automated tests (developers)

```
cd Backend
npm test                 # everything, about 10 seconds
npm test -- security     # one area: unit, security, validation, workflow, backup
npm test -- --keep       # keep the test database afterwards to inspect it
```

The tests never touch the real database. Each run:
- creates an empty database in the temp folder
- starts the real server on port 3999
- tests it over HTTP, the same way the browser does
- deletes the database afterwards

If a test fails, the run prints the server's last errors and where to find its full log.

| File | What it proves |
|---|---|
| `01-unit` | Pay calculation against hand-worked figures; CSV export safety; audit wording |
| `02-security` | Logged-out users and Employees are refused by every Admin endpoint (74). Employees see only their own records. Portals are separate. Self-registration needs approval. Forced password change. Lock-out. Token rotation. The audit log can't be changed. |
| `03-validation` | Empty, too-long (10,000 characters) and invalid input is refused with a clear message, never a crash |
| `04-workflow` | Hire → login → attendance → leave → payroll → payslip. Payroll equals a manual calculation and the month locks. Dashboard and report numbers equal the database. Lifecycle and history. Department and last-Admin rules. Audit coverage. |
| `05-backup-restore` | Backup is taken while running, then restored into a separate file and checked |

Run `npm test` before every release and after any change to business rules.

## 2. Backup and restore

```
npm run backup                                          # writes backups/<date-time>/
npm run restore -- backups/<date-time> --yes            # STOP THE SERVER FIRST
npm run restore -- backups/<date-time> --to check.db --yes   # restore into a separate file to inspect
```

- **What a backup holds:** the database, the employee documents, and a manifest with row counts and a checksum.
- **Safety:** restore refuses a damaged backup. Before overwriting, it saves the current database as `*.pre-restore-*`.
- **Retention:** it keeps the newest 14 backups; set `BACKUP_KEEP` to change that.
- **Off-site copy:** copy the `backups` folder off the machine regularly, for example to a cloud drive.

## 3. Manual check: a real Admin or HR person (about 1 hour)

Use a copy of real data or the test company, never live payroll. Note anything confusing, slow or wrong, along with the screen and what you expected.

1. **Log in:**
   - Log in at `/admin/login`.
   - Try a wrong password 5 times on a test account; it should lock.
   - Unlock it under Users & Roles.
2. **Settings:** check the company details, work hours, weekly offs, payroll rates and holidays for this year.
3. **Departments:** create one, set its head, then try to deactivate it while it has people. It should be refused, with a clear reason.
4. **Employees:**
   - Add one with a missing field, then a 30 February date, then a duplicate email. Each should give a clear message.
   - Add one properly.
   - Upload a PDF document and download it again.
   - Export to CSV and open the file in Excel.
5. **Login approval:**
   - Approve the new employee's login.
   - Log in at `/login` in a private window; it should force a password change.
   - Check in, then check out.
6. **Attendance:**
   - Correct a day for last month. The reason should be required.
   - Check that the day changed in the monthly view and in the Audit Log.
7. **Leave:**
   - As the employee, apply for 2 days.
   - As Admin, approve one request and reject another; rejecting should need a comment.
   - Check that the balance changes and that the bell shows the notifications.
8. **Payroll:**
   - Run last month and check one person's payslip by hand.
   - Approve it.
   - Try to correct attendance in that month; it should be refused.
   - As the employee, open Payslips and print to PDF.
9. **Dashboard and reports:** check that the numbers agree with what you just did, and export each report.
10. **Phone and tablet:** open the dashboard, the employee list and an employee's payslip on a phone.

Record the results with date, tester and pass/fail per step. Fix the findings and run `npm test` again.
