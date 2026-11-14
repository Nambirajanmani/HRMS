# HRMS Admin and HR portals: testing

## 1. Automated tests (developers)

```
cd Backend
npm test                 # everything, under a minute
npm test -- security     # one area, by file name: unit, security, validation, workflow, backup, hr-permissions, lifecycle, reporting, attendance-requests, leave-flow, payroll-prep, hr-dashboard, recruitment, hr-workflow
npm test -- --keep       # keep the test database afterwards to inspect it
```

The tests never touch the real database. Each run:
- creates an empty throw-away database (on PostgreSQL: `hrms_test_<number>`, dropped afterwards)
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
| `05-backup-restore` | Backup is taken while running, then restored into a separate database and checked |
| `06-hr-permissions` | HR gets the HR permissions only. HR is refused Settings, roles, Admin accounts, permanent delete and final payroll approval. HR can't act on their own records or on Admin users' records. HR sees only their own audit entries. |
| `07-lifecycle` | HR onboards a new employee start to finish. Probation confirm/extend. Offboarding blocks the exit until handover, clearance and settlement are done. |
| `08-reporting` | Manager changes recorded with effective dates. No reporting loops. Team reassignment. Org chart and missing-manager flags. |
| `09-attendance-requests` | Employee correction requests: HR approves or rejects; HR's own request goes to an Admin |
| `10-leave-flow` | Employee → Manager → HR. No-manager and Manager leave go straight to HR. HR leave goes to an Admin. Balances only change on the final approval. |
| `11-payroll-prep` | HR prepares, submits, the Admin approves or sends back, HR publishes. Admin users' pay is hidden from HR. HR staff salary changes wait for an Admin. |
| `12-hr-dashboard` | Every HR dashboard figure equals the database. Attrition and probation & documents reports. New-employee and expiry notifications (sent once). Search scope. |
| `13-recruitment` | Opening → candidate (with resume) → interview → offer → hired employee in one step |
| `14-hr-workflow` | The whole HR job in one run: onboard, attendance, leave, payroll and payslip, then exit. Future leave is cancelled on exit. |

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

## 4. HR portal acceptance checklist

| Acceptance item (HR spec, Part 5) | Proven by |
|---|---|
| HR sees only the HR menu | The menu is built from the permission list; `06` checks HR's permission set (no Settings, Users & Roles or full audit log) |
| HR cannot open Settings or manage roles, even by typing the address | `06`: every Settings and role endpoint refuses HR; the screens send HR back to their dashboard |
| HR cannot delete employees permanently or edit Admin accounts | `06` |
| HR can onboard a new employee fully, including login creation | `07`, `14` |
| Onboarding and offboarding checklists track progress | `07`, `14` |
| HR attendance corrections need a reason and are logged | `03`, `09`, `14` |
| HR cannot approve own leave, correct own attendance or change own salary | `06`, `09`, `10`, `11` |
| Leave goes Employee → Manager → HR, with correct balances | `10`, `14` |
| Payroll prepared by HR cannot be released without Admin approval | `11`, `14` |
| HR sees only their own actions in the audit log | `06` |
| No hardcoded dashboard values remain | `12` |

## 5. Hands-on check: a real HR person (2–3 days of normal work)

Use the test company or a copy of real data, never the live payroll month. For each problem, note the screen, what you did, what you expected and what happened.

1. **Sign-in and menu:**
   - Sign in at `/admin/login` with an HR account.
   - The menu has no Users & Roles or Settings.
   - Typing `/settings` returns you to the dashboard.
2. **New joiner:**
   - Add an employee on probation.
   - Work through the onboarding checklist: department and manager, upload an ID proof with an expiry date, approve the login, equipment, orientation.
3. **Recruitment:**
   - Open a job.
   - Add two candidates with resumes.
   - Interview one and record feedback; reject the other with a reason.
   - Make an offer and hire. Check that the employee record, the resume in Documents and the onboarding checklist appear.
4. **Attendance:**
   - Correct a day for someone else; the reason is required.
   - Try to correct your own day; it should be refused.
   - As an employee, send a correction request. Approve it as HR.
5. **Leave:**
   - An employee with a manager applies. You can't approve yet; the manager approves; then you approve. Check the balance.
   - Apply for your own leave: it goes to an Admin.
6. **Payroll:**
   - Run last month. Check one person by hand.
   - Submit it.
   - The Admin sends it back with a comment; fix it and resubmit.
   - After the Admin approves, publish the payslips.
   - Check that the employee sees their payslip, and that an Admin user's pay is not visible to you.
7. **Exit:**
   - Start offboarding for someone. Exit is refused until handover, clearance and settlement are done.
   - Then record the exit. Check the attrition report.
8. **Dashboard and reports:**
   - Check the dashboard figures against what you did: headcount, attendance today, joiners and leavers, the coming-up list.
   - Export each of the six reports.
9. **Notifications:** the bell shows new employees, leave waiting for you, and payroll sent back or approved.

Record date, tester and pass/fail per step. Fix the findings and run `npm test` again.
