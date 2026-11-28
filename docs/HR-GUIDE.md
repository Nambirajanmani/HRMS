# HRMS: HR user guide

For the people who run day-to-day HR work in HRMS. Sign in at **`/hr/login`**. Your account must be approved by an Admin first. You can approve Employee logins, but not HR or Manager logins.

## What HR can and cannot do

| HR can | Only an Admin can |
|---|---|
| Add, edit, deactivate and exit employees; approve employee logins | Delete an employee permanently; change roles; manage Admin and HR accounts |
| Run onboarding and offboarding checklists; confirm or extend probation | Change Settings (company, attendance, payroll and security rules) |
| Departments, designations, managers, org chart | Approve HR staff's own leave, attendance corrections and salary changes |
| Correct attendance; approve employees' correction requests | Give final approval to payroll; reopen it or mark it paid |
| Final leave approval after the manager; leave types, holidays, balances | Override a leave decision, or let a balance go negative |
| Salary structures, bank details; prepare, submit and publish payroll | See the salary of Admin users |
| Recruitment, from job opening to hire | See other people's actions in the audit log |
| Dashboard, reports, your own actions in the audit log | |

**Your own records are always handled by an Admin.** That covers your attendance, salary, bank details, leave balance, and your own exit. Your own leave and correction requests go to an Admin automatically.

**For yourself:** if you have an employee record, the menu also shows **My Attendance**, **My Leave** and **My Payslips**.

## Dashboard

- **Quick actions:** Add employee, Approve leave, Correct attendance, Run payroll.
- **Headcount:** current employees, active, on probation, on leave today.
- **Attendance today:** present, late, half day, absent, on leave, not in yet.
- **This month:** who joins, and who leaves (serving notice or already left).
- **Coming up (30 days):** birthdays, work anniversaries, probation ends and holidays.
- **Needs attention** lists what is waiting, with a link to each:
  - leave waiting for HR
  - correction requests
  - onboarding not finished, and people leaving
  - probations ending
  - documents expiring
  - profiles with missing details, and employees with no documents
  - payroll drafts, and payslips not yet published

## New employees

1. **Employees › Add employee.** The employee ID is created automatically.
   - Choose **On probation** to get a suggested probation end date (6 months by default; see Settings › Employment).
2. **The onboarding checklist** starts by itself, on the profile's **Onboarding & exit** tab.
   - **Automatic items:** "Profile created", "Login created" and "Department and manager assigned" tick themselves.
   - **Your items:** "Documents collected", "Equipment and access" and "Orientation". You can name who is responsible and set a due date.
   - **Extra tasks:** add your own where needed.
   - **Not applicable:** mark an item "not applicable" with a note.
3. **Documents tab:** upload ID proof, offer letter and certificates. Add an expiry date for anything that expires; you are reminded 30 days before.
4. **Approve login** on the profile gives the employee a temporary password, which they change at first sign-in.

**Hiring from Recruitment?** The **Hire** step creates the employee for you, copies the resume, and starts the checklist.

## Probation

The **Onboarding & exit** tab offers two actions:
- **Confirm employee:** makes them Active from today.
- **Extend:** sets a later end date and needs a reason.

Probations ending within 14 days appear on the dashboard and in your notifications.

## Exits

1. **Start offboarding** on the **Onboarding & exit** tab: the resignation date, and the last working day (suggested from the 30-day notice period).
   - It creates a checklist: handover, clearance, final settlement.
   - If the resignation is withdrawn, use **Withdraw**.
2. **Record exit** at the top of the profile, on or after the last working day. It is refused while handover, clearance or settlement are open (or not marked "not applicable").
   - The exit disables the login.
   - It cancels any leave after the last day; the days go back to the balance.
   - It closes any open correction requests.
3. **Reports:** the exit shows in the **Attrition** report.

**Before someone who manages people leaves,** give their team a new manager. Use **Org Chart › Reassign team**.

## Departments, designations and reporting lines

- **Departments:** create a department and choose its head. A department with people in it can't be deactivated; move them first.
- **Designations:** on the **Departments › Designations** tab.
- **Changing someone's manager:** on their profile's edit page. Give an effective date and a reason; it is saved in their **Reporting history**.
  - Nobody can report to someone in their own team; the system refuses it.
- **Org Chart:** shows the whole tree, and flags people without a manager or whose manager has left.

## Attendance

- **Daily and monthly views** show the status of every person and every day.
- **Correct a day:** give a reason; every fix is logged. You can't correct your own days.
- **Correction requests tab:** an employee's request goes to their **manager**, whose decision is final. Requests from people with no manager, and Managers' own requests, come to you. Set the **Decided by** filter to **Their manager** to see the ones still with a manager; you can decide those too if needed. Reject with a reason the employee will see.
- **Payroll lock:** once a month's payroll is approved, attendance in that month is locked.

## Leave

- **The approval path:** an employee's request goes to their **manager first**, then to you.
  - You can't approve until the manager has.
  - Requests from people with no manager, and Managers' own leave, come straight to you.
  - **Manager away:** a manager can name another manager to cover. Without one, requests come to you while the manager is on approved leave.
  - **Changing a manager** moves their waiting requests to the new manager.
  - **Settings › Approvals:** reminder after 2 days, escalation to you after 5, the "too many away" warning, and an optional minimum notice for planned leave (never applied to sick or emergency leave).
- **Leave page views:** **Waiting for HR**, **With managers**, Approved, Rejected, Cancelled.
- **Leave types** and **Holidays** tabs: entitlement per year, carry-forward, and the holiday list.
- **Balances tab:** **Allocate** the year's balances, or **Adjust** a balance with a reason.

## Payroll

1. **Before the month:** every employee needs a salary structure and bank details (profile › Salary).
   - Every salary change is kept in **Salary history** with its effective date.
   - A change to another HR person's salary waits for an Admin.
2. **Payroll › Run payroll** for a finished month, then review:
   - totals and paid days;
   - loss-of-pay days and warnings;
   - bonuses or deductions, each with a note.
3. **Submit to Admin.** The month is now locked for you.
   - If the Admin sends it back, their reason shows on the run. Fix it and submit again.
4. **After the Admin approves,** use **Publish payslips**. Only then can employees see their payslips, and they are notified.

Admin users' pay is not shown to you anywhere: not in runs, exports, reports or the dashboard.

## Recruitment

1. **Recruitment › New opening:** title, department, vacancies, salary range, description.
2. **Add candidate:** add their details and resume (PDF or Word). The same email can't apply twice for one opening.
3. **Move them through the stages.** Screening, then Interview (scheduling an interview moves them there), then **Make offer** (salary and joining date).
   - **Reject** at any stage, with a reason.
4. **Interviews:** record the outcome, with feedback notes, a rating and a recommendation.
5. **Hire as employee** creates the employee, copies the resume and starts onboarding.
   - The opening closes when all its vacancies are filled.

## Reports

There are six HR reports:
- **Headcount**
- **Attrition**
- **Attendance**
- **Leave**
- **Payroll register**
- **Probation & documents**

Set the filters and use **Export CSV**; the export contains exactly what is on screen.

## Notifications

The bell shows:
- new employees added by others;
- leave waiting for you;
- correction requests;
- payroll sent back or approved;
- probations ending and documents expiring (each sent once).

## Audit log

You see **your own** actions: what you changed and when. Opening someone's salary is also recorded there.
