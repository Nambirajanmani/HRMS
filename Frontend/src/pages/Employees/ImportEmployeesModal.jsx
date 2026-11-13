import { useState } from 'react'
import { useQueryClient } from 'react-query'
import toast from 'react-hot-toast'
import { ArrowDownTrayIcon, DocumentArrowUpIcon } from '@heroicons/react/24/outline'
import { employeeAPI, saveBlob } from '../../services/api'
import Modal from '../../components/UI/Modal'

// Column order of the template. Must match IMPORT_COLUMNS in the backend import service.
const COLUMNS = [
  'firstName', 'lastName', 'email', 'phone', 'hireDate', 'employmentType', 'employmentStatus',
  'department', 'designation', 'managerEmail', 'dateOfBirth', 'gender', 'maritalStatus',
  'address', 'city', 'state', 'country', 'zipCode',
  'emergencyContactName', 'emergencyContactPhone', 'emergencyContactRelation'
]
const EXAMPLE = {
  firstName: 'Priya', lastName: 'Sharma', email: 'priya.sharma@company.com', phone: '9876543210',
  hireDate: '2026-01-15', employmentType: 'FULL_TIME', employmentStatus: 'PROBATION',
  department: 'DEVELOPER', designation: '', managerEmail: '', dateOfBirth: '1996-04-20', gender: 'FEMALE'
}
const MAX_ROWS = 500

// RFC 4180 CSV parser: quoted fields, "" escapes, commas/newlines inside quotes, Excel BOM
export const parseCsv = (text) => {
  const rows = []
  let row = []
  let field = ''
  let inQuotes = false
  const src = text.replace(/^﻿/, '')
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i]
    if (inQuotes) {
      if (c === '"' && src[i + 1] === '"') { field += '"'; i += 1 }
      else if (c === '"') inQuotes = false
      else field += c
    } else if (c === '"') inQuotes = true
    else if (c === ',') { row.push(field); field = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i += 1
      row.push(field); rows.push(row); row = []; field = ''
    } else field += c
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row) }
  return rows.filter((r) => r.some((cell) => cell.trim() !== ''))
}

const csvLine = (values) => values.map((v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(',')

const ImportEmployeesModal = ({ open, onClose }) => {
  const queryClient = useQueryClient()
  const [fileName, setFileName] = useState('')
  const [rows, setRows] = useState([])
  const [result, setResult] = useState(null) // server dry-run / import result
  const [busy, setBusy] = useState(false)
  const [parseError, setParseError] = useState('')

  const reset = () => { setFileName(''); setRows([]); setResult(null); setParseError('') }
  const close = () => { reset(); onClose() }

  const downloadTemplate = () => {
    const csv = `${csvLine(COLUMNS)}\r\n${csvLine(COLUMNS.map((c) => EXAMPLE[c] || ''))}\r\n`
    saveBlob(new Blob([`﻿${csv}`], { type: 'text/csv;charset=utf-8' }), 'employee-import-template.csv')
  }

  const runServer = async (dryRun, data = rows) => {
    setBusy(true)
    try {
      const res = await employeeAPI.importRows(data, dryRun)
      setResult(res.data)
      if (!dryRun) {
        toast.success(res.message)
        queryClient.invalidateQueries('employees')
      }
    } catch (err) {
      // 400 with per-row results = validation problems; show them
      if (err?.response?.data?.data?.results) setResult(err.response.data.data)
      else toast.error(err?.message || 'Import failed')
    } finally {
      setBusy(false)
    }
  }

  const onFile = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    reset()
    setFileName(file.name)
    if (!/\.csv$/i.test(file.name)) {
      setParseError('Please choose a .csv file. In Excel use File > Save As > CSV UTF-8.')
      return
    }
    const table = parseCsv(await file.text())
    if (table.length < 2) { setParseError('The file has no data rows.'); return }
    const header = table[0].map((h) => h.trim())
    const unknown = header.filter((h) => h && !COLUMNS.includes(h))
    const missing = ['firstName', 'lastName', 'email', 'hireDate'].filter((c) => !header.includes(c))
    if (missing.length) { setParseError(`Missing required column(s): ${missing.join(', ')}. Download the template to see the format.`); return }
    if (table.length - 1 > MAX_ROWS) { setParseError(`Import at most ${MAX_ROWS} rows at a time.`); return }
    if (unknown.length) toast(`Ignoring unknown column(s): ${unknown.join(', ')}`)

    const parsed = table.slice(1).map((cells) => Object.fromEntries(
      header.map((h, i) => [h, (cells[i] ?? '').trim()]).filter(([h, v]) => COLUMNS.includes(h) && v !== '')
    ))
    setRows(parsed)
    runServer(true, parsed)
  }

  const imported = result && !result.dryRun
  const problems = result?.results?.filter((r) => r.errors.length) || []

  return (
    <Modal open={open} onClose={close} title="Import employees" size="lg">
      <div className="space-y-4 text-sm">
        {!imported && (
          <>
            <p className="text-gray-600">
              Upload a CSV with one employee per row. Every row is checked first; nothing is imported until all rows are valid.
              Employee IDs are generated automatically and imported employees need their login approved before they can sign in.
            </p>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={downloadTemplate}
                className="inline-flex items-center px-3 py-2 rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">
                <ArrowDownTrayIcon className="h-4 w-4 mr-1" /> Download template
              </button>
              <label className="inline-flex items-center px-3 py-2 rounded-md bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer">
                <DocumentArrowUpIcon className="h-4 w-4 mr-1" /> Choose CSV file
                <input type="file" accept=".csv,text/csv" className="sr-only" onChange={onFile} />
              </label>
              {fileName && <span className="self-center text-gray-500">{fileName}</span>}
            </div>
            <p className="text-xs text-gray-500">
              Dates as YYYY-MM-DD. department / designation are matched by name, managerEmail by an existing employee's email.
            </p>
          </>
        )}

        {parseError && <p className="p-3 rounded-md bg-red-50 text-red-700">{parseError}</p>}
        {busy && <p className="text-gray-600">Checking {rows.length} row(s)…</p>}

        {result && !busy && (
          imported ? (
            <div className="space-y-3">
              <p className="p-3 rounded-md bg-green-50 text-green-800">Imported {result.created.length} employee(s).</p>
              <div className="max-h-64 overflow-y-auto border border-gray-200 rounded-md">
                <table className="min-w-full text-sm">
                  <tbody className="divide-y divide-gray-100">
                    {result.created.map((c) => (
                      <tr key={c.id}><td className="px-3 py-1.5 font-mono">{c.employeeId}</td><td className="px-3 py-1.5">{c.name}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : problems.length ? (
            <div className="space-y-2">
              <p className="p-3 rounded-md bg-amber-50 text-amber-800">
                {problems.length} of {result.total} row(s) need fixing. Correct them in your file and choose it again.
              </p>
              <div className="max-h-72 overflow-y-auto border border-gray-200 rounded-md">
                <table className="min-w-full text-sm">
                  <thead className="bg-gray-50 sticky top-0">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium text-gray-600">Row</th>
                      <th className="px-3 py-2 text-left font-medium text-gray-600">Employee</th>
                      <th className="px-3 py-2 text-left font-medium text-gray-600">Problem</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {problems.map((r) => (
                      <tr key={r.row}>
                        <td className="px-3 py-2 tabular-nums align-top">{r.row}</td>
                        <td className="px-3 py-2 align-top">{r.name || '—'}<div className="text-xs text-gray-500">{r.email}</div></td>
                        <td className="px-3 py-2 text-red-700">{r.errors.map((e) => <div key={e}>{e}</div>)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <p className="p-3 rounded-md bg-green-50 text-green-800">All {result.total} row(s) are valid and ready to import.</p>
          )
        )}

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={close} className="px-4 py-2 rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">
            {imported ? 'Done' : 'Cancel'}
          </button>
          {!imported && (
            <button type="button" disabled={busy || !result || problems.length > 0} onClick={() => runServer(false)}
              className="px-4 py-2 rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">
              Import {result?.total ? `${result.total} employee(s)` : ''}
            </button>
          )}
        </div>
      </div>
    </Modal>
  )
}

export default ImportEmployeesModal
