// Is a property free, booked or in use right now? Worked out from its guests:
//   OCCUPIED  - a guest is checked in
//   RESERVED  - a guest is booked (reserved) and has not checked out yet
//   AVAILABLE - nobody is staying or booked
export const PROPERTY_STATUS = {
  occupied: { key: 'occupied', label: 'OCCUPIED', icon: 'person', color: '#b42318', bg: 'rgba(180,35,24,0.12)' },
  reserved: { key: 'reserved', label: 'RESERVED', icon: 'calendar', color: '#b26a00', bg: 'rgba(178,106,0,0.14)' },
  available: { key: 'available', label: 'AVAILABLE', icon: 'checkmark-circle', color: '#2e7d32', bg: 'rgba(46,125,50,0.13)' },
};

function guestName(guest) {
  return `${guest.first_name || ''} ${guest.last_name || ''}`.trim() || 'Guest';
}

function shortDate(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-PH', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
}

// Returns { status, detail } for one property.
export function propertyStatus(propertyId, guests = [], now = new Date()) {
  const mine = guests.filter((g) => g.property_id === propertyId);
  const staying = mine.find((g) => g.status === 'checked_in');
  if (staying) {
    return {
      status: PROPERTY_STATUS.occupied,
      detail: `${guestName(staying)} until ${shortDate(staying.check_out)}`,
    };
  }
  const booked = mine
    .filter((g) => g.status === 'reserved' && (!g.check_out || new Date(g.check_out) > now))
    .sort((a, b) => new Date(a.check_in || 0) - new Date(b.check_in || 0));
  if (booked.length) {
    const next = booked[0];
    const more = booked.length > 1 ? ` (+${booked.length - 1} more)` : '';
    return {
      status: PROPERTY_STATUS.reserved,
      detail: `${guestName(next)} checks in ${shortDate(next.check_in)}${more}`,
    };
  }
  return { status: PROPERTY_STATUS.available, detail: 'Free for rental' };
}

// Counts per status, e.g. { occupied: 1, reserved: 2, available: 3 }.
export function statusCounts(properties = [], guests = []) {
  const counts = { occupied: 0, reserved: 0, available: 0 };
  properties.forEach((p) => {
    counts[propertyStatus(p.id, guests).status.key] += 1;
  });
  return counts;
}
