// The signed-in admin's role: "owner" (everything) or "staff" (day-to-day work).
// Owner-only buttons (removing properties / locks, deleting records and logs, data
// retention, managing admins) are hidden for staff. The server checks it too, so
// hiding a button is only for a cleaner screen, never the protection itself.
import { useEffect, useState } from 'react';

import { api } from './api';

let cached = null; // { userId, role }
const listeners = new Set();

function publish(value) {
  cached = value;
  listeners.forEach((fn) => fn(value));
}

export function setCachedRole(userId, role) {
  publish({ userId, role });
}

async function refresh() {
  const { data } = await api.get('/api/auth/user/');
  const user = data?.user;
  if (user?.id) publish({ userId: user.id, role: user.role || 'staff' });
}

export function useRole() {
  const [value, setValue] = useState(cached);

  useEffect(() => {
    listeners.add(setValue);
    refresh();
    return () => listeners.delete(setValue);
  }, []);

  const role = value?.role || null; // null while loading: owner-only buttons stay hidden
  return { role, isOwner: role === 'owner', userId: value?.userId || null };
}
