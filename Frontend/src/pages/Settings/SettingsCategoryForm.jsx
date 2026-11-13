import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQueryClient } from 'react-query'
import toast from 'react-hot-toast'
import { settingsAPI } from '../../services/api'
import LoadingSpinner from '../../components/UI/LoadingSpinner'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const OPTION_LABELS = {
  WORKING_DAYS: 'Working days in the month',
  CALENDAR_DAYS: 'Calendar days in the month',
  MONTHLY: 'Monthly'
}

const inputClass = 'w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'

/**
 * Renders and saves every setting of one category, using the definitions sent by the server
 * (Backend/src/services/settingsStore.js), so new rules appear here without frontend changes.
 */
const SettingsCategoryForm = ({ category, definitions, values, canEdit }) => {
  const queryClient = useQueryClient()
  const fields = useMemo(() => definitions.filter((d) => d.category === category), [definitions, category])
  const initial = useMemo(() => Object.fromEntries(fields.map((f) => [f.key, values[f.key]])), [fields, values])

  const [form, setForm] = useState(initial)
  const [errors, setErrors] = useState({})
  useEffect(() => { setForm(initial); setErrors({}) }, [initial])

  const dirtyKeys = fields.map((f) => f.key).filter((k) => JSON.stringify(form[k]) !== JSON.stringify(initial[k]))

  const save = useMutation(() => settingsAPI.update(Object.fromEntries(dirtyKeys.map((k) => [k, form[k]]))), {
    onSuccess: (res) => {
      toast.success(res?.message || 'Saved')
      setErrors({})
      queryClient.invalidateQueries('settings')
    },
    onError: (err) => {
      const fieldErrors = Object.fromEntries((err?.errors || []).map((e) => [e.field, e.message]))
      setErrors(fieldErrors)
      toast.error(err?.message || 'Could not save settings')
    }
  })

  const set = (key, value) => setForm((prev) => ({ ...prev, [key]: value }))

  const renderInput = (f) => {
    const value = form[f.key]
    const common = { id: f.key, disabled: !canEdit }
    switch (f.type) {
      case 'textarea':
        return <textarea {...common} rows={3} className={inputClass} value={value ?? ''} onChange={(e) => set(f.key, e.target.value)} />
      case 'number':
        return (
          <input {...common} type="number" step="any" className={inputClass} value={value ?? ''}
            onChange={(e) => set(f.key, e.target.value === '' ? '' : Number(e.target.value))} />
        )
      case 'time':
        return <input {...common} type="time" className={inputClass} value={value ?? ''} onChange={(e) => set(f.key, e.target.value)} />
      case 'boolean':
        return (
          <label className="inline-flex items-center gap-2 text-sm text-gray-700">
            <input {...common} type="checkbox" className="h-4 w-4 rounded border-gray-300 text-indigo-600"
              checked={!!value} onChange={(e) => set(f.key, e.target.checked)} />
            {value ? 'Yes' : 'No'}
          </label>
        )
      case 'month':
        return (
          <select {...common} className={inputClass} value={value} onChange={(e) => set(f.key, Number(e.target.value))}>
            {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
          </select>
        )
      case 'select':
        return (
          <select {...common} className={inputClass} value={value} onChange={(e) => set(f.key, e.target.value)}>
            {f.options.map((o) => <option key={o} value={o}>{OPTION_LABELS[o] || o}</option>)}
          </select>
        )
      case 'weekdays':
        return (
          <div className="flex flex-wrap gap-2">
            {WEEKDAYS.map((d, i) => {
              const on = (value || []).includes(i)
              return (
                <button key={d} type="button" disabled={!canEdit}
                  onClick={() => set(f.key, on ? value.filter((x) => x !== i) : [...(value || []), i].sort())}
                  className={`px-3 py-1.5 rounded-md text-sm border ${on ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'} disabled:opacity-60`}>
                  {d}
                </button>
              )
            })}
          </div>
        )
      default:
        return <input {...common} type="text" className={inputClass} value={value ?? ''} onChange={(e) => set(f.key, e.target.value)} />
    }
  }

  return (
    <form
      onSubmit={(e) => { e.preventDefault(); if (dirtyKeys.length) save.mutate() }}
      className="space-y-5"
    >
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {fields.map((f) => (
          <div key={f.key} className={f.type === 'textarea' || f.type === 'weekdays' ? 'md:col-span-2' : ''}>
            <label htmlFor={f.key} className="block text-sm font-medium text-gray-700 mb-1">{f.label}</label>
            {renderInput(f)}
            {errors[f.key]
              ? <p className="mt-1 text-sm text-red-600">{errors[f.key]}</p>
              : f.help && <p className="mt-1 text-xs text-gray-500">{f.help}</p>}
          </div>
        ))}
      </div>

      {canEdit && (
        <div className="flex items-center justify-end gap-3 pt-4 border-t border-gray-100">
          {dirtyKeys.length > 0 && (
            <>
              <span className="text-sm text-gray-500">{dirtyKeys.length} unsaved change(s)</span>
              <button type="button" onClick={() => { setForm(initial); setErrors({}) }}
                className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">
                Discard
              </button>
            </>
          )}
          <button type="submit" disabled={!dirtyKeys.length || save.isLoading}
            className="inline-flex items-center px-4 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">
            {save.isLoading && <LoadingSpinner size="sm" className="mr-2 text-white" />}
            Save changes
          </button>
        </div>
      )}
    </form>
  )
}

export default SettingsCategoryForm
