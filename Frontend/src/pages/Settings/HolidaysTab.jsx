import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from 'react-query'
import toast from 'react-hot-toast'
import { PlusIcon, PencilSquareIcon, TrashIcon, DocumentDuplicateIcon } from '@heroicons/react/24/outline'
import { holidayAPI } from '../../services/api'
import Modal from '../../components/UI/Modal'
import ConfirmDialog from '../../components/UI/ConfirmDialog'
import LoadingSpinner from '../../components/UI/LoadingSpinner'

const inputClass = 'w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'
const fmt = (iso) => new Date(iso).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

const HolidaysTab = ({ canEdit }) => {
  const queryClient = useQueryClient()
  const thisYear = new Date().getFullYear()
  const [year, setYear] = useState(thisYear)
  const [editing, setEditing] = useState(null) // null | {} (new) | holiday
  const [deleting, setDeleting] = useState(null)
  const [confirmCopy, setConfirmCopy] = useState(false)

  const { data, isLoading } = useQuery(['holidays', year], () => holidayAPI.getByYear(year))
  const holidays = data?.data?.holidays || []
  const refresh = () => queryClient.invalidateQueries('holidays')

  const save = useMutation(
    (form) => (form.id ? holidayAPI.update(form.id, form.payload) : holidayAPI.create(form.payload)),
    {
      onSuccess: () => { toast.success('Holiday saved'); setEditing(null); refresh() },
      onError: (err) => toast.error(err?.message || 'Could not save holiday')
    }
  )
  const remove = useMutation((id) => holidayAPI.delete(id), {
    onSuccess: () => { toast.success('Holiday removed'); setDeleting(null); refresh() },
    onError: (err) => toast.error(err?.message || 'Could not remove holiday')
  })
  const copy = useMutation(() => holidayAPI.copyYear(year - 1, year), {
    onSuccess: (res) => { toast.success(res?.message || 'Copied'); setConfirmCopy(false); refresh() },
    onError: (err) => toast.error(err?.message || 'Could not copy holidays')
  })

  const onSubmit = (e) => {
    e.preventDefault()
    const fd = new FormData(e.target)
    save.mutate({
      id: editing?.id,
      payload: {
        name: fd.get('name'),
        date: fd.get('date'),
        isOptional: fd.get('isOptional') === 'on',
        description: fd.get('description') || null
      }
    })
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <label htmlFor="holiday-year" className="text-sm text-gray-700">Year</label>
          <select id="holiday-year" value={year} onChange={(e) => setYear(Number(e.target.value))} className="px-3 py-2 border border-gray-300 rounded-md text-sm">
            {[thisYear - 1, thisYear, thisYear + 1, thisYear + 2].map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
          <span className="text-sm text-gray-500">{holidays.length} holiday(s)</span>
        </div>
        {canEdit && (
          <div className="flex gap-2">
            <button type="button" onClick={() => setConfirmCopy(true)}
              className="inline-flex items-center px-3 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">
              <DocumentDuplicateIcon className="h-4 w-4 mr-1" /> Copy from {year - 1}
            </button>
            <button type="button" onClick={() => setEditing({})}
              className="inline-flex items-center px-3 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700">
              <PlusIcon className="h-4 w-4 mr-1" /> Add holiday
            </button>
          </div>
        )}
      </div>

      {isLoading ? (
        <div className="py-10 flex justify-center"><LoadingSpinner /></div>
      ) : holidays.length === 0 ? (
        <p className="py-10 text-center text-sm text-gray-500">No holidays set for {year}.</p>
      ) : (
        <div className="overflow-x-auto border border-gray-200 rounded-md">
          <table className="min-w-full divide-y divide-gray-200 text-sm">
            <thead className="bg-gray-50">
              <tr>
                <th className="px-4 py-2 text-left font-medium text-gray-600">Date</th>
                <th className="px-4 py-2 text-left font-medium text-gray-600">Holiday</th>
                <th className="px-4 py-2 text-left font-medium text-gray-600">Type</th>
                {canEdit && <th className="px-4 py-2" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {holidays.map((h) => (
                <tr key={h.id}>
                  <td className="px-4 py-2 whitespace-nowrap text-gray-900">{fmt(h.date)}</td>
                  <td className="px-4 py-2 text-gray-900">
                    {h.name}
                    {h.description && <div className="text-xs text-gray-500">{h.description}</div>}
                  </td>
                  <td className="px-4 py-2 text-gray-600">{h.isOptional ? 'Optional' : 'Company holiday'}</td>
                  {canEdit && (
                    <td className="px-4 py-2 text-right whitespace-nowrap">
                      <button type="button" onClick={() => setEditing(h)} className="p-1 text-gray-500 hover:text-indigo-600" title="Edit">
                        <PencilSquareIcon className="h-4 w-4" />
                      </button>
                      <button type="button" onClick={() => setDeleting(h)} className="p-1 text-gray-500 hover:text-red-600" title="Remove">
                        <TrashIcon className="h-4 w-4" />
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal open={!!editing} onClose={() => setEditing(null)} title={editing?.id ? 'Edit holiday' : 'Add holiday'} size="sm">
        {editing && (
          <form onSubmit={onSubmit} className="space-y-4">
            <div>
              <label htmlFor="h-name" className="block text-sm font-medium text-gray-700 mb-1">Name</label>
              <input id="h-name" name="name" required maxLength={100} defaultValue={editing.name || ''} className={inputClass} />
            </div>
            <div>
              <label htmlFor="h-date" className="block text-sm font-medium text-gray-700 mb-1">Date</label>
              <input id="h-date" name="date" type="date" required
                defaultValue={editing.date ? editing.date.slice(0, 10) : `${year}-01-01`} className={inputClass} />
            </div>
            <div>
              <label htmlFor="h-desc" className="block text-sm font-medium text-gray-700 mb-1">Description (optional)</label>
              <input id="h-desc" name="description" maxLength={300} defaultValue={editing.description || ''} className={inputClass} />
            </div>
            <label className="inline-flex items-center gap-2 text-sm text-gray-700">
              <input type="checkbox" name="isOptional" defaultChecked={!!editing.isOptional} className="h-4 w-4 rounded border-gray-300 text-indigo-600" />
              Optional holiday (employees may choose to take it)
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEditing(null)} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancel</button>
              <button type="submit" disabled={save.isLoading} className="px-4 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">
                {save.isLoading ? 'Saving…' : 'Save'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        onConfirm={() => remove.mutate(deleting.id)}
        title="Remove holiday?"
        message={deleting && `${deleting.name} on ${fmt(deleting.date)} will be removed from the ${year} list.`}
        confirmLabel="Remove"
        danger
        loading={remove.isLoading}
      />
      <ConfirmDialog
        open={confirmCopy}
        onClose={() => setConfirmCopy(false)}
        onConfirm={() => copy.mutate()}
        title={`Copy ${year - 1} holidays into ${year}?`}
        message="Holidays are copied to the same day and month. Dates already in the list are skipped. Check festivals whose date changes every year."
        confirmLabel="Copy"
        loading={copy.isLoading}
      />
    </div>
  )
}

export default HolidaysTab
