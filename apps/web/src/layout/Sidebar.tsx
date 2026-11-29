import { NavLink } from 'react-router';
import { Logo } from '../components/Logo';
import { UserMenu } from './UserMenu';

const NAV_ITEMS = [
  { to: '/monitors', label: 'Monitors' },
  { to: '/alerts', label: 'Alerts' },
  { to: '/settings', label: 'Settings' },
] as const;

export function Sidebar() {
  return (
    <aside className="flex flex-col gap-6 border-b border-zinc-200 bg-white p-4 md:w-60 md:border-r md:border-b-0">
      <Logo className="px-2" />
      <nav aria-label="Main" className="flex gap-1 md:flex-1 md:flex-col">
        {NAV_ITEMS.map(({ to, label }) => (
          <NavLink
            key={to}
            to={to}
            className={({ isActive }) =>
              `rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                isActive
                  ? 'bg-accent-50 text-accent-700'
                  : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900'
              }`
            }
          >
            {label}
          </NavLink>
        ))}
      </nav>
      <UserMenu />
    </aside>
  );
}
