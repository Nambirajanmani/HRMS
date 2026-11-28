# HRMS: Admin user guide

For the people who run HR administration in HRMS. Sign in at **`/admin/login`**. Each role has its own login page (Employees `/login`, HR `/hr/login`, Managers `/manager/login`), and each login only works on its own page. New HR and Manager accounts stay **Pending approval** until an Admin clicks **Approve** under **Users & Roles**; HR cannot approve them.

## Signing in and security

- **Your first sign-in** asks you to choose a new password: 8+ characters with letters and numbers.
- **Five wrong passwords** lock the account for a while. Another Admin can unlock it under **Users & Roles**.
- **Sign out** from the menu at the top right when you leave a shared computer.
- **Everything is recorded.** Every change in the system goes to the **Audit Log**: who, when, and what changed. Entries can't be edited or deleted.

## Dashboard

- **Tiles** show today's headcount, attendance, leave and the last payroll. The small percentage compares with the period named under it.
- **Needs attention** lists what's waiting for you, such as leave to decide, logins to approve, payroll to run, or missing salary or bank details. Click a line to go there.
- **Recent activity** shows the latest changes; **View audit log** shows everything.

## Employees

- **Add employee:**
  - The employee ID is created automatically and can't be changed later.
  - If someone with the same name and date of birth or phone already exists, you're asked to confirm.
- **Import:** for many people at once, download the CSV template and fill it in.
  - Import first checks every row and shows the problems.
  - Nothing is saved unless every row is valid.
- **Profile tabs:** details, attendance, leave, documents (PDF, Word, images, up to 10 MB), salary and bank details.
- **Give portal access** with **Approve login**. The employee gets a temporary password (emailed, or shown for you to pass on) and must change it at first sign-in.
- **Leaving and returning:**
  - **Deactivate:** for a temporary break; login blocked.
  - **Reactivate:** to bring the person back.
  - **Record exit:** for a resignation or termination. Enter the last working day (today or earlier) and a reason.
  - History is always kept. **Delete** only works for a record created by mistake that has no history.

## Departments and designations

- **Departments:** create them, choose a head, and nest them under a parent.
  - A department with people in it can't be deactivated; use **Move employees** first.
- **Designations** are under **Settings**.

## Attendance

- **Daily view:** who is present, late, on half day, absent, on leave, or not checked in yet.
- **Monthly view:** a summary per person. Click a person to see each day.
- **Correct a day:** use this when someone forgot to check in or out. A reason is required and recorded. **Revert** removes a correction.
- **Rules:** late, half-day and absent thresholds and weekly offs are set under **Settings › Attendance**.
- **Locked months:** once a month's payroll is approved, that month can't be corrected until payroll is reopened.

## Leave

- **Who approves what:** requests go to the employee's **manager first**, then **HR** gives the final decision. Requests from people without a manager, and Managers' own leave, go straight to HR.
- **HR staff leave:** the **Waiting for Admin** view holds HR staff's own leave; only an Admin can decide it.
- **Skipping the manager step:** an Admin can decide a request still with the manager, with a comment. It is recorded as an override.
- **Requests:** approve or reject. Rejecting needs a comment, which the employee sees.
  - **Override** changes an earlier decision, or allows going below zero balance, with a reason. This is Admin only.
- **Calendar:** who is away, by month.
- **Balances:**
  - **Allocate** gives everyone their yearly leave: pro-rated for joiners, plus carry-forward.
  - **Adjust** adds or removes days, with a reason.
- **Leave days:** count working days only (weekly offs and holidays are skipped).

## Payroll

1. **Before the first run:**
   - Make sure every employee has a **salary structure** and **bank details** (employee profile › Salary).
   - Check **Settings › Payroll**.
2. **Run payroll** for a month that has ended. Review the screen:
   - totals and cost per department
   - each person's paid days and loss-of-pay days
   - warnings, such as no salary, no attendance at all, or missing check-outs
3. **Adjust** a person's bonus or extra deduction if needed, with a note. Recalculate after fixing attendance or leave; adjustments are kept.
4. **Approve & lock.** Attendance and leave in that month are locked.
   - When HR prepared the month, it arrives as **Waiting for Admin approval**.
   - **Approve**, or **Send back** with a reason HR will see.
5. **Publish payslips.** Employees only see their payslips after this, and are notified. HR usually does it after your approval.
6. **Export the bank file** and make the transfers, then **Mark paid**.

**Reopen** an approved month only to fix a mistake; it needs a reason. A paid month can't be reopened.

**Payslips** open from the run. **Print / Save as PDF** gives a clean one-page payslip.

**HR staff salary changes:** when HR changes the salary of another HR person, the change waits on that employee's **Salary** tab. **Approve** or **Reject** it there.

## Working with HR and Managers

- **Roles:** give someone the **HR** or **Manager** role under **Users & Roles**.
  - **HR** runs day-to-day HR work; see the HR guide.
  - **Managers** approve their team's leave first; see the Manager guide.
- **What waits for you:** HR staff's own leave, attendance corrections and salary changes; final payroll approval; overrides.
- **What HR can't see:** HR only sees their own actions in the audit log, and never sees Admin users' pay.

## Reports

Choose a report (headcount, joiners and exits, attendance, leave, payroll register) and set the filters. **Export CSV** downloads exactly what is shown, and the file opens in Excel.

## Users & Roles

- **Admin logins:** create them here.
- **Employee logins:** these come from **Approve login** on the employee.
- **Account actions:** lock, unlock, disable or enable an account, or reset a password. The person is signed out everywhere.
- **Your own account:** you can't change it from here, and the last Admin can't be removed, so the system is never left without one.
- **Login history** shows every sign-in attempt, including failed ones.

## Settings

| Tab | What it controls |
|---|---|
| Company | Name, address, logo, currency, time zone, financial year, employee ID format |
| Attendance | Work hours, late-after minutes, half-day and absent thresholds, weekly offs |
| Payroll | Pay cycle, PF %, professional tax, loss-of-pay basis, whether absent days reduce pay |
| Security | Password length, lock-out after failed logins, session length |
| Holidays | Yearly list; can be copied from last year |
| Leave types | Days per year, carry-forward, active or inactive |
| Designations | Job titles and salary ranges |

## Notifications and search

- **The bell** (top right) shows new leave requests and decisions, and payroll events. Click one to open it.
- **The search box** finds employees by name, ID, email or phone, and departments by name.

## If something looks wrong

1. Check the **Audit Log** for that record: it shows who changed what and when.
2. Note the screen, the time, and what you expected to see.
3. Tell the system administrator. A nightly backup exists for every day.
