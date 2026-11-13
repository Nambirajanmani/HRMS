import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from 'react-query'
import { useNavigate } from 'react-router-dom'
import { notificationAPI } from '../../services/api'
import LoadingSpinner from '../../components/UI/LoadingSpinner'
import Pagination from '../../components/UI/Pagination'
import { timeAgo } from '../../utils/timeAgo'

// Every user's own notifications (leave decisions, payslips, requests waiting for approval)
const Notifications = () => {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [page, setPage] = useState(1)
  const [unreadOnly, setUnreadOnly] = useState(false)
  const limit = 20
  const { data, isLoading } = useQuery(['notifications', 'page', page, unreadOnly], () => notificationAPI.list({ page, limit, unreadOnly }), { keepPreviousData: true })
  const items = data?.data?.notifications || []
  const unread = data?.data?.unread || 0
  const pagination = data?.data?.pagination

  const refresh = () => { queryClient.invalidateQueries('notifications'); queryClient.invalidateQueries('notifications-unread') }
  const markRead = useMutation((id) => notificationAPI.markRead(id), { onSuccess: refresh })
  const markAll = useMutation(() => notificationAPI.markAllRead(), { onSuccess: refresh })

  return (
    <div className="space-y-6 max-w-3xl">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Notifications</h1>
          <p className="mt-1 text-sm text-gray-600">{unread ? `${unread} unread` : 'All read'}</p>
        </div>
        <div className="flex items-center gap-4">
          <label className="flex items-center gap-2 text-sm text-gray-700">
            <input type="checkbox" className="rounded border-gray-300 text-indigo-600" checked={unreadOnly} onChange={(e) => { setUnreadOnly(e.target.checked); setPage(1) }} />
            Unread only
          </label>
          {unread > 0 && (
            <button type="button" onClick={() => markAll.mutate()} disabled={markAll.isLoading}
              className="px-3 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-50">Mark all read</button>
          )}
        </div>
      </div>
      <div className="bg-white rounded-lg border border-gray-200 shadow-sm overflow-hidden">
        {isLoading ? <div className="py-16 flex justify-center"><LoadingSpinner /></div> : items.length === 0 ? (
          <p className="py-16 text-center text-sm text-gray-500">{unreadOnly ? 'No unread notifications.' : 'You have no notifications yet.'}</p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {items.map((n) => (
              <li key={n.id} className="flex items-start gap-3 px-5 py-4">
                <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${n.isRead ? 'bg-gray-200' : 'bg-indigo-500'}`} aria-hidden="true" />
                <div className="flex-1 min-w-0">
                  <p className={`text-sm ${n.isRead ? 'text-gray-600' : 'text-gray-900 font-medium'}`}>{n.message}</p>
                  <p className="text-xs text-gray-500 mt-0.5">{timeAgo(n.createdAt)}{n.type ? ` · ${n.type.toLowerCase()}` : ''}</p>
                </div>
                <div className="flex shrink-0 gap-3 text-sm">
                  {n.link && <button type="button" onClick={() => { if (!n.isRead) markRead.mutate(n.id); navigate(n.link) }} className="text-indigo-600 hover:text-indigo-800">Open</button>}
                  {!n.isRead && <button type="button" onClick={() => markRead.mutate(n.id)} className="text-gray-500 hover:text-gray-800">Mark read</button>}
                </div>
              </li>
            ))}
          </ul>
        )}
        {pagination && pagination.pages > 1 && (
          <div className="border-t border-gray-100 px-4 py-3">
            <Pagination currentPage={page} totalPages={pagination.pages} totalItems={pagination.total} itemsPerPage={limit} onPageChange={setPage} />
          </div>
        )}
      </div>
    </div>
  )
}

export default Notifications
