import { useState } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from 'react-query';
import toast from 'react-hot-toast';
import { ArrowLeftIcon, PencilSquareIcon, EnvelopeIcon, PhoneIcon } from '@heroicons/react/24/outline';
import { employeeAPI } from '../../services/api';
import { useAuth } from '../../contexts/AuthContext';
import Badge from '../../components/UI/Badge';
import Modal from '../../components/UI/Modal';
import ConfirmDialog from '../../components/UI/ConfirmDialog';
import LoadingSpinner from '../../components/UI/LoadingSpinner';
import EmployeeSalaryTab from './EmployeeSalaryTab';
import EmployeeLifecycleTab from './EmployeeLifecycleTab';
import ManagerHistory from './ManagerHistory';
import EmployeeDocumentsTab from './EmployeeDocumentsTab';

const WORKING = ['ACTIVE', 'PROBATION', 'ON_LEAVE'];
const STATUS = {
  ACTIVE: ['success', 'Active'], PROBATION: ['warning', 'Probation'], ON_LEAVE: ['info', 'On leave'],
  INACTIVE: ['default', 'Inactive'], TERMINATED: ['error', 'Exited']
};
const EXIT_TYPES = {
  RESIGNATION: 'Resignation', TERMINATION: 'Termination', RETIREMENT: 'Retirement',
  END_OF_CONTRACT: 'End of contract', OTHER: 'Other'
};
const ATTENDANCE_LABELS = { PRESENT: 'Present', LATE: 'Late', HALF_DAY: 'Half day', WORK_FROM_HOME: 'Work from home', ABSENT: 'Absent' };

const fmtDate = (d) => (d ? new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—');
const label = (v) => (v ? String(v).replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase()) : '—');

const Field = ({ name, children }) => (
  <div>
    <dt className="text-xs font-medium text-gray-500">{name}</dt>
    <dd className="mt-0.5 text-sm text-gray-900 break-words">{children || '—'}</dd>
  </div>
);

const Section = ({ title, children }) => (
  <section className="bg-white rounded-lg border border-gray-200 p-5">
    <h3 className="text-sm font-semibold text-gray-900 mb-4">{title}</h3>
    <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">{children}</dl>
  </section>
);

const EmployeeDetail = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { can, user } = useAuth();

  const [tab, setTab] = useState('overview');
  const [action, setAction] = useState(null); // 'deactivate' | 'reactivate' | 'exit' | 'delete' | 'revoke'
  const [credentials, setCredentials] = useState(null);

  const { data, isLoading, error } = useQuery(['employee', id], () => employeeAPI.getById(id));
  const employee = data?.data;

  const refresh = () => {
    queryClient.invalidateQueries(['employee', id]);
    queryClient.invalidateQueries('employees');
  };
  const onError = (err) => toast.error(err?.message || 'Action failed');
  const done = (res) => { toast.success(res?.message || 'Done'); setAction(null); refresh(); };

  const deactivate = useMutation((reason) => employeeAPI.deactivate(id, reason), { onSuccess: done, onError });
  const reactivate = useMutation((reason) => employeeAPI.reactivate(id, reason), { onSuccess: done, onError });
  const exit = useMutation((payload) => employeeAPI.exit(id, payload), { onSuccess: done, onError });
  const revoke = useMutation(() => employeeAPI.revokeAccess(id), { onSuccess: done, onError });
  const remove = useMutation(() => employeeAPI.delete(id), {
    onSuccess: (res) => { toast.success(res?.message || 'Deleted'); queryClient.invalidateQueries('employees'); navigate('/employees'); },
    onError: (err) => { onError(err); setAction(null); }
  });
  const approve = useMutation(() => employeeAPI.approve(id), {
    onSuccess: (res) => {
      setCredentials({ ...res.data.credentials, emailSent: res.data.emailSent });
      toast.success(res?.message || 'Login approved');
      refresh();
    },
    onError
  });

  if (isLoading) return <div className="py-24 flex justify-center"><LoadingSpinner size="lg" /></div>;
  if (error || !employee) {
    return (
      <div className="py-24 text-center">
        <p className="text-gray-700">{error?.message || 'Employee not found'}</p>
        <Link to="/employees" className="mt-4 inline-block text-indigo-600 hover:text-indigo-800">Back to employees</Link>
      </div>
    );
  }

  const working = WORKING.includes(employee.employmentStatus);
  const loginActive = !!employee.user?.isActive;
  // Mirrors the server rules (utils/guards.js): non-Admins cannot act on their own record
  // or on a record that belongs to an Admin user.
  const isAdminUser = (user?.role || '').toUpperCase() === 'ADMIN';
  const ownRecord = !isAdminUser && user?.employee?.id === employee.id;
  const adminRecord = !isAdminUser && employee.user?.role === 'ADMIN';
  const canAct = !ownRecord && !adminRecord;
  const todayIso = new Date().toISOString().slice(0, 10);
  const plannedExit = employee.plannedExitDate?.slice(0, 10) || null;
  const [statusVariant, statusLabel] = STATUS[employee.employmentStatus] || ['default', employee.employmentStatus];
  const canSalary = can('payroll.view');
  const tabs = [
    ['overview', 'Overview'],
    ['attendance', 'Attendance & leave'],
    ...(canSalary ? [['salary', 'Salary']] : []),
    ['documents', `Documents (${employee.documents?.length || 0})`],
    ...(can('employees.view') ? [['lifecycle', 'Onboarding & exit']] : [])
  ];
  const att = employee.attendanceSummary?.byStatus || {};

  return (
    <div className="space-y-6">
      <Link to="/employees" className="inline-flex items-center text-sm text-gray-600 hover:text-gray-900">
        <ArrowLeftIcon className="h-4 w-4 mr-1" /> Employees
      </Link>

      {/* Header */}
      <div className="bg-white rounded-lg border border-gray-200 p-5 flex flex-col lg:flex-row lg:items-start gap-5">
        <div className="flex items-start gap-4 flex-1 min-w-0">
          <div className="h-16 w-16 flex-shrink-0 rounded-full bg-indigo-100 text-indigo-700 flex items-center justify-center text-xl font-semibold">
            {employee.firstName?.[0]}{employee.lastName?.[0]}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-bold text-gray-900">{employee.firstName} {employee.middleName} {employee.lastName}</h1>
              <Badge variant={statusVariant}>{statusLabel}</Badge>
              {employee.employmentStatus === 'PROBATION' && employee.probationEndDate && (
                <span className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-0.5">Probation until {fmtDate(employee.probationEndDate)}</span>
              )}
              {plannedExit && employee.employmentStatus !== 'TERMINATED' && (
                <span className="text-xs text-red-800 bg-red-50 border border-red-200 rounded px-2 py-0.5">Leaving {fmtDate(employee.plannedExitDate)}</span>
              )}
              <Badge variant={loginActive ? 'success' : 'warning'} size="sm">{loginActive ? 'Login approved' : 'Login not approved'}</Badge>
            </div>
            <p className="mt-1 text-sm text-gray-600">
              <span className="font-mono">{employee.employeeId}</span>
              {employee.position?.title && ` · ${employee.position.title}`}
              {employee.department?.name && ` · ${employee.department.name}`}
            </p>
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-gray-600">
              <span className="inline-flex items-center"><EnvelopeIcon className="h-4 w-4 mr-1" />{employee.email}</span>
              {employee.phone && <span className="inline-flex items-center"><PhoneIcon className="h-4 w-4 mr-1" />{employee.phone}</span>}
            </div>
            {employee.employmentStatus === 'TERMINATED' && (
              <p className="mt-2 text-sm text-red-700">Exited on {fmtDate(employee.terminationDate)}{employee.terminationReason && ` — ${label(employee.terminationReason.split(':')[0])}: ${employee.terminationReason.split(':').slice(1).join(':').trim()}`}</p>
            )}
          </div>
        </div>

        {/* Actions */}
        <div className="flex flex-wrap gap-2 lg:justify-end">
          {can('employees.update') && !adminRecord && (
            <Link to={`/employees/${id}/edit`} className="inline-flex items-center px-3 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">
              <PencilSquareIcon className="h-4 w-4 mr-1" /> Edit
            </Link>
          )}
          {can('users.approveLogin') && canAct && working && (
            <button type="button" onClick={() => approve.mutate()} disabled={approve.isLoading}
              className="px-3 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-50">
              {loginActive ? 'Reset password' : 'Approve login'}
            </button>
          )}
          {can('users.approveLogin') && canAct && loginActive && (
            <button type="button" onClick={() => setAction('revoke')} className="px-3 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">
              Revoke login
            </button>
          )}
          {can('employees.deactivate') && canAct && (working ? (
            <>
              <button type="button" onClick={() => setAction('deactivate')} className="px-3 py-2 text-sm rounded-md border border-amber-300 text-amber-800 hover:bg-amber-50">Deactivate</button>
              <button type="button" onClick={() => setAction('exit')} className="px-3 py-2 text-sm rounded-md border border-red-300 text-red-700 hover:bg-red-50">Record exit</button>
            </>
          ) : (
            <button type="button" onClick={() => setAction('reactivate')} className="px-3 py-2 text-sm rounded-md border border-green-300 text-green-800 hover:bg-green-50">Reactivate</button>
          ))}
          {can('employees.delete') && (
            <button type="button" onClick={() => setAction('delete')} className="px-3 py-2 text-sm rounded-md text-gray-500 hover:text-red-700 hover:bg-red-50">Delete…</button>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div className="border-b border-gray-200 overflow-x-auto">
        <nav className="flex gap-6" aria-label="Employee sections">
          {tabs.map(([key, name]) => (
            <button key={key} type="button" onClick={() => setTab(key)}
              className={`py-2 text-sm whitespace-nowrap border-b-2 -mb-px ${tab === key ? 'border-indigo-600 text-indigo-700 font-medium' : 'border-transparent text-gray-600 hover:text-gray-900'}`}>
              {name}
            </button>
          ))}
        </nav>
      </div>

      {tab === 'overview' && (
        <div className="space-y-6">
          <Section title="Job">
            <Field name="Department">{employee.department && <Link className="text-indigo-700 hover:text-indigo-900" to={`/departments/${employee.department.id}`}>{employee.department.name}</Link>}</Field>
            <Field name="Designation">{employee.position?.title}</Field>
            <Field name="Reports to">{employee.manager && <Link className="text-indigo-700 hover:text-indigo-900" to={`/employees/${employee.manager.id}`}>{employee.manager.firstName} {employee.manager.lastName}</Link>}</Field>
            <Field name="Employment type">{label(employee.employmentType)}</Field>
            <Field name="Joining date">{fmtDate(employee.hireDate)}</Field>
            <Field name="Probation ends">{employee.probationEndDate && fmtDate(employee.probationEndDate)}</Field>
            <Field name="Heads department">{employee.managedDepartments?.map((d) => d.name).join(', ')}</Field>
            <Field name="Direct reports">{employee.subordinates?.length ? employee.subordinates.map((s) => `${s.firstName} ${s.lastName}`).join(', ') : null}</Field>
            <Field name="Last login">{employee.user?.lastLoginAt && new Date(employee.user.lastLoginAt).toLocaleString()}</Field>
          </Section>
          <Section title="Personal">
            <Field name="Date of birth">{employee.dateOfBirth && fmtDate(employee.dateOfBirth)}</Field>
            <Field name="Gender">{employee.gender && label(employee.gender)}</Field>
            <Field name="Marital status">{employee.maritalStatus && label(employee.maritalStatus)}</Field>
            <Field name="Nationality">{employee.nationality}</Field>
          </Section>
          <Section title="Contact">
            <Field name="Email">{employee.email}</Field>
            <Field name="Phone">{employee.phone}</Field>
            <Field name="Address">{[employee.address, employee.city, employee.state, employee.zipCode, employee.country].filter(Boolean).join(', ')}</Field>
            <Field name="Emergency contact">{employee.emergencyContactName && `${employee.emergencyContactName}${employee.emergencyContactRelation ? ` (${employee.emergencyContactRelation})` : ''}`}</Field>
            <Field name="Emergency phone">{employee.emergencyContactPhone}</Field>
          </Section>
          {can('employees.view') && <ManagerHistory employeeId={employee.id} />}
          <p className="text-xs text-gray-500">
            Added {fmtDate(employee.createdAt)}{employee.createdBy?.email && ` by ${employee.createdBy.email}`} · last changed {fmtDate(employee.updatedAt)}{employee.updatedBy?.email && ` by ${employee.updatedBy.email}`}
          </p>
        </div>
      )}

      {tab === 'attendance' && (
        <div className="space-y-6">
          <section className="bg-white rounded-lg border border-gray-200 p-5">
            <h3 className="text-sm font-semibold text-gray-900 mb-4">Attendance this month ({employee.attendanceSummary?.month})</h3>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              {Object.entries(ATTENDANCE_LABELS).map(([k, v]) => (
                <div key={k} className="rounded-md bg-gray-50 p-3 text-center">
                  <div className="text-xl font-semibold tabular-nums">{att[k] || 0}</div>
                  <div className="text-xs text-gray-500">{v}</div>
                </div>
              ))}
            </div>
          </section>
          <section className="bg-white rounded-lg border border-gray-200 p-5">
            <h3 className="text-sm font-semibold text-gray-900 mb-4">Leave balance {new Date().getFullYear()}</h3>
            {employee.leaveBalances?.length ? (
              <table className="min-w-full text-sm">
                <thead><tr className="text-left text-gray-500"><th className="py-1 font-medium">Leave type</th><th className="py-1 font-medium text-right">Allocated</th><th className="py-1 font-medium text-right">Used</th><th className="py-1 font-medium text-right">Remaining</th></tr></thead>
                <tbody className="divide-y divide-gray-100">
                  {employee.leaveBalances.map((b) => (
                    <tr key={b.id}><td className="py-1.5">{b.policy?.name}</td><td className="py-1.5 text-right tabular-nums">{b.allocated}</td><td className="py-1.5 text-right tabular-nums">{b.used}</td><td className="py-1.5 text-right tabular-nums font-medium">{b.remaining}</td></tr>
                  ))}
                </tbody>
              </table>
            ) : <p className="text-sm text-gray-500">No leave balances allocated for this year.</p>}
          </section>
          <section className="bg-white rounded-lg border border-gray-200 p-5">
            <h3 className="text-sm font-semibold text-gray-900 mb-4">Recent leave</h3>
            {employee.recentLeave?.length ? (
              <ul className="divide-y divide-gray-100 text-sm">
                {employee.recentLeave.map((l) => (
                  <li key={l.id} className="py-1.5 flex justify-between gap-3">
                    <span>{l.policy?.name} · {fmtDate(l.startDate)} – {fmtDate(l.endDate)} ({l.days} day{l.days === 1 ? '' : 's'})</span>
                    <span className="text-gray-600">{label(l.status)}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-gray-500">No leave requests.</p>}
          </section>
        </div>
      )}

      {tab === 'salary' && canSalary && (
        <div className="bg-white rounded-lg border border-gray-200 p-5">
          <EmployeeSalaryTab employee={employee} canEdit={can('payroll.manage') && canAct} />
        </div>
      )}

      {tab === 'lifecycle' && can('employees.view') && (
        <EmployeeLifecycleTab employee={employee} canEdit={can('employees.update') && !adminRecord}
          canLifecycle={can('employees.deactivate') && canAct} onChanged={refresh} />
      )}

      {tab === 'documents' && (
        <div className="bg-white rounded-lg border border-gray-200 p-5">
          <EmployeeDocumentsTab employee={employee} canEdit={can('employees.update') && !adminRecord} />
        </div>
      )}

      {/* Dialogs */}
      <ConfirmDialog
        open={action === 'deactivate'}
        onClose={() => setAction(null)}
        onConfirm={(reason) => deactivate.mutate(reason)}
        title={`Deactivate ${employee.firstName}?`}
        message="Their login is disabled immediately. All records are kept and you can reactivate them later."
        confirmLabel="Deactivate"
        danger
        requireReason
        loading={deactivate.isLoading}
      />
      <ConfirmDialog
        open={action === 'reactivate'}
        onClose={() => setAction(null)}
        onConfirm={(reason) => reactivate.mutate(reason)}
        title={`Reactivate ${employee.firstName}?`}
        message="They become an active employee again. Their login stays off until you choose Approve login."
        confirmLabel="Reactivate"
        requireReason
        loading={reactivate.isLoading}
      />
      <ConfirmDialog
        open={action === 'revoke'}
        onClose={() => setAction(null)}
        onConfirm={() => revoke.mutate()}
        title="Revoke portal login?"
        message={`${employee.firstName} will be signed out and cannot log in until their login is approved again.`}
        confirmLabel="Revoke"
        danger
        loading={revoke.isLoading}
      />
      <ConfirmDialog
        open={action === 'delete'}
        onClose={() => setAction(null)}
        onConfirm={() => remove.mutate()}
        title="Delete this employee permanently?"
        message="Only for records created by mistake. This is refused if the employee has any attendance, leave, payroll or documents; use Deactivate or Record exit instead. This cannot be undone."
        confirmLabel="Delete permanently"
        danger
        loading={remove.isLoading}
      />

      <Modal open={action === 'exit'} onClose={() => setAction(null)} title={`Record exit for ${employee.firstName}`} size="sm">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.target);
            exit.mutate({ lastWorkingDay: fd.get('lastWorkingDay'), exitType: fd.get('exitType'), reason: fd.get('reason') });
          }}
          className="space-y-4"
        >
          <p className="text-sm text-gray-600">Their status becomes Exited and their login is disabled. Records are kept.</p>
          <div>
            <label htmlFor="exit-lwd" className="block text-sm font-medium text-gray-700 mb-1">Last working day</label>
            <input id="exit-lwd" name="lastWorkingDay" type="date" required max={new Date().toISOString().slice(0, 10)}
              min={employee.hireDate?.slice(0, 10)} defaultValue={plannedExit && plannedExit <= todayIso ? plannedExit : todayIso}
              className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm" />
          </div>
          <div>
            <label htmlFor="exit-type" className="block text-sm font-medium text-gray-700 mb-1">Exit type</label>
            <select id="exit-type" name="exitType" defaultValue={employee.exitType || 'RESIGNATION'} className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm">
              {Object.entries(EXIT_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="exit-reason" className="block text-sm font-medium text-gray-700 mb-1">Reason <span className="text-red-600">*</span></label>
            <textarea id="exit-reason" name="reason" rows={3} required minLength={3} maxLength={500} defaultValue={employee.resignationDate ? employee.terminationReason || '' : ''}
              className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm" />
          </div>
          {employee.subordinates?.length > 0 && (
            <p className="text-sm text-amber-700">{employee.subordinates.length} employee(s) report to {employee.firstName}. Give them a new manager first.</p>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setAction(null)} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancel</button>
            <button type="submit" disabled={exit.isLoading} className="px-4 py-2 text-sm rounded-md bg-red-600 text-white hover:bg-red-700 disabled:opacity-50">
              {exit.isLoading ? 'Saving…' : 'Record exit'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal open={!!credentials} onClose={() => setCredentials(null)} title="Login approved" size="sm">
        {credentials && (
          <div className="space-y-4 text-sm">
            <p className="text-gray-700">
              {credentials.emailSent ? 'These details were also emailed to the employee.' : 'Share these details with the employee. The password will not be shown again.'}
              {' '}They will be asked to set their own password when they first log in.
            </p>
            <div className="rounded-md bg-gray-50 border border-gray-200 p-3 font-mono space-y-1">
              <div>Email: {credentials.email}</div>
              <div>Password: {credentials.password}</div>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => { navigator.clipboard?.writeText(`Email: ${credentials.email}\nPassword: ${credentials.password}`); toast.success('Copied'); }}
                className="px-3 py-2 rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Copy</button>
              <button type="button" onClick={() => setCredentials(null)} className="px-3 py-2 rounded-md bg-indigo-600 text-white hover:bg-indigo-700">Done</button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};

export default EmployeeDetail;
