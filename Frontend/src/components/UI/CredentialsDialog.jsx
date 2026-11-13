import toast from 'react-hot-toast'
import Modal from './Modal'

/**
 * Shows a temporary password exactly once (after approve / enable / reset / create).
 *   credentials: { email, password, emailSent? } | null
 */
const CredentialsDialog = ({ credentials, onClose, title = 'Temporary password' }) => (
  <Modal open={!!credentials} onClose={onClose} title={title} size="sm">
    {credentials && (
      <div className="space-y-4 text-sm">
        <p className="text-gray-700">
          {credentials.emailSent
            ? 'These details were also emailed to the user.'
            : 'Share these details with the user securely. The password will not be shown again.'}
          {' '}They must choose their own password when they first sign in.
        </p>
        <div className="rounded-md bg-gray-50 border border-gray-200 p-3 font-mono space-y-1 break-all">
          <div>Email: {credentials.email}</div>
          <div>Password: {credentials.password}</div>
        </div>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(`Email: ${credentials.email}\nPassword: ${credentials.password}`)
              toast.success('Copied')
            }}
            className="px-3 py-2 rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50"
          >
            Copy
          </button>
          <button type="button" onClick={onClose} className="px-3 py-2 rounded-md bg-indigo-600 text-white hover:bg-indigo-700">
            Done
          </button>
        </div>
      </div>
    )}
  </Modal>
)

export default CredentialsDialog
