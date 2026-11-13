import { useState } from 'react'
import Modal from './Modal'

/**
 * Confirmation dialog for risky actions (deactivate, approve payroll, delete...).
 *
 *   <ConfirmDialog
 *     open={open} onClose={...} onConfirm={(reason) => ...}
 *     title="Deactivate employee?" message="They will no longer be able to log in."
 *     confirmLabel="Deactivate" danger requireReason
 *   />
 *
 * requireReason: shows a text box; confirm stays disabled until a reason is typed.
 * The reason is passed to onConfirm so it can be sent to the server and audited.
 */
const ConfirmDialog = ({
  open,
  onClose,
  onConfirm,
  title = 'Are you sure?',
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
  requireReason = false,
  reasonLabel = 'Reason',
  loading = false
}) => {
  const [reason, setReason] = useState('')

  const close = () => {
    setReason('')
    onClose?.()
  }

  const confirm = async () => {
    await onConfirm?.(reason.trim())
    setReason('')
  }

  const disabled = loading || (requireReason && !reason.trim())

  return (
    <Modal open={open} onClose={close} title={title} size="sm">
      <div className="space-y-4">
        {message && <p className="text-sm text-gray-600">{message}</p>}
        {requireReason && (
          <div>
            <label htmlFor="confirm-reason" className="block text-sm font-medium text-gray-700 mb-1">
              {reasonLabel} <span className="text-red-600">*</span>
            </label>
            <textarea
              id="confirm-reason"
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
            />
          </div>
        )}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={close}
            className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={confirm}
            disabled={disabled}
            className={`px-4 py-2 text-sm rounded-md text-white disabled:opacity-50 ${danger ? 'bg-red-600 hover:bg-red-700' : 'bg-indigo-600 hover:bg-indigo-700'}`}
          >
            {loading ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  )
}

export default ConfirmDialog
