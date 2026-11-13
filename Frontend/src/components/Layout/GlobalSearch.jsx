import { useEffect, useRef, useState } from 'react'
import { useQuery } from 'react-query'
import { useNavigate } from 'react-router-dom'
import { MagnifyingGlassIcon, UserIcon, BuildingOfficeIcon, KeyIcon } from '@heroicons/react/24/outline'
import { searchAPI } from '../../services/api'

// Debounced value: waits until typing pauses
const useDebounced = (value, ms) => {
  const [v, setV] = useState(value)
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t) }, [value, ms])
  return v
}

const GlobalSearch = () => {
  const navigate = useNavigate()
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const boxRef = useRef(null)
  const term = useDebounced(q.trim(), 250)

  const { data, isFetching } = useQuery(['global-search', term], () => searchAPI.search(term), {
    enabled: term.length >= 2, keepPreviousData: true, staleTime: 30000
  })
  const r = data?.data
  const items = !r || term.length < 2 ? [] : [
    ...r.employees.map((e) => ({
      key: `e${e.id}`, icon: UserIcon, to: `/employees/${e.id}`,
      title: `${e.firstName} ${e.lastName}`,
      sub: [e.employeeId, e.position?.title, e.department?.name, !['ACTIVE', 'PROBATION', 'ON_LEAVE'].includes(e.employmentStatus) && e.employmentStatus.toLowerCase()].filter(Boolean).join(' · '),
      group: 'Employees'
    })),
    ...r.departments.map((d) => ({ key: `d${d.id}`, icon: BuildingOfficeIcon, to: `/departments/${d.id}`, title: d.name, sub: d.isActive ? 'Department' : 'Department · inactive', group: 'Departments' })),
    ...r.users.map((u) => ({ key: `u${u.id}`, icon: KeyIcon, to: '/users', title: u.email, sub: `${u.role.toLowerCase()} login`, group: 'User accounts' }))
  ]

  useEffect(() => { setActive(0) }, [term])
  useEffect(() => {
    const close = (e) => { if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [])

  const go = (item) => { setOpen(false); setQ(''); navigate(item.to) }
  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, items.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)) }
    else if (e.key === 'Enter' && items[active]) { e.preventDefault(); go(items[active]) }
    else if (e.key === 'Escape') setOpen(false)
  }

  const showPanel = open && q.trim().length >= 2

  return (
    <div ref={boxRef} className="relative flex flex-1 items-center max-w-md">
      <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
        <MagnifyingGlassIcon className="h-5 w-5 text-gray-400" aria-hidden="true" />
      </div>
      <input
        type="search" value={q} placeholder="Search employees, departments…"
        onChange={(e) => { setQ(e.target.value); setOpen(true) }} onFocus={() => setOpen(true)} onKeyDown={onKeyDown}
        role="combobox" aria-expanded={showPanel} aria-controls="global-search-results" aria-autocomplete="list"
        className="block w-full pl-10 pr-3 py-2 border border-gray-300 rounded-md leading-5 bg-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
      />
      {showPanel && (
        <div id="global-search-results" role="listbox" className="absolute left-0 right-0 top-full mt-1 z-50 max-h-96 overflow-y-auto rounded-md bg-white shadow-lg ring-1 ring-black/5">
          {items.length === 0 ? (
            <p className="px-4 py-3 text-sm text-gray-500">{isFetching || term !== q.trim() ? 'Searching…' : 'No matches.'}</p>
          ) : items.map((item, i) => (
            <div key={item.key}>
              {(i === 0 || items[i - 1].group !== item.group) && (
                <p className="px-4 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-wide text-gray-400">{item.group}</p>
              )}
              <button type="button" role="option" aria-selected={i === active} onMouseEnter={() => setActive(i)} onClick={() => go(item)}
                className={`w-full flex items-center gap-3 px-4 py-2 text-left ${i === active ? 'bg-indigo-50' : ''}`}>
                <item.icon className="h-4 w-4 shrink-0 text-gray-400" aria-hidden="true" />
                <span className="min-w-0">
                  <span className="block text-sm text-gray-900 truncate">{item.title}</span>
                  {item.sub && <span className="block text-xs text-gray-500 truncate">{item.sub}</span>}
                </span>
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export default GlobalSearch
