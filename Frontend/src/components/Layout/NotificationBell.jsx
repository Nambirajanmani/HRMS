import { Fragment } from 'react'
import { Menu, Transition } from '@headlessui/react'
import { Link, useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from 'react-query'
import { BellIcon } from '@heroicons/react/24/outline'
import { notificationAPI } from '../../services/api'
import { timeAgo } from '../../utils/timeAgo'

const TYPE_DOT = { LEAVE: 'bg-sky-500', PAYROLL: 'bg-emerald-500', ATTENDANCE: 'bg-amber-500', HR: 'bg-violet-500' }

// Unread count is polled every minute; the list loads when the menu opens.
const NotificationBell = () => {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { data: countRes } = useQuery('notifications-unread', notificationAPI.unreadCount, { refetchInterval: 60000, refetchOnWindowFocus: true })
  const unread = countRes?.data?.unread || 0
  const { data: listRes, isLoading, refetch } = useQuery(['notifications', 'menu'], () => notificationAPI.list({ limit: 8 }), { enabled: false })
  const items = listRes?.data?.notifications || []

  const refresh = () => {
    queryClient.invalidateQueries('notifications-unread')
    queryClient.invalidateQueries('notifications')
  }
  const markRead = useMutation((id) => notificationAPI.markRead(id), { onSuccess: refresh })
  const markAll = useMutation(() => notificationAPI.markAllRead(), { onSuccess: refresh })

  const open = (n) => {
    if (!n.isRead) markRead.mutate(n.id)
    if (n.link) navigate(n.link)
  }

  return (
    <Menu as="div" className="relative">
      <Menu.Button onClick={() => refetch()} className="relative -m-2.5 p-2.5 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-md transition-colors">
        <span className="sr-only">{unread ? `${unread} unread notifications` : 'Notifications'}</span>
        <BellIcon className="h-6 w-6" aria-hidden="true" />
        {unread > 0 && (
          <span className="absolute top-1 right-1 min-w-[1.1rem] h-[1.1rem] px-1 rounded-full bg-rose-600 text-[10px] font-semibold leading-[1.1rem] text-white text-center ring-2 ring-white" aria-hidden="true">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </Menu.Button>
      <Transition as={Fragment} enter="transition ease-out duration-100" enterFrom="transform opacity-0 scale-95" enterTo="transform opacity-100 scale-100"
        leave="transition ease-in duration-75" leaveFrom="transform opacity-100 scale-100" leaveTo="transform opacity-0 scale-95">
        <Menu.Items className="absolute right-0 z-50 mt-2 w-80 origin-top-right rounded-md bg-white shadow-lg ring-1 ring-black/5 focus:outline-none">
          <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100">
            <h3 className="text-sm font-semibold text-gray-900">Notifications</h3>
            {unread > 0 && (
              <button type="button" onClick={(e) => { e.preventDefault(); markAll.mutate() }} className="text-xs text-indigo-600 hover:text-indigo-800">Mark all read</button>
            )}
          </div>
          <div className="max-h-96 overflow-y-auto">
            {isLoading ? (
              <p className="px-4 py-6 text-center text-sm text-gray-500">Loading…</p>
            ) : items.length === 0 ? (
              <p className="px-4 py-6 text-center text-sm text-gray-500">You have no notifications.</p>
            ) : items.map((n) => (
              <Menu.Item key={n.id}>
                {({ active }) => (
                  <button type="button" onClick={() => open(n)} className={`w-full text-left px-4 py-3 border-b border-gray-50 flex gap-3 ${active ? 'bg-gray-50' : ''}`}>
                    <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${n.isRead ? 'bg-transparent' : TYPE_DOT[n.type] || 'bg-indigo-500'}`} aria-hidden="true" />
                    <span className="min-w-0">
                      <span className={`block text-sm ${n.isRead ? 'text-gray-600' : 'text-gray-900 font-medium'}`}>{n.message}</span>
                      <span className="block text-xs text-gray-500 mt-0.5">{timeAgo(n.createdAt)}{!n.isRead && <span className="sr-only"> · unread</span>}</span>
                    </span>
                  </button>
                )}
              </Menu.Item>
            ))}
          </div>
          <div className="px-4 py-2 border-t border-gray-100">
            <Link to="/notifications" className="block text-center text-sm font-medium text-indigo-600 hover:text-indigo-500">View all notifications</Link>
          </div>
        </Menu.Items>
      </Transition>
    </Menu>
  )
}

export default NotificationBell
