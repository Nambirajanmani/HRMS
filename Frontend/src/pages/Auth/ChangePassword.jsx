import { useState } from 'react'
import { useForm } from 'react-hook-form'
import toast from 'react-hot-toast'
import { useAuth } from '../../contexts/AuthContext'
import { authAPI } from '../../services/api'
import LoadingSpinner from '../../components/UI/LoadingSpinner'

// Shown on first login (temporary password) and usable from the profile page.
const ChangePassword = ({ forced = false, onDone }) => {
  const { updateSession, logout } = useAuth()
  const [saving, setSaving] = useState(false)
  const { register, handleSubmit, watch, reset, formState: { errors } } = useForm()

  const onSubmit = async ({ currentPassword, newPassword }) => {
    setSaving(true)
    try {
      const res = await authAPI.changePassword({ currentPassword, newPassword })
      updateSession(res.data)
      toast.success('Password changed')
      reset()
      onDone?.()
    } catch (err) {
      toast.error(err?.message || 'Could not change password')
    } finally {
      setSaving(false)
    }
  }

  const inputClass = 'w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'

  const form = (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="currentPassword">
          {forced ? 'Temporary password' : 'Current password'}
        </label>
        <input id="currentPassword" type="password" autoComplete="current-password" className={inputClass}
          {...register('currentPassword', { required: 'Required' })} />
        {errors.currentPassword && <p className="mt-1 text-sm text-red-600">{errors.currentPassword.message}</p>}
      </div>
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="newPassword">New password</label>
        <input id="newPassword" type="password" autoComplete="new-password" className={inputClass}
          {...register('newPassword', {
            required: 'Required',
            minLength: { value: 8, message: 'At least 8 characters' },
            validate: (v) => (/[A-Za-z]/.test(v) && /\d/.test(v)) || 'Use letters and numbers'
          })} />
        {errors.newPassword && <p className="mt-1 text-sm text-red-600">{errors.newPassword.message}</p>}
      </div>
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="confirmPassword">Confirm new password</label>
        <input id="confirmPassword" type="password" autoComplete="new-password" className={inputClass}
          {...register('confirmPassword', {
            validate: (v) => v === watch('newPassword') || 'Passwords do not match'
          })} />
        {errors.confirmPassword && <p className="mt-1 text-sm text-red-600">{errors.confirmPassword.message}</p>}
      </div>
      <div className="flex items-center justify-between pt-2">
        {forced ? (
          <button type="button" onClick={logout} className="text-sm text-gray-600 hover:text-gray-900">
            Sign out
          </button>
        ) : <span />}
        <button type="submit" disabled={saving}
          className="inline-flex items-center px-4 py-2 rounded-md bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 disabled:opacity-60">
          {saving && <LoadingSpinner size="sm" className="mr-2 text-white" />}
          Change password
        </button>
      </div>
    </form>
  )

  if (!forced) return form

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 p-4">
      <div className="w-full max-w-md bg-white rounded-lg shadow p-6">
        <h1 className="text-xl font-semibold text-gray-900">Set a new password</h1>
        <p className="mt-1 mb-6 text-sm text-gray-600">
          You signed in with a temporary password. Choose your own password to continue.
        </p>
        {form}
      </div>
    </div>
  )
}

export default ChangePassword
