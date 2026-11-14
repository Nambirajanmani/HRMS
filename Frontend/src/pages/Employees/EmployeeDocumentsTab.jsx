import { useRef, useState } from 'react'
import { useMutation, useQueryClient } from 'react-query'
import toast from 'react-hot-toast'
import { ArrowDownTrayIcon, TrashIcon, DocumentArrowUpIcon } from '@heroicons/react/24/outline'
import { employeeAPI, saveBlob } from '../../services/api'
import ConfirmDialog from '../../components/UI/ConfirmDialog'

const TYPES = {
  ID_CARD: 'ID proof', PASSPORT: 'Passport', DRIVING_LICENSE: 'Driving licence', RESUME: 'Resume',
  EDUCATION_CERTIFICATE: 'Education certificate', EXPERIENCE_LETTER: 'Experience letter', CONTRACT: 'Offer letter / contract',
  BANK_STATEMENT: 'Bank details', SALARY_SLIP: 'Salary slip', POLICY: 'Policy', OTHER: 'Other'
}
const MAX_MB = 10
const size = (b) => (b > 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`)
const inputClass = 'w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'

const EmployeeDocumentsTab = ({ employee, canEdit }) => {
  const queryClient = useQueryClient()
  const fileRef = useRef(null)
  const [file, setFile] = useState(null)
  const [deleting, setDeleting] = useState(null)
  const [downloading, setDownloading] = useState(null)
  const docs = employee.documents || []
  const refresh = () => queryClient.invalidateQueries(['employee', employee.id])

  const upload = useMutation((fd) => employeeAPI.uploadDocument(employee.id, fd), {
    onSuccess: () => {
      toast.success('Document uploaded')
      setFile(null)
      if (fileRef.current) fileRef.current.value = ''
      refresh()
    },
    onError: (err) => toast.error(err?.message || 'Upload failed')
  })
  const remove = useMutation((docId) => employeeAPI.deleteDocument(employee.id, docId), {
    onSuccess: () => { toast.success('Document deleted'); setDeleting(null); refresh() },
    onError: (err) => toast.error(err?.message || 'Could not delete')
  })

  const download = async (doc) => {
    setDownloading(doc.id)
    try {
      saveBlob(await employeeAPI.downloadDocument(employee.id, doc.id), doc.fileName)
    } catch (err) {
      toast.error(err?.message || 'Download failed')
    } finally {
      setDownloading(null)
    }
  }

  const onSubmit = (e) => {
    e.preventDefault()
    if (!file) return
    const fd = new FormData(e.target)
    fd.set('file', file)
    upload.mutate(fd)
  }

  const onPick = (e) => {
    const f = e.target.files?.[0]
    if (f && f.size > MAX_MB * 1024 * 1024) {
      toast.error(`File is larger than ${MAX_MB} MB`)
      e.target.value = ''
      return
    }
    setFile(f || null)
  }

  return (
    <div className="space-y-6">
      {canEdit && (
        <form onSubmit={onSubmit} className="rounded-lg border border-dashed border-gray-300 p-4 space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label htmlFor="doc-title" className="block text-xs font-medium text-gray-600 mb-1">Title</label>
              <input id="doc-title" name="title" required maxLength={150} placeholder="e.g. Aadhaar card" className={inputClass} />
            </div>
            <div>
              <label htmlFor="doc-type" className="block text-xs font-medium text-gray-600 mb-1">Type</label>
              <select id="doc-type" name="documentType" defaultValue="ID_CARD" className={inputClass}>
                {Object.entries(TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="doc-expiry" className="block text-xs font-medium text-gray-600 mb-1">Expires on (optional)</label>
              <input id="doc-expiry" name="expiresAt" type="date" className={inputClass} />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center px-3 py-2 rounded-md border border-gray-300 text-sm text-gray-700 hover:bg-gray-50 cursor-pointer">
              <DocumentArrowUpIcon className="h-4 w-4 mr-1" /> {file ? 'Change file' : 'Choose file'}
              <input ref={fileRef} type="file" className="sr-only" accept=".pdf,.png,.jpg,.jpeg,.doc,.docx" onChange={onPick} />
            </label>
            <span className="text-sm text-gray-600 truncate max-w-xs">{file ? `${file.name} (${size(file.size)})` : `PDF, image or Word, up to ${MAX_MB} MB`}</span>
            <button type="submit" disabled={!file || upload.isLoading}
              className="ml-auto px-4 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">
              {upload.isLoading ? 'Uploading…' : 'Upload'}
            </button>
          </div>
        </form>
      )}

      {docs.length === 0 ? (
        <p className="text-sm text-gray-500">No documents uploaded.</p>
      ) : (
        <ul className="divide-y divide-gray-100 border border-gray-200 rounded-md">
          {docs.map((d) => {
            const expired = d.expiresAt && new Date(d.expiresAt) < new Date()
            const soon = !expired && d.expiresAt && new Date(d.expiresAt) - new Date() < 30 * 86400000
            return (
              <li key={d.id} className="px-4 py-3 flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-gray-900 truncate">{d.title}</div>
                  <div className="text-xs text-gray-500">
                    {TYPES[d.documentType] || d.documentType} · {d.fileName} · {size(d.fileSize)} · added {new Date(d.createdAt).toLocaleDateString()}
                    {d.expiresAt && (
                      <span className={expired ? 'text-red-600 font-medium' : soon ? 'text-amber-700 font-medium' : ''}> · {expired ? 'expired' : soon ? 'expires soon:' : 'expires'} {new Date(d.expiresAt).toLocaleDateString()}</span>
                    )}
                  </div>
                </div>
                <button type="button" onClick={() => download(d)} disabled={downloading === d.id}
                  className="inline-flex items-center text-sm text-indigo-600 hover:text-indigo-800 disabled:opacity-50">
                  <ArrowDownTrayIcon className="h-4 w-4 mr-1" /> {downloading === d.id ? 'Downloading…' : 'Download'}
                </button>
                {canEdit && (
                  <button type="button" onClick={() => setDeleting(d)} className="p-1 text-gray-400 hover:text-red-600" title="Delete">
                    <TrashIcon className="h-4 w-4" />
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      )}

      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        onConfirm={() => remove.mutate(deleting.id)}
        title="Delete document?"
        message={deleting && `"${deleting.title}" will be permanently deleted.`}
        confirmLabel="Delete"
        danger
        loading={remove.isLoading}
      />
    </div>
  )
}

export default EmployeeDocumentsTab
