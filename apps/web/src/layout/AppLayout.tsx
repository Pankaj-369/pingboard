import { Outlet } from 'react-router';
import { Sidebar } from './Sidebar';

/** The signed-in app: sidebar on the left (on top on small screens), page on the right. */
export function AppLayout() {
  return (
    <div className="flex min-h-screen flex-col bg-zinc-50 md:flex-row">
      <Sidebar />
      <main className="flex-1 px-6 py-8 md:px-10">
        <Outlet />
      </main>
    </div>
  );
}
