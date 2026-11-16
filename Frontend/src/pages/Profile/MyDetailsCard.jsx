import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from 'react-query'
import toast from 'react-hot-toast'
import { PencilIcon } from '@heroicons/react/24/outline'
import { employeeAPI } from '../../services/api'

const FIELDS = [
  ['phone', 'Phone', 'tel'],
  ['address', 'Address', 'text', 'sm:col-span-2'],
  ['city', 'City'], ['state', 'State'], ['country', 'Country'], ['zipCode', 'Postal code'],
  ['emergencyContactName', 'Emergency contact name'], ['emergencyContactPhone', 'Emergency contact phone', 'tel'],
  ['emergencyContactRelation', 'Relationship'],
]
const MARITAL = [['', 'Not given'], ['SINGLE', 'Single'], ['MARRIED', 'Married'], ['DIVORCED', 'Divorced'], ['WIDOWED', 'Widowed']]
const inputClass = 'mt-1 w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'

// The personal details people can keep up to date themselves. Everything else is changed by HR.
const MyDetailsCard = () => {
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState(false)
  const { data } = useQuery('my-personal-details', employeeAPI.myDetails, { retry: false })
  const d = data?.data?.details
  const save = useMutation((body) => employeeAPI.updateMyDetails(body), {
    onSuccess: (res) => { toast.success(res?.message || 'Saved'); setEditing(false); queryClient.invalidateQueries('my-personal-details') },
    onError: (err) => toast.error(err?.message || 'Could not save')
  })
  if (!d) return null

  const submit = (e) => {
    e.preventDefault()
    const f = new FormData(e.target)
    save.mutate(Object.fromEntries([...FIELDS.map(([k]) => k), 'maritalStatus', 'bio'].map((k) => [k, f.get(k) ?? ''])))
  }

  return (
    <div className="card">
      <div className="card-header flex items-center justify-between">
        <div>
          <h3 className="text-lg font-medium text-gray-900">My contact details</h3>
          <p className="text-xs text-gray-500">You can keep these up to date. For your name, date of birth, job or bank details, ask HR.</p>
        </div>
        {!editing && (
          <button type="button" onClick={() => setEditing(true)} className="inline-flex items-center gap-1 px-3 py-1.5 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">
            <PencilIcon className="h-4 w-4" aria-hidden="true" /> Edit
          </button>
        )}
      </div>
      <div className="card-content">
        {!editing ? (
          <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 text-sm">
            {FIELDS.map(([k, label, , span]) => (
              <div key={k} className={span || ''}><dt className="text-gray-500">{label}</dt><dd className="mt-0.5 text-gray-900">{d[k] || '—'}</dd></div>
            ))}
            <div><dt className="text-gray-500">Marital status</dt><dd className="mt-0.5 text-gray-900">{(MARITAL.find(([v]) => v === (d.maritalStatus || '')) || [])[1]}</dd></div>
            <div className="sm:col-span-2"><dt className="text-gray-500">About me</dt><dd className="mt-0.5 text-gray-900 whitespace-pre-line">{d.bio || '—'}</dd></div>
          </dl>
        ) : (
          <form onSubmit={submit} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {FIELDS.map(([k, label, type = 'text', span]) => (
              <label key={k} className={`block text-sm font-medium text-gray-700 ${span || ''}`}>{label}
                <input name={k} type={type} defaultValue={d[k] || ''} maxLength={k === 'address' ? 300 : 120} className={inputClass} />
              </label>
            ))}
            <label className="block text-sm font-medium text-gray-700">Marital status
              <select name="maritalStatus" defaultValue={d.maritalStatus || ''} className={inputClass}>
                {MARITAL.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
            <label className="block text-sm font-medium text-gray-700 sm:col-span-2">About me
              <textarea name="bio" rows={3} maxLength={1000} defaultValue={d.bio || ''} className={inputClass} />
            </label>
            <div className="sm:col-span-2 flex justify-end gap-2">
              <button type="button" onClick={() => setEditing(false)} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancel</button>
              <button type="submit" disabled={save.isLoading} className="px-4 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">{save.isLoading ? 'Saving…' : 'Save'}</button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}

export default MyDetailsCard
