import { useState, useEffect, useCallback } from 'react';
import { useQuery, useMutation } from 'react-query';
import toast from 'react-hot-toast';
import Modal from '../../components/UI/Modal';
import { Link, useSearchParams } from 'react-router-dom';
import { PlusIcon, MagnifyingGlassIcon, FunnelIcon, XMarkIcon, ArrowDownTrayIcon, ArrowUpTrayIcon } from '@heroicons/react/24/outline';
import { employeeAPI, departmentAPI, positionAPI, saveBlob } from '../../services/api';
import ImportEmployeesModal from './ImportEmployeesModal';
import Table from '../../components/UI/Table';
import Badge from '../../components/UI/Badge';
import LoadingSpinner from '../../components/UI/LoadingSpinner';
import EmptyState from '../../components/UI/EmptyState';
import Pagination from '../../components/UI/Pagination';
import { useAuth } from '../../contexts/AuthContext';
import { useDebounce } from '../../hooks/useDebounce';
import { format } from 'date-fns';
import { cn } from '../../utils/cn';

const Employees = () => {
  // State management using hooks
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  // Filters can be preset from the URL (e.g. dashboard links: ?employmentStatus=PROBATION)
  const [searchParams] = useSearchParams();
  const [filters, setFilters] = useState(() => ({
    departmentId: searchParams.get('departmentId') || '',
    positionId: '',
    employmentStatus: searchParams.get('employmentStatus') || '',
    employmentType: '',
    hireDateFrom: '',
    hireDateTo: ''
  }));
  const [showFilters, setShowFilters] = useState(() => searchParams.has('employmentStatus') || searchParams.has('departmentId'));

  const { hasPermission, can } = useAuth();
  const canApprove = can('users.approveLogin');
  const debouncedSearch = useDebounce(search, 300);
  const [approvedCredentials, setApprovedCredentials] = useState(null);
  const [importOpen, setImportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);

  // Filter options
  const { data: deptRes } = useQuery(['departments', 'filter-options'], () => departmentAPI.getAll({ limit: 100 }), { staleTime: 5 * 60 * 1000 });
  const { data: posRes } = useQuery(['positions', 'filter-options'], () => positionAPI.getAll({ limit: 100 }), { staleTime: 5 * 60 * 1000 });
  const departmentOptions = deptRes?.data?.departments || [];
  const positionOptions = posRes?.data?.positions || [];

  // Export the list with the current filters applied
  const handleExport = async () => {
    setExporting(true);
    try {
      const { page: _p, limit: _l, ...params } = buildQueryParams();
      const blob = await employeeAPI.exportCsv(params);
      saveBlob(blob, `employees-${new Date().toISOString().slice(0, 10)}.csv`);
    } catch (err) {
      toast.error(err?.message || 'Export failed');
    } finally {
      setExporting(false);
    }
  };

  // Reset page when search or filters change
  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, filters]);

  // Build query parameters, excluding empty values
  const buildQueryParams = useCallback(() => {
    const params = {
      page,
      limit: 10
    };

    // Only add non-empty search
    if (debouncedSearch.trim()) {
      params.search = debouncedSearch.trim();
    }

    // Only add non-empty filters
    Object.entries(filters).forEach(([key, value]) => {
      if (value && value.trim()) {
        params[key] = value;
      }
    });

    return params;
  }, [page, debouncedSearch, filters]);

  // Fetch employees data
  const { data, isLoading, error, refetch } = useQuery(
    ['employees', page, debouncedSearch, filters],
    () => employeeAPI.getAll(buildQueryParams()),
    {
      keepPreviousData: true,
      staleTime: 5 * 60 * 1000, // 5 minutes
      retry: (failureCount, error) => {
        // Don't retry on 4xx errors, but retry on 5xx errors up to 3 times
        if (error?.response?.status >= 400 && error?.response?.status < 500) {
          return false;
        }
        return failureCount < 3;
      },
      onError: (error) => {
        console.error('Failed to fetch employees:', error);
      }
    }
  );

  // HR approval: activates the employee's portal login and returns a temporary password
  const approveMutation = useMutation((employee) => employeeAPI.approve(employee.id), {
    onSuccess: (res, employee) => {
      toast.success(res?.message || 'Employee approved');
      setApprovedCredentials({
        name: `${employee.firstName} ${employee.lastName}`,
        ...res?.data?.credentials,
        emailSent: res?.data?.emailSent
      });
      refetch();
    },
    onError: (err) => toast.error(err?.message || 'Failed to approve employee')
  });

  const revokeMutation = useMutation((employee) => employeeAPI.revokeAccess(employee.id), {
    onSuccess: () => {
      toast.success('Portal access revoked');
      refetch();
    },
    onError: (err) => toast.error(err?.message || 'Failed to revoke access')
  });

  const handleApprove = useCallback((employee) => {
    const isReset = employee.user?.isActive;
    const msg = isReset
      ? `Reset the portal password for ${employee.firstName} ${employee.lastName}?`
      : `Approve ${employee.firstName} ${employee.lastName} to log in to the employee portal?`;
    if (window.confirm(msg)) approveMutation.mutate(employee);
  }, [approveMutation]);

  const handleRevoke = useCallback((employee) => {
    if (window.confirm(`Revoke portal access for ${employee.firstName} ${employee.lastName}?`)) {
      revokeMutation.mutate(employee);
    }
  }, [revokeMutation]);

  const getAccessBadge = (employee) => {
    if (employee.employmentStatus === 'TERMINATED') return <Badge variant="error">Disabled</Badge>;
    return employee.user?.isActive
      ? <Badge variant="success">Approved</Badge>
      : <Badge variant="warning">Pending approval</Badge>;
  };

  // Memoized data extraction with null safety
  const employees = data?.data?.employees || [];
  const pagination = data?.data?.pagination || null;

  // Event handlers using useCallback for optimization
  const handleSearchChange = useCallback((e) => {
    setSearch(e.target.value);
  }, []);

  const handleFilterChange = useCallback((filterKey, value) => {
    setFilters(prev => ({
      ...prev,
      [filterKey]: value
    }));
  }, []);

  const handleClearFilters = useCallback(() => {
    setSearch('');
    setFilters({
      departmentId: '',
      positionId: '',
      employmentStatus: '',
      employmentType: '',
      hireDateFrom: '',
      hireDateTo: ''
    });
  }, []);

  const toggleFilters = useCallback(() => {
    setShowFilters(prev => !prev);
  }, []);

  const handleRetry = useCallback(() => {
    refetch();
  }, [refetch]);

  // Badge rendering functions
  const getStatusBadge = useCallback((status) => {
    if (!status) return <Badge variant="default">Unknown</Badge>;
    
    const variants = {
      ACTIVE: 'success',
      INACTIVE: 'warning',
      TERMINATED: 'error',
      ON_LEAVE: 'info',
      PROBATION: 'warning'
    };
    return (
      <Badge variant={variants[status] || 'default'}>
        {status.replace('_', ' ')}
      </Badge>
    );
  }, []);

  const getEmploymentTypeBadge = useCallback((type) => {
    if (!type) return <Badge variant="default">Unknown</Badge>;
    
    const variants = {
      FULL_TIME: 'primary',
      PART_TIME: 'info',
      CONTRACT: 'warning',
      INTERN: 'default',
      CONSULTANT: 'default'
    };
    return (
      <Badge variant={variants[type] || 'default'}>
        {type.replace('_', ' ')}
      </Badge>
    );
  }, []);

  // Render employee avatar
  const renderEmployeeAvatar = useCallback((employee) => {
    const initials = `${employee.firstName?.[0] || ''}${employee.lastName?.[0] || ''}`.toUpperCase();
    
    return (
      <div className="h-10 w-10 rounded-full bg-gradient-to-br from-indigo-100 to-purple-100 flex items-center justify-center shadow-sm">
        <span className="text-sm font-medium text-indigo-800">
          {initials || '??'}
        </span>
      </div>
    );
  }, []);

  // Format date safely
  const formatDate = useCallback((dateString) => {
    try {
      return format(new Date(dateString), 'MMM dd, yyyy');
    } catch (error) {
      return 'Invalid Date';
    }
  }, []);

  // Render filter controls
  const selectClass = 'block w-full pl-3 pr-8 py-2 border border-gray-300 rounded-md text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500';
  const activeFilterCount = Object.values(filters).filter(Boolean).length + (search.trim() ? 1 : 0);

  const renderFilters = () => (
    <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-4 space-y-3">
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <MagnifyingGlassIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-5 w-5 text-gray-400" />
          <input
            type="search"
            aria-label="Search employees"
            placeholder="Search by name, employee ID, email or phone"
            className="block w-full pl-10 pr-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
            value={search}
            onChange={handleSearchChange}
          />
        </div>
        <button type="button" onClick={toggleFilters}
          className="inline-flex items-center justify-center px-4 py-2 border border-gray-300 text-sm font-medium rounded-md text-gray-700 bg-white hover:bg-gray-50">
          <FunnelIcon className="h-5 w-5 mr-2" />
          Filters{activeFilterCount ? ` (${activeFilterCount})` : ''}
        </button>
        {activeFilterCount > 0 && (
          <button type="button" onClick={handleClearFilters}
            className="inline-flex items-center justify-center px-4 py-2 text-sm font-medium rounded-md text-gray-700 hover:bg-gray-100">
            <XMarkIcon className="h-5 w-5 mr-1" /> Clear
          </button>
        )}
      </div>

      {showFilters && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3 pt-3 border-t border-gray-100">
          <label className="text-xs font-medium text-gray-600">Department
            <select className={`${selectClass} mt-1`} value={filters.departmentId} onChange={(e) => handleFilterChange('departmentId', e.target.value)}>
              <option value="">All departments</option>
              {departmentOptions.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </label>
          <label className="text-xs font-medium text-gray-600">Designation
            <select className={`${selectClass} mt-1`} value={filters.positionId} onChange={(e) => handleFilterChange('positionId', e.target.value)}>
              <option value="">All designations</option>
              {positionOptions.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
            </select>
          </label>
          <label className="text-xs font-medium text-gray-600">Status
            <select className={`${selectClass} mt-1`} value={filters.employmentStatus} onChange={(e) => handleFilterChange('employmentStatus', e.target.value)}>
              <option value="">All statuses</option>
              <option value="WORKING">Current employees</option>
              <option value="ACTIVE">Active</option>
              <option value="PROBATION">Probation</option>
              <option value="ON_LEAVE">On leave</option>
              <option value="INACTIVE">Inactive</option>
              <option value="TERMINATED">Exited</option>
            </select>
          </label>
          <label className="text-xs font-medium text-gray-600">Type
            <select className={`${selectClass} mt-1`} value={filters.employmentType} onChange={(e) => handleFilterChange('employmentType', e.target.value)}>
              <option value="">All types</option>
              <option value="FULL_TIME">Full time</option>
              <option value="PART_TIME">Part time</option>
              <option value="CONTRACT">Contract</option>
              <option value="INTERN">Intern</option>
              <option value="CONSULTANT">Consultant</option>
            </select>
          </label>
          <label className="text-xs font-medium text-gray-600">Joined from
            <input type="date" className={`${selectClass} mt-1`} value={filters.hireDateFrom} onChange={(e) => handleFilterChange('hireDateFrom', e.target.value)} />
          </label>
          <label className="text-xs font-medium text-gray-600">Joined to
            <input type="date" className={`${selectClass} mt-1`} value={filters.hireDateTo} min={filters.hireDateFrom || undefined} onChange={(e) => handleFilterChange('hireDateTo', e.target.value)} />
          </label>
        </div>
      )}
    </div>
  );

  // Render employees table
  const renderEmployeesTable = () => (
    <div className="bg-white rounded-lg shadow-sm border border-gray-200 overflow-hidden transition-all duration-200 hover:shadow-md">
      <div className="overflow-x-auto">
        <Table>
          <Table.Header>
            <Table.Row className="bg-gradient-to-r from-indigo-50 to-blue-50">
              <Table.Head className="px-4 py-3 text-left text-xs font-medium text-indigo-800 uppercase tracking-wider">
                Employee
              </Table.Head>
              <Table.Head className="px-4 py-3 text-left text-xs font-medium text-indigo-800 uppercase tracking-wider">
                Department
              </Table.Head>
              <Table.Head className="px-4 py-3 text-left text-xs font-medium text-indigo-800 uppercase tracking-wider">
                Position
              </Table.Head>
              <Table.Head className="px-4 py-3 text-left text-xs font-medium text-indigo-800 uppercase tracking-wider">
                Type
              </Table.Head>
              <Table.Head className="px-4 py-3 text-left text-xs font-medium text-indigo-800 uppercase tracking-wider">
                Status
              </Table.Head>
              <Table.Head className="px-4 py-3 text-left text-xs font-medium text-indigo-800 uppercase tracking-wider">
                Hire Date
              </Table.Head>
              <Table.Head className="px-4 py-3 text-left text-xs font-medium text-indigo-800 uppercase tracking-wider">
                Portal Access
              </Table.Head>
              <Table.Head className="px-4 py-3 text-right text-xs font-medium text-indigo-800 uppercase tracking-wider">
                Actions
              </Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body className="bg-white divide-y divide-gray-200">
            {employees.map((employee) => (
              <Table.Row key={employee.id} className="hover:bg-indigo-50/50 transition-colors duration-150">
                <Table.Cell className="px-4 py-4 whitespace-nowrap">
                  <div className="flex items-center">
                    <div className="flex-shrink-0">
                      {renderEmployeeAvatar(employee)}
                    </div>
                    <div className="ml-3">
                      <div className="text-sm font-medium text-gray-900 group-hover:text-indigo-600">
                        {employee.firstName} {employee.lastName}
                      </div>
                      <div className="text-sm text-gray-500">{employee.email || 'No email'}</div>
                    </div>
                  </div>
                </Table.Cell>
                <Table.Cell className="px-4 py-4 whitespace-nowrap">
                  <div className="text-sm text-gray-900">
                    {employee.department?.name || 'N/A'}
                  </div>
                </Table.Cell>
                <Table.Cell className="px-4 py-4 whitespace-nowrap">
                  <div className="text-sm text-gray-900">
                    {employee.position?.title || 'N/A'}
                  </div>
                </Table.Cell>
                <Table.Cell className="px-4 py-4 whitespace-nowrap">
                  {getEmploymentTypeBadge(employee.employmentType)}
                </Table.Cell>
                <Table.Cell className="px-4 py-4 whitespace-nowrap">
                  {getStatusBadge(employee.employmentStatus)}
                </Table.Cell>
                <Table.Cell className="px-4 py-4 whitespace-nowrap">
                  <div className="text-sm text-gray-900">
                    {employee.hireDate ? formatDate(employee.hireDate) : 'N/A'}
                  </div>
                </Table.Cell>
                <Table.Cell className="px-4 py-4 whitespace-nowrap">
                  <div className="flex flex-col items-start gap-1.5">
                    {getAccessBadge(employee)}
                    {canApprove && employee.employmentStatus !== 'TERMINATED' && (
                      employee.user?.isActive ? (
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => handleApprove(employee)}
                            disabled={approveMutation.isLoading}
                            className="text-xs text-indigo-600 hover:text-indigo-900 disabled:opacity-50"
                          >
                            Reset password
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRevoke(employee)}
                            disabled={revokeMutation.isLoading}
                            className="text-xs text-red-600 hover:text-red-800 disabled:opacity-50"
                          >
                            Revoke
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleApprove(employee)}
                          disabled={approveMutation.isLoading}
                          className="px-2 py-1 text-xs font-medium rounded bg-green-600 text-white hover:bg-green-700 disabled:opacity-50"
                        >
                          Approve
                        </button>
                      )
                    )}
                  </div>
                </Table.Cell>
                <Table.Cell className="px-4 py-4 whitespace-nowrap text-right text-sm font-medium">
                  {employee.id ? (
                    <Link
                      to={`/employees/${employee.id}`}
                      className="text-indigo-600 hover:text-indigo-900 transition-colors font-medium group flex items-center justify-end"
                    >
                      View
                      <svg className="ml-1 h-4 w-4 opacity-0 group-hover:opacity-100 transition-opacity" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                      </svg>
                    </Link>
                  ) : (
                    <span className="text-gray-400">N/A</span>
                  )}
                </Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table>
      </div>
    </div>
  );

  // Render empty state
  const renderEmptyState = () => (
    <div className="bg-white rounded-lg shadow-sm border border-gray-200 overflow-hidden transition-all duration-200 hover:shadow-md">
      <EmptyState
        icon={() => (
          <div className="mx-auto h-24 w-24 flex items-center justify-center rounded-full bg-indigo-100">
            <svg className="h-12 w-12 text-indigo-600" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z" />
            </svg>
          </div>
        )}
        title="No employees found"
        description="Try adjusting your search or filter criteria"
        action={
          hasPermission && hasPermission(['SUPERADMIN', 'ADMIN', 'HR']) && (
            <Link
              to="/employees/create"
              className="inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md shadow-sm text-white bg-gradient-to-br from-indigo-600 to-indigo-500 hover:from-indigo-700 hover:to-indigo-600 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500 transition-all duration-150 transform hover:-translate-y-0.5 hover:shadow-md"
            >
              <PlusIcon className="h-5 w-5 mr-2 -ml-1" />
              Add New Employee
            </Link>
          )
        }
      />
    </div>
  );

  // Loading state
  if (isLoading && !data) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="text-center">
          <LoadingSpinner size="lg" className="text-indigo-600" />
          <p className="mt-4 text-lg font-medium text-gray-700">Loading employee directory...</p>
          <p className="mt-1 text-sm text-gray-500">This may take a moment</p>
        </div>
      </div>
    );
  }

  // Error state
  if (error) {
    return (
      <div className="text-center py-12">
        <div className="mx-auto h-16 w-16 flex items-center justify-center rounded-full bg-red-100 mb-4">
          <svg className="h-10 w-10 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
        </div>
        <h3 className="text-lg font-medium text-gray-900 mb-2">Failed to load employees</h3>
        <p className="text-sm text-gray-600 mb-6 max-w-md mx-auto">
          {error?.response?.data?.message || error?.message || 'An unexpected error occurred while fetching employee data.'}
        </p>
        <button 
          onClick={handleRetry} 
          className="inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md shadow-sm text-white bg-gradient-to-br from-red-600 to-red-500 hover:from-red-700 hover:to-red-600 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-red-500 transition-all duration-150"
        >
          Try Again
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-fadeIn">
      {/* Header Section */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Employee Directory</h1>
          <p className="mt-1 text-sm text-gray-600">
            {pagination?.total || 0} {pagination?.total === 1 ? 'employee' : 'employees'} in your organization
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {can('employees.export') && (
            <button type="button" onClick={handleExport} disabled={exporting}
              className="inline-flex items-center px-3 py-2 border border-gray-300 text-sm font-medium rounded-md text-gray-700 bg-white hover:bg-gray-50 disabled:opacity-50">
              <ArrowDownTrayIcon className="h-5 w-5 mr-1" /> {exporting ? 'Exporting…' : 'Export'}
            </button>
          )}
          {can('employees.import') && (
            <button type="button" onClick={() => setImportOpen(true)}
              className="inline-flex items-center px-3 py-2 border border-gray-300 text-sm font-medium rounded-md text-gray-700 bg-white hover:bg-gray-50">
              <ArrowUpTrayIcon className="h-5 w-5 mr-1" /> Import
            </button>
          )}
          {can('employees.create') && (
            <Link
              to="/employees/create"
              className="inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md shadow-sm text-white bg-indigo-600 hover:bg-indigo-700"
            >
              <PlusIcon className="h-5 w-5 mr-2 -ml-1" />
              Add Employee
            </Link>
          )}
        </div>
      </div>

      {/* Search and Filters */}
      {renderFilters()}

      {/* Employees Table or Empty State */}
      {employees.length === 0 ? renderEmptyState() : renderEmployeesTable()}

      {/* Pagination */}
      {pagination && pagination.pages > 1 && (
        <div className="bg-white px-4 py-3 flex items-center justify-between border-t border-gray-200 sm:px-6 rounded-b-lg shadow-sm">
          <Pagination
            currentPage={pagination.page}
            totalPages={pagination.pages}
            totalItems={pagination.total}
            itemsPerPage={pagination.limit}
            onPageChange={setPage}
            showInfo={true}
            className="text-indigo-600 hover:text-indigo-900"
            activeClassName="bg-indigo-600 text-white"
          />
        </div>
      )}

      <ImportEmployeesModal open={importOpen} onClose={() => setImportOpen(false)} />

      {/* Credentials issued on approval */}
      <Modal
        open={!!approvedCredentials}
        onClose={() => setApprovedCredentials(null)}
        title="Employee approved"
        size="sm"
      >
        {approvedCredentials && (
          <div className="space-y-4 text-sm">
            <p className="text-gray-700">
              <strong>{approvedCredentials.name}</strong> can now log in to the employee portal.
              {approvedCredentials.emailSent
                ? ' These details were also emailed to them.'
                : ' Share these login details with them — the password will not be shown again.'}
            </p>
            <div className="rounded-md bg-gray-50 border border-gray-200 p-3 font-mono space-y-1">
              <div>Email: {approvedCredentials.email}</div>
              <div>Password: {approvedCredentials.password}</div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(`Email: ${approvedCredentials.email}\nPassword: ${approvedCredentials.password}`);
                  toast.success('Copied to clipboard');
                }}
                className="px-3 py-2 rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50"
              >
                Copy
              </button>
              <button
                type="button"
                onClick={() => setApprovedCredentials(null)}
                className="px-3 py-2 rounded-md bg-indigo-600 text-white hover:bg-indigo-700"
              >
                Done
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Loading overlay for subsequent requests */}
      {isLoading && data && (
        <div className="fixed inset-0 bg-black bg-opacity-30 flex items-center justify-center z-50 backdrop-blur-sm">
          <div className="bg-white rounded-lg p-6 shadow-xl max-w-sm w-full animate-pulse">
            <div className="flex items-center justify-center space-x-3">
              <LoadingSpinner size="md" className="text-indigo-600" />
              <span className="text-sm font-medium text-gray-700">Updating employee list...</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Employees;