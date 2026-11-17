import React, {
  useEffect,
  useMemo,
  useState,
} from 'react';

import {
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  LayoutAnimation,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { Ionicons } from '@expo/vector-icons';
import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker';

import {
  api,
  getErrorMessage,
} from '../lib/api';

import { useTheme } from '../context/ThemeContext';
import { useRole } from '../lib/useRole';
import { PageTitle } from '../components/PageTitle';
import { ComplaintsList } from './ComplaintsScreen';
import ReceiptViewer from '../components/ReceiptViewer';

// Months to keep a checked-out guest's record before it is deleted.
// 36 months (3 years) is the default.
const RETENTION_OPTIONS = [
  6,
  12,
  24,
  36,
];

const SORT_OPTIONS = [
  { key: 'name', label: 'Name A-Z', icon: 'text-outline' },
  { key: 'checkin', label: 'Check-in', icon: 'calendar-outline' },
  { key: 'recent', label: 'Newest', icon: 'time-outline' },
];

const PAYMENT_OPTIONS = [
  'pending',
  'partial',
  'paid',
];

const STATUS_OPTIONS = [
  {
    value: 'reserved',
    label: 'Reserved',
  },
  {
    value: 'checked_in',
    label: 'Check In Now',
  },
];

function formatDate(dateString) {
  if (!dateString) return '—';

  const date = new Date(dateString);

  if (Number.isNaN(date.getTime())) {
    return '—';
  }

  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function formatDateTime(dateString) {
  if (!dateString) return '—';

  const date = new Date(dateString);

  if (Number.isNaN(date.getTime())) {
    return '—';
  }

  return date.toLocaleString('en-US', {
    hour12: true,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function addMonths(date, months) {
  const result = new Date(date);

  result.setMonth(
    result.getMonth() + months
  );

  return result;
}

function generateBookingReference() {
  const date = new Date();

  const year = date.getFullYear();

  const month = String(
    date.getMonth() + 1
  ).padStart(2, '0');

  const day = String(
    date.getDate()
  ).padStart(2, '0');

  const random = Math.random()
    .toString(36)
    .substring(2, 6)
    .toUpperCase();

  return `SEC-${year}${month}${day}-${random}`;
}

function getGuestName(guest) {
  const first = guest.first_name || '';
  const last = guest.last_name || '';

  const name =
    `${first} ${last}`.trim();

  return name || 'Unnamed Guest';
}

function getDaysRemaining(dateString) {
  if (!dateString) return null;

  const target = new Date(dateString);
  const now = new Date();

  const difference =
    target.getTime() -
    now.getTime();

  return Math.ceil(
    difference /
      (1000 * 60 * 60 * 24)
  );
}

export default function GuestsScreen() {
  const {
    colors,
    isDark,
  } = useTheme();
  const { isOwner } = useRole(); // only owners may delete guest records

  const styles = useMemo(
    () =>
      createStyles(
        colors,
        isDark
      ),
    [colors, isDark]
  );

  const [loading, setLoading] =
    useState(true);

  const [saving, setSaving] =
    useState(false);

  const [guests, setGuests] =
    useState([]);

  const [properties, setProperties] =
    useState([]);

  const [units, setUnits] =
    useState([]);

  const [
    selectedSection,
    setSelectedSection,
  ] = useState('current');

  // Guest list: which card is open, search text and sort order.
  const [expandedId, setExpandedId] = useState(null);
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState('name');
  const [openComplaints, setOpenComplaints] = useState(0);

  useEffect(() => {
    const loadComplaintCount = async () => {
      const { data, error } = await api.from('complaints').select('id, status');
      if (!error) {
        setOpenComplaints((data || []).filter((c) => c.status !== 'resolved').length);
      }
    };
    loadComplaintCount();
    const channel = api
      .channel('guests-complaint-count')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'complaints' }, loadComplaintCount)
      .subscribe();
    return () => api.removeChannel(channel);
  }, []);

  const [
    drawerVisible,
    setDrawerVisible,
  ] = useState(false);

  const [
    registerVisible,
    setRegisterVisible,
  ] = useState(false);

  const [
    propertyPickerVisible,
    setPropertyPickerVisible,
  ] = useState(false);

  const [
    unitPickerVisible,
    setUnitPickerVisible,
  ] = useState(false);

  // Guest whose property is being assigned or changed (form guests who chose "Not sure").
  const [assignGuest, setAssignGuest] = useState(null);

  const [
    paymentPickerVisible,
    setPaymentPickerVisible,
  ] = useState(false);

  const [
    statusPickerVisible,
    setStatusPickerVisible,
  ] = useState(false);

  const [
    retentionVisible,
    setRetentionVisible,
  ] = useState(false);

  const [
    retentionMonths,
    setRetentionMonths,
  ] = useState(36);

  const [
    savingRetention,
    setSavingRetention,
  ] = useState(false);

  const [form, setForm] = useState({
    firstName: '',
    lastName: '',
    email: '',
    phone: '',
    address: '',
    propertyId: '',
    unitId: '',
    checkIn: null,
    checkOut: null,
    paymentStatus: 'pending',
    status: 'reserved',
    notes: '',
  });

  const [
    selectedPropertyName,
    setSelectedPropertyName,
  ] = useState('');

  const [
    selectedUnitName,
    setSelectedUnitName,
  ] = useState('');

  const [
    errorMessage,
    setErrorMessage,
  ] = useState('');

  useEffect(() => {
    loadData();
    loadRetentionSetting();

    const channel = api
      .channel(
        'guests-screen-realtime'
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'guests',
        },
        () => {
          loadGuests();
        }
      )
      .subscribe(
        (status, error) => {
          console.log(
            'Guests realtime status:',
            status,
            error || ''
          );
        }
      );

    return () => {
      api.removeChannel(
        channel
      );
    };
  }, []);

  async function loadData() {
    setLoading(true);

    await loadGuests();

    setLoading(false);

    loadProperties();
    loadUnits();
  }

  async function loadGuests() {
    try {
      // Let the server check guests in/out now (normally done every minute by the server
      // check), so overdue guests never stay "checked in" here. Errors are ignored.
      await api.post('/api/guests/refresh/');

      const {
        data,
        error,
      } = await api
        .from('guests')
        .select('*')
        .order(
          'created_at',
          {
            ascending: false,
          }
        );

      if (error) {
        console.error(
          'Load guests error:',
          error
        );

        setErrorMessage(
          getErrorMessage(
            error
          )
        );

        setGuests([]);

        return;
      }

      setGuests(data || []);
      setErrorMessage('');
    } catch (error) {
      console.error(
        'Unexpected load guests error:',
        error
      );

      setGuests([]);

      setErrorMessage(
        getErrorMessage(
          error
        )
      );
    }
  }

  async function loadProperties() {
    const {
      data,
      error,
    } = await api
      .from('properties')
      .select(
        'id, name, address'
      )
      .order('name', {
        ascending: true,
      });

    if (error) {
      console.error(
        'Load properties error:',
        error
      );

      return;
    }

    setProperties(data || []);
  }

  async function loadUnits() {
    const {
      data,
      error,
    } = await api
      .from('property_units')
      .select('*')
      .order(
        'created_at',
        {
          ascending: true,
        }
      );

    if (error) {
      console.error(
        'Load units error:',
        error
      );

      return;
    }

    setUnits(data || []);
  }

  async function loadRetentionSetting() {
    const {
      data: {
        user,
      },
    } =
      await api.auth.getUser();

    if (!user) return;

    const {
      data,
      error,
    } = await api
      .from('admin_settings')
      .select(
        'guest_data_retention_months'
      )
      .eq(
        'admin_id',
        user.id
      )
      .maybeSingle();

    if (error) {
      console.error(
        'Load retention setting error:',
        error
      );

      return;
    }

    if (
      data?.guest_data_retention_months
    ) {
      setRetentionMonths(
        Math.max(
          1,
          Number(
            data.guest_data_retention_months
          )
        )
      );
    }
  }

  async function saveRetention(
    months
  ) {
    const safeMonths =
      Math.max(
        1,
        Number(months)
      );

    setSavingRetention(true);

    try {
      const {
        data: {
          user,
        },
      } =
        await api.auth.getUser();

      if (!user) {
        throw new Error(
          'You are not logged in.'
        );
      }

      const {
        error,
      } = await api
        .from('admin_settings')
        .upsert(
          {
            admin_id: user.id,
            guest_data_retention_months:
              safeMonths,
          },
          {
            onConflict:
              'admin_id',
          }
        );

      if (error) {
        console.error(
          'Save retention error:',
          error
        );

        throw error;
      }

      setRetentionMonths(
        safeMonths
      );

      setRetentionVisible(
        false
      );

      Alert.alert(
        'Retention Updated',
        `Checked-out guest records will be retained for ${safeMonths} month${
          safeMonths === 1
            ? ''
            : 's'
        }.`
      );
    } catch (error) {
      Alert.alert(
        'Unable to Save',
        getErrorMessage(
          error
        )
      );
    } finally {
      setSavingRetention(
        false
      );
    }
  }

  function resetForm() {
    setForm({
      firstName: '',
      lastName: '',
      email: '',
      phone: '',
      address: '',
      propertyId: '',
      unitId: '',
      checkIn: null,
      checkOut: null,
      paymentStatus:
        'pending',
      status: 'reserved',
      notes: '',
    });

    setSelectedPropertyName(
      ''
    );

    setSelectedUnitName(
      ''
    );

    setErrorMessage('');
  }

  function openRegistration() {
    resetForm();

    setRegisterVisible(
      true
    );
  }

  function updateForm(
    field,
    value
  ) {
    setForm((current) => ({
      ...current,
      [field]: value,
    }));
  }

  function selectProperty(
    property
  ) {
    updateForm(
      'propertyId',
      property.id
    );

    updateForm(
      'unitId',
      ''
    );

    setSelectedPropertyName(
      property.name ||
        property.address ||
        'Property'
    );

    setSelectedUnitName('');

    setPropertyPickerVisible(
      false
    );
  }

  function selectUnit(unit) {
    updateForm(
      'unitId',
      unit.id
    );

    setSelectedUnitName(
      unit.name ||
        unit.unit_name ||
        unit.unit_number ||
        unit.number ||
        `Unit ${
          unit.id?.slice(
            0,
            6
          ) || ''
        }`
    );

    setUnitPickerVisible(
      false
    );
  }

  const availableUnits =
    useMemo(() => {
      if (!form.propertyId) {
        return [];
      }

      return units.filter(
        (unit) =>
          unit.property_id ===
          form.propertyId
      );
    }, [
      units,
      form.propertyId,
    ]);

  async function registerGuest() {
    setErrorMessage('');

    if (!form.firstName.trim()) {
      Alert.alert(
        'Missing Information',
        'Enter the guest first name.'
      );
      return;
    }

    if (!form.lastName.trim()) {
      Alert.alert(
        'Missing Information',
        'Enter the guest last name.'
      );
      return;
    }

    if (!form.propertyId) {
      Alert.alert(
        'Missing Property',
        'Please select a property.'
      );
      return;
    }

    if (!form.checkIn) {
      Alert.alert(
        'Missing Check-in',
        'Choose the check-in date and time.'
      );
      return;
    }

    if (!form.checkOut) {
      Alert.alert(
        'Missing Check-out',
        'Choose the check-out date and time.'
      );
      return;
    }

    const checkInDate = new Date(
      form.checkIn
    );

    const checkOutDate = new Date(
      form.checkOut
    );

    if (
      Number.isNaN(
        checkInDate.getTime()
      ) ||
      Number.isNaN(
        checkOutDate.getTime()
      )
    ) {
      Alert.alert(
        'Invalid Date',
        'Choose the date and time again.'
      );
      return;
    }

    if (checkOutDate <= checkInDate) {
      Alert.alert(
        'Invalid Dates',
        'Check-out must be after check-in.'
      );
      return;
    }

    setSaving(true);

    try {
      const {
        data: { user },
      } =
        await api.auth.getUser();

      if (!user) {
        throw new Error(
          'You are not logged in.'
        );
      }

      const bookingReference =
        generateBookingReference();

      const now =
        new Date().toISOString();

      const isCheckedIn =
        form.status === 'checked_in';

      const {
        data,
        error,
      } = await api
        .from('guests')
        .insert({
          property_id:
            form.propertyId || null,

          unit_id:
            form.unitId || null,

          created_by:
            user.id,

          first_name:
            form.firstName.trim(),

          last_name:
            form.lastName.trim(),

          email:
            form.email.trim() || null,

          phone:
            form.phone.trim() || null,

          address:
            form.address.trim() || null,

          booking_reference:
            bookingReference,

          check_in:
            checkInDate.toISOString(),

          check_out:
            checkOutDate.toISOString(),

          payment_status:
            form.paymentStatus,

          status:
            form.status,

          notes:
            form.notes.trim() || null,

          check_in_date:
            isCheckedIn
              ? now
              : checkInDate.toISOString(),

          check_out_date:
            checkOutDate.toISOString(),

          archived_at: null,

          deletion_scheduled_at:
            null,
        })
        .select()
        .single();

      if (error) {
        console.error(
          'Register guest error:',
          error
        );

        throw error;
      }

      setGuests((current) => [
        data,
        ...current.filter(
          (guest) =>
            guest.id !== data.id
        ),
      ]);

      setRegisterVisible(false);

      resetForm();

      Alert.alert(
        'Guest Registered',
        `${getGuestName(
          data
        )} has been registered.\n\nBooking Reference:\n${bookingReference}`
      );
    } catch (error) {
      console.error(error);

      Alert.alert(
        'Registration Failed',
        getErrorMessage(
          error
        )
      );
    } finally {
      setSaving(false);
    }
  }

  async function assignProperty(property) {
    const guest = assignGuest;
    setAssignGuest(null);
    if (!guest || !property) return;
    const { data, error } = await api
      .from('guests')
      .update({ property_id: property.id, unit_id: null, updated_at: new Date().toISOString() })
      .eq('id', guest.id)
      .select()
      .single();
    if (error) {
      Alert.alert('Could not assign the property', getErrorMessage(error));
      return;
    }
    setGuests((current) => current.map((item) => (item.id === guest.id ? data : item)));
    Alert.alert(
      'Property assigned',
      `${getGuestName(guest)} is now booked at ${property.name || property.address || 'this property'}. ` +
        'Their door PIN for this property is created and emailed automatically before check-in.'
    );
  }

  async function performCheckIn(guest) {
    if (!guest.property_id) {
      Alert.alert(
        'Assign a property first',
        'This guest did not choose a property in the form. Tap Assign property, then check them in.'
      );
      return;
    }
    try {
      const now = new Date().toISOString();

      const { data, error } = await api
        .from('guests')
        .update({
          status: 'checked_in',
          check_in_date: now,
          updated_at: now,
        })
        .eq('id', guest.id)
        .select()
        .single();

      if (error) {
        throw error;
      }

      setGuests((current) =>
        current.map((item) => (item.id === guest.id ? data : item))
      );
    } catch (error) {
      Alert.alert('Check-in Failed', getErrorMessage(error));
    }
  }

  async function setPaymentStatus(guest, status) {
    const { data, error } = await api
      .from('guests')
      .update({ payment_status: status, updated_at: new Date().toISOString() })
      .eq('id', guest.id)
      .select()
      .single();
    if (error) {
      Alert.alert('Could not update payment', getErrorMessage(error));
      return;
    }
    setGuests((current) => current.map((item) => (item.id === guest.id ? data : item)));
  }

  function togglePaid(guest) {
    const paid = guest.payment_status === 'paid';
    Alert.alert(
      paid ? 'Mark as unpaid?' : 'Mark as paid?',
      paid
        ? 'Use this if the GCash receipt was wrong or the payment did not arrive.'
        : `Confirm that ${getGuestName(guest)} has paid.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: paid ? 'Mark unpaid' : 'Mark paid',
          style: paid ? 'destructive' : 'default',
          onPress: () => setPaymentStatus(guest, paid ? 'pending' : 'paid'),
        },
      ]
    );
  }

  // Past guests only: removes the booking record now instead of waiting for the
  // retention period. Door PINs were already deleted at check-out / cancellation.
  function deleteGuestRecord(guest) {
    Alert.alert(
      'Delete this booking record?',
      `${getGuestName(guest)}, ${formatDate(guest.check_in)} → ${formatDate(guest.check_out)}` +
        `${guest.booking_reference ? ` (${guest.booking_reference})` : ''}.\n\n` +
        'The record is removed permanently. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            const { error } = await api.from('guests').delete().eq('id', guest.id);
            if (error) {
              Alert.alert('Could not delete', getErrorMessage(error));
              return;
            }
            LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
            setExpandedId(null);
            setGuests((current) => current.filter((g) => g.id !== guest.id));
          },
        },
      ]
    );
  }

  function isEarlyCheckout(guest) {
    return guest.check_out && new Date(guest.check_out).getTime() > Date.now();
  }

  function checkoutGuest(guest) {
    const early = isEarlyCheckout(guest);
    Alert.alert(
      early ? 'Check out early?' : 'Check Out Guest',
      early
        ? `${getGuestName(guest)} is booked until ${formatDateTime(guest.check_out)}.\n\nChecking out now deletes their door PIN from the lock right away.`
        : `Check out ${getGuestName(guest)}? Their door PIN is deleted from the lock.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: early ? 'Check out now' : 'Check Out',
          style: early ? 'destructive' : 'default',
          onPress: () => performCheckout(guest, early),
        },
      ]
    );
  }

  async function performCheckout(guest, early = false) {
    const { data, error } = await api.post('/api/guests/checkout/', {
      guestId: guest.id,
      early,
    });

    if (error) {
      Alert.alert('Checkout Failed', getErrorMessage(error));
      return;
    }

    if (data?.guest) {
      setGuests((current) =>
        current.map((item) => (item.id === guest.id ? data.guest : item))
      );
    }

    const months = data?.retentionMonths || retentionMonths;
    const years = months % 12 === 0 ? `${months / 12} year${months === 12 ? '' : 's'}` : `${months} months`;
    const pinText = data?.resetLocks?.length
      ? `\n\nAll PINs on ${data.resetLocks.join(', ')} were reset (${data.revoked || 0} deleted). The next guest gets a new PIN at their check-in time.`
      : data?.revoked
        ? `\n\n${data.revoked} door PIN${data.revoked === 1 ? '' : 's'} deleted from the lock.`
        : '';
    const failText = data?.failed
      ? `\n\n${data.failed} PIN(s) could not be removed now (lock offline?). They stop working at the booked check-out time.`
      : '';

    Alert.alert(
      early ? 'Checked Out Early' : 'Guest Checked Out',
      `${getGuestName(guest)} has been checked out.${pinText}${failText}\n\nTheir record is kept for ${years}, then deleted automatically.`
    );
  }

  // Cancel a reservation before check-in. The server deletes any PIN already
  // emailed and schedules the record for deletion like a checked-out guest.
  function cancelBooking(guest) {
    const pinNote = guest.pin_sent_at
      ? '\n\nTheir door PIN was already emailed; it will be deleted from the lock.'
      : '';
    Alert.alert(
      'Cancel this booking?',
      `${getGuestName(guest)} (${guest.booking_reference || 'no reference'}), ${formatDate(guest.check_in)} → ${formatDate(guest.check_out)}.${pinNote}\n\nWho cancelled?`,
      [
        { text: 'Keep booking', style: 'cancel' },
        { text: 'Guest cancelled', style: 'destructive', onPress: () => performCancel(guest, 'Cancelled by the guest') },
        { text: 'Host cancelled', style: 'destructive', onPress: () => performCancel(guest, 'Cancelled by the host') },
      ]
    );
  }

  async function performCancel(guest, reason) {
    const { data, error } = await api.post('/api/guests/cancel/', { guestId: guest.id, reason });

    if (error) {
      Alert.alert('Could not cancel', getErrorMessage(error));
      return;
    }

    if (data?.guest) {
      setGuests((current) => current.map((item) => (item.id === guest.id ? data.guest : item)));
    }
    setExpandedId(null);

    const pinText = data?.revoked
      ? `\n\n${data.revoked} door PIN${data.revoked === 1 ? '' : 's'} deleted from the lock.`
      : '';
    const failText = data?.failed
      ? `\n\n${data.failed} PIN(s) could not be removed now (lock offline?). They stop working at the booked check-out time.`
      : '';
    const buttons = [{ text: 'Done', style: 'cancel' }];
    if (guest.email) {
      buttons.push({ text: 'Email guest', onPress: () => emailCancellation(guest) });
    }
    Alert.alert(
      'Booking Cancelled',
      `${getGuestName(guest)}'s booking was cancelled. It is now under Past Guests.${pinText}${failText}`,
      buttons
    );
  }

  function emailCancellation(guest) {
    const subject = `Booking cancelled${guest.booking_reference ? ` (${guest.booking_reference})` : ''}`;
    const body =
      `Hi ${guest.first_name || getGuestName(guest)},\n\n` +
      `Your booking for ${formatDate(guest.check_in)} to ${formatDate(guest.check_out)}` +
      `${guest.booking_reference ? ` (reference ${guest.booking_reference})` : ''} has been cancelled.\n\n` +
      `${guest.pin_sent_at ? 'The door PIN we sent you no longer works.\n\n' : ''}` +
      `If you have any questions, just reply to this email.\n\n${getPropertyName(guest.property_id)}`;
    Linking.openURL(
      `mailto:${guest.email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
    );
  }

  const checkedInGuests =
    guests.filter(
      (guest) =>
        guest.status ===
          'checked_in' ||
        guest.status ===
          'reserved'
    );

  const checkedOutGuests =
    guests.filter(
      (guest) =>
        guest.status === 'checked_out' ||
        guest.status === 'cancelled'
    );

  const sectionGuests =
    selectedSection === 'current'
      ? checkedInGuests
      : checkedOutGuests;

  // Search by name, booking reference, phone or email, then sort.
  const displayedGuests = useMemo(() => {
    const term = search.trim().toLowerCase();
    const list = term
      ? sectionGuests.filter((g) =>
          [getGuestName(g), g.booking_reference, g.phone, g.email]
            .filter(Boolean)
            .some((v) => String(v).toLowerCase().includes(term))
        )
      : [...sectionGuests];

    const time = (v) => (v ? new Date(v).getTime() : Number.MAX_SAFE_INTEGER);
    if (sortBy === 'checkin') {
      list.sort((a, b) => time(a.check_in) - time(b.check_in));
    } else if (sortBy === 'recent') {
      const created = (g) => (g.created_at ? new Date(g.created_at).getTime() : 0);
      list.sort((a, b) => created(b) - created(a));
    } else {
      list.sort((a, b) =>
        getGuestName(a).localeCompare(getGuestName(b), undefined, { sensitivity: 'base' })
      );
    }
    return list;
  }, [sectionGuests, search, sortBy]);

  function toggleGuest(id) {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setExpandedId((current) => (current === id ? null : id));
  }

  function switchSection(section) {
    setExpandedId(null);
    setSelectedSection(section);
  }

  function getPropertyName(
    propertyId
  ) {
    const property =
      properties.find(
        (item) =>
          item.id === propertyId
      );

    if (!propertyId) return 'No property yet';
    return (
      property?.name ||
      property?.address ||
      'Unknown Property'
    );
  }

  function getUnitName(unitId) {
    const unit =
      units.find(
        (item) =>
          item.id === unitId
      );

    if (!unit) return '';

    return (
      unit.name ||
      unit.unit_name ||
      unit.unit_number ||
      unit.number ||
      'Unit'
    );
  }

  function renderGuest({ item }) {
    const daysRemaining =
      getDaysRemaining(
        item.deletion_scheduled_at
      );

    const isReserved = item.status === 'reserved';
    const isCancelled = item.status === 'cancelled';
    const isCheckedOut = item.status === 'checked_out' || isCancelled;
    const expanded = expandedId === item.id;
    const unitName = item.unit_id ? getUnitName(item.unit_id) : '';

    const statusBadge = (
      <View
        style={[
          styles.statusBadge,
          isCancelled
            ? styles.cancelledBadge
            : isCheckedOut
            ? styles.paymentBadge
            : isReserved
              ? styles.reservedBadge
              : styles.checkedBadge,
        ]}
      >
        <Text
          style={[
            styles.statusText,
            isCancelled
              ? styles.cancelledText
              : isCheckedOut
              ? styles.paymentText
              : isReserved
                ? styles.reservedText
                : styles.checkedText,
          ]}
        >
          {isCancelled
            ? 'CANCELLED'
            : isCheckedOut
            ? 'CHECKED OUT'
            : isReserved
              ? 'RESERVED'
              : 'CHECKED IN'}
        </Text>
      </View>
    );

    return (
      <View style={[styles.guestCard, expanded && styles.guestCardOpen]}>
        <Pressable
          style={styles.guestTop}
          onPress={() => toggleGuest(item.id)}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityLabel={`${getGuestName(item)}, ${expanded ? 'hide' : 'show'} details`}
        >
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>
              {(item.first_name?.[0] || '?').toUpperCase()}
            </Text>
          </View>

          <View style={styles.guestMain}>
            <Text style={styles.guestName} numberOfLines={1}>
              {getGuestName(item)}
            </Text>
            <Text style={styles.guestSummary} numberOfLines={1}>
              {unitName ? `${unitName} · ` : ''}
              {formatDate(item.check_in)} → {formatDate(item.check_out)}
            </Text>
            <View style={styles.statusRow}>
              {statusBadge}
              {!item.property_id && !isCheckedOut ? (
                <View style={styles.needsPropertyBadge}>
                  <Ionicons name="alert-circle" size={11} color="#b26a00" />
                  <Text style={styles.needsPropertyText}>NEEDS PROPERTY</Text>
                </View>
              ) : null}
              {(item.notes || '').includes('Registered via Google Form') ? (
                <View style={styles.formBadge}>
                  <Ionicons name="document-text-outline" size={11} color="#1565c0" />
                  <Text style={styles.formBadgeText}>GOOGLE FORM</Text>
                </View>
              ) : null}
            </View>
          </View>

          <Ionicons
            name={expanded ? 'chevron-up' : 'chevron-down'}
            size={22}
            color={colors.secondaryText}
            style={{ marginTop: 12 }}
          />
        </Pressable>

        {expanded ? (
          <View style={styles.details}>
            <View style={styles.detailGrid}>
              <Detail styles={styles} label="Booking ref." value={item.booking_reference || 'None'} />
              <Detail styles={styles} label="Payment" value={(item.payment_status || 'pending').toUpperCase()} />
              <Detail styles={styles} label="Check-in" value={formatDateTime(item.check_in_date || item.check_in)} />
              <Detail styles={styles} label="Check-out" value={formatDateTime(item.check_out_date || item.check_out)} />
            </View>

            {(() => {
              const paid = item.payment_status === 'paid';
              const method =
                item.payment_method === 'gcash'
                  ? 'GCash'
                  : item.payment_method === 'cash'
                    ? 'Face to face (cash)'
                    : 'Not chosen';
              return (
                <View style={[styles.paymentBox, paid && styles.paymentBoxPaid]}>
                  <View style={styles.paymentHeader}>
                    <Ionicons
                      name={paid ? 'checkmark-circle' : 'time-outline'}
                      size={20}
                      color={paid ? '#2e7d32' : '#b26a00'}
                    />
                    <Text style={[styles.paymentTitle, { color: paid ? '#2e7d32' : '#b26a00' }]}>
                      {paid ? 'PAID' : 'PAYMENT PENDING'}
                    </Text>
                    <Text style={styles.paymentMethod}>{method}</Text>
                  </View>
                  {item.payment_reference ? (
                    <Text style={styles.paymentLine}>GCash ref. no.: {item.payment_reference}</Text>
                  ) : null}
                  {item.payment_submitted_at ? (
                    <Text style={styles.paymentLine}>
                      Proof sent {formatDateTime(item.payment_submitted_at)}
                    </Text>
                  ) : item.payment_method === 'gcash' && !paid ? (
                    <Text style={styles.paymentLine}>
                      GCash QR code emailed. Waiting for the guest's receipt.
                    </Text>
                  ) : null}
                  {/* Receipt screenshot, shown right here (stored privately on the server). */}
                  <ReceiptViewer guest={item} />
                  <View style={styles.paymentActions}>
                    {item.payment_proof_url && !item.payment_receipt_type ? (
                      // Older receipts, or files the app cannot show (PDF): open in Google Drive.
                      <Pressable
                        style={styles.paymentAction}
                        onPress={() => Linking.openURL(item.payment_proof_url)}
                      >
                        <Ionicons name="image-outline" size={16} color={colors.primary} />
                        <Text style={styles.paymentActionText}>View receipt (Drive)</Text>
                      </Pressable>
                    ) : null}
                    <Pressable style={styles.paymentAction} onPress={() => togglePaid(item)}>
                      <Ionicons
                        name={paid ? 'close-circle-outline' : 'checkmark-circle-outline'}
                        size={16}
                        color={paid ? '#b42318' : colors.primary}
                      />
                      <Text style={[styles.paymentActionText, paid && { color: '#b42318' }]}>
                        {paid ? 'Mark unpaid' : 'Mark paid'}
                      </Text>
                    </Pressable>
                  </View>
                </View>
              );
            })()}

            {!isCheckedOut && (!item.property_id || (item.status === 'reserved' && !item.pin_sent_at)) ? (
              <Pressable
                style={[styles.checkoutButton, !item.property_id && styles.assignButton]}
                onPress={() => setAssignGuest(item)}
                accessibilityLabel={`${item.property_id ? 'Change' : 'Assign'} property for ${getGuestName(item)}`}
              >
                <Ionicons name="business-outline" size={18} color={item.property_id ? colors.primary : '#fff'} />
                <Text style={[styles.checkoutText, !item.property_id && { color: '#fff' }]}>
                  {item.property_id ? 'Change Property' : 'Assign Property'}
                </Text>
              </Pressable>
            ) : null}

            <View style={styles.infoBlock}>
              <InfoRow icon="business-outline" text={getPropertyName(item.property_id)} />
              {unitName ? <InfoRow icon="bed-outline" text={unitName} /> : null}
              {item.phone ? <InfoRow icon="call-outline" text={item.phone} /> : null}
              {item.email ? <InfoRow icon="mail-outline" text={item.email} /> : null}
              {item.address ? <InfoRow icon="home-outline" text={item.address} /> : null}
            </View>

            {!isCheckedOut ? (
              <View style={styles.pinInfo}>
                <Ionicons
                  name={item.pin_sent_at ? 'mail-open-outline' : 'mail-outline'}
                  size={16}
                  color={item.pin_sent_at ? '#2e7d32' : colors.secondaryText}
                />
                <Text style={[styles.pinInfoText, item.pin_sent_at && { color: '#2e7d32' }]}>
                  {item.pin_sent_at
                    ? `Door PIN emailed ${formatDateTime(item.pin_sent_at)}`
                    : item.email
                      ? 'Door PIN will be emailed automatically on check-in day'
                      : 'No email: create the PIN in the Lock tab and send it yourself'}
                </Text>
              </View>
            ) : null}

            {item.notes ? (
              <View style={styles.notesBox}>
                <Text style={styles.notesLabel}>Notes</Text>
                <Text style={styles.notesText}>{item.notes}</Text>
              </View>
            ) : null}

            {item.phone || item.email ? (
              <View style={styles.contactRow}>
                {item.phone ? (
                  <Pressable style={styles.contactButton} onPress={() => Linking.openURL(`tel:${item.phone}`)}>
                    <Ionicons name="call" size={16} color={colors.primary} />
                    <Text style={styles.contactText}>Call</Text>
                  </Pressable>
                ) : null}
                {item.phone ? (
                  <Pressable style={styles.contactButton} onPress={() => Linking.openURL(`sms:${item.phone}`)}>
                    <Ionicons name="chatbubble" size={16} color={colors.primary} />
                    <Text style={styles.contactText}>Text</Text>
                  </Pressable>
                ) : null}
                {item.email ? (
                  <Pressable style={styles.contactButton} onPress={() => Linking.openURL(`mailto:${item.email}`)}>
                    <Ionicons name="mail" size={16} color={colors.primary} />
                    <Text style={styles.contactText}>Email</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}

            {item.status === 'reserved' ? (
              <Pressable style={styles.checkoutButton} onPress={() => performCheckIn(item)}>
                <Ionicons name="log-in-outline" size={18} color={colors.primary} />
                <Text style={styles.checkoutText}>Check In</Text>
              </Pressable>
            ) : null}

            {item.status === 'reserved' ? (
              <Pressable
                style={[styles.checkoutButton, styles.earlyCheckoutButton]}
                onPress={() => cancelBooking(item)}
                accessibilityLabel={`Cancel booking for ${getGuestName(item)}`}
              >
                <Ionicons name="close-circle-outline" size={18} color="#b42318" />
                <Text style={[styles.checkoutText, { color: '#b42318' }]}>Cancel Booking</Text>
              </Pressable>
            ) : null}

            {item.status === 'checked_in' ? (
              <Pressable
                style={[styles.checkoutButton, isEarlyCheckout(item) && styles.earlyCheckoutButton]}
                onPress={() => checkoutGuest(item)}
              >
                <Ionicons
                  name="log-out-outline"
                  size={18}
                  color={isEarlyCheckout(item) ? '#b42318' : colors.primary}
                />
                <Text style={[styles.checkoutText, isEarlyCheckout(item) && { color: '#b42318' }]}>
                  {isEarlyCheckout(item) ? 'Check Out Early' : 'Check Out'}
                </Text>
              </Pressable>
            ) : null}

            {isCheckedOut ? (
              <View style={styles.retentionInfo}>
                <Ionicons name="time-outline" size={17} color={colors.primary} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.retentionTitle}>Data retention</Text>
                  <Text style={styles.retentionText}>
                    {daysRemaining !== null && daysRemaining > 0
                      ? `${daysRemaining} day${daysRemaining === 1 ? '' : 's'} remaining, then deleted automatically`
                      : 'Eligible for deletion'}
                  </Text>
                </View>
              </View>
            ) : null}

            {isCheckedOut && isOwner ? (
              <Pressable
                style={[styles.checkoutButton, styles.earlyCheckoutButton]}
                onPress={() => deleteGuestRecord(item)}
                accessibilityLabel={`Delete booking record of ${getGuestName(item)}`}
              >
                <Ionicons name="trash-outline" size={18} color="#b42318" />
                <Text style={[styles.checkoutText, { color: '#b42318' }]}>Delete record</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>
    );
  }

  function renderEmpty() {
    return (
      <View style={styles.empty}>
        <View style={styles.emptyIcon}>
          <Ionicons
            name={
              selectedSection === 'current'
                ? 'people-outline'
                : 'archive-outline'
            }
            size={36}
            color={colors.primary}
          />
        </View>

        <Text style={styles.emptyTitle}>
          {selectedSection === 'current'
            ? 'No Guests Yet'
            : 'No Checked-Out Guests'}
        </Text>

        <Text style={styles.emptyText}>
          {selectedSection === 'current'
            ? 'Register a guest or create a booking to get started.'
            : 'Checked-out guest records will appear here.'}
        </Text>

        {selectedSection === 'current' ? (
          <Pressable
            style={styles.emptyButton}
            onPress={openRegistration}
          >
            <Ionicons
              name="add"
              size={20}
              color={colors.onPrimary}
            />

            <Text
              style={
                styles.emptyButtonText
              }
            >
              Register Guest
            </Text>
          </Pressable>
        ) : null}
      </View>
    );
  }

  function renderRegisterModal() {
    return (
      <Modal
        visible={registerVisible}
        animationType="slide"
        transparent
        onRequestClose={() =>
          setRegisterVisible(false)
        }
      >
        <KeyboardAvoidingView
          style={styles.modalOverlay}
          behavior={
            Platform.OS === 'ios'
              ? 'padding'
              : undefined
          }
        >
          <View style={styles.formModal}>
            <View style={styles.modalHeader}>
              <View>
                <Text style={styles.modalTitle}>
                  Register Guest
                </Text>

                <Text style={styles.modalSubtitle}>
                  Create a guest booking
                </Text>
              </View>

              <Pressable
                onPress={() =>
                  setRegisterVisible(false)
                }
                style={styles.closeButton}
              >
                <Ionicons
                  name="close"
                  size={24}
                  color={colors.text}
                />
              </Pressable>
            </View>

            <ScrollView
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
            >
              <Text style={styles.sectionLabel}>
                GUEST INFORMATION
              </Text>

              <View style={styles.twoColumns}>
                <View style={{ flex: 1 }}>
                  <Field
                    label="First Name *"
                    value={form.firstName}
                    onChangeText={(value) =>
                      updateForm(
                        'firstName',
                        value
                      )
                    }
                    placeholder="First name"
                  />
                </View>

                <View style={{ flex: 1 }}>
                  <Field
                    label="Last Name *"
                    value={form.lastName}
                    onChangeText={(value) =>
                      updateForm(
                        'lastName',
                        value
                      )
                    }
                    placeholder="Last name"
                  />
                </View>
              </View>

              <Field
                label="Email"
                value={form.email}
                onChangeText={(value) =>
                  updateForm(
                    'email',
                    value
                  )
                }
                placeholder="guest@email.com"
                keyboardType="email-address"
                autoCapitalize="none"
              />

              <Field
                label="Phone"
                value={form.phone}
                onChangeText={(value) =>
                  updateForm(
                    'phone',
                    value
                  )
                }
                placeholder="09XXXXXXXXX"
                keyboardType="phone-pad"
              />

              <Field
                label="Address"
                value={form.address}
                onChangeText={(value) =>
                  updateForm(
                    'address',
                    value
                  )
                }
                placeholder="Guest address"
                multiline
              />

              <Text style={styles.sectionLabel}>
                BOOKING
              </Text>

              <SelectField
                label="Property *"
                value={
                  selectedPropertyName ||
                  'Select property'
                }
                onPress={() =>
                  setPropertyPickerVisible(
                    true
                  )
                }
              />

              <SelectField
                label="Room / Unit"
                value={
                  selectedUnitName ||
                  'Select room / unit'
                }
                onPress={() => {
                  if (!form.propertyId) {
                    Alert.alert(
                      'Select Property',
                      'Please select a property first.'
                    );
                    return;
                  }

                  setUnitPickerVisible(
                    true
                  );
                }}
              />

              <DateTimeField
                label="Check-in *"
                value={form.checkIn}
                defaultValue={atTime(new Date(), 14, 0)}
                onChange={(value) => {
                  updateForm('checkIn', value);
                  // Suggest a check-out the next day at 11:00 AM.
                  if (!form.checkOut || form.checkOut <= value) {
                    const next = new Date(value);
                    next.setDate(next.getDate() + 1);
                    updateForm('checkOut', atTime(next, 11, 0));
                  }
                }}
              />

              <DateTimeField
                label="Check-out *"
                value={form.checkOut}
                minimumDate={form.checkIn || undefined}
                defaultValue={atTime(
                  new Date((form.checkIn || new Date()).getTime() + 24 * 3600 * 1000),
                  11,
                  0
                )}
                onChange={(value) => updateForm('checkOut', value)}
              />

              <SelectField
                label="Booking Status"
                value={
                  STATUS_OPTIONS.find(
                    (item) =>
                      item.value ===
                      form.status
                  )?.label ||
                  'Select status'
                }
                onPress={() =>
                  setStatusPickerVisible(
                    true
                  )
                }
              />

              <SelectField
                label="Payment Status"
                value={
                  form.paymentStatus
                    .charAt(0)
                    .toUpperCase() +
                  form.paymentStatus.slice(1)
                }
                onPress={() =>
                  setPaymentPickerVisible(
                    true
                  )
                }
              />

              <Field
                label="Notes"
                value={form.notes}
                onChangeText={(value) =>
                  updateForm(
                    'notes',
                    value
                  )
                }
                placeholder="Additional notes"
                multiline
              />

              <View
                style={
                  styles.referencePreview
                }
              >
                <Ionicons
                  name="ticket-outline"
                  size={20}
                  color={colors.primary}
                />

                <View style={{ flex: 1 }}>
                  <Text
                    style={
                      styles.referenceLabel
                    }
                  >
                    Booking reference
                  </Text>

                  <Text
                    style={
                      styles.referenceValue
                    }
                  >
                    Generated automatically
                  </Text>
                </View>
              </View>

              <Pressable
                style={[
                  styles.registerButton,
                  saving &&
                    styles.disabledButton,
                ]}
                onPress={registerGuest}
                disabled={saving}
              >
                {saving ? (
                  <ActivityIndicator color={colors.onPrimary} />
                ) : (
                  <>
                    <Ionicons
                      name="checkmark-circle-outline"
                      size={21}
                      color={colors.onPrimary}
                    />

                    <Text
                      style={
                        styles.registerButtonText
                      }
                    >
                      Register Guest
                    </Text>
                  </>
                )}
              </Pressable>

              <View
                style={{
                  height: 30,
                }}
              />
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    );
  }

  function renderSelectionModal(
    visible,
    title,
    data,
    onClose,
    onSelect,
    emptyText
  ) {
    return (
      <Modal
        visible={visible}
        animationType="slide"
        transparent
        onRequestClose={onClose}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.selectionModal}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>
                {title}
              </Text>

              <Pressable
                onPress={onClose}
                style={styles.closeButton}
              >
                <Ionicons
                  name="close"
                  size={24}
                  color={colors.text}
                />
              </Pressable>
            </View>

            {data.length === 0 ? (
              <View
                style={
                  styles.selectionEmpty
                }
              >
                <Ionicons
                  name="information-circle-outline"
                  size={35}
                  color={colors.muted}
                />

                <Text
                  style={
                    styles.selectionEmptyText
                  }
                >
                  {emptyText}
                </Text>
              </View>
            ) : (
              <FlatList
                data={data}
                keyExtractor={(item) =>
                  String(item.id)
                }
                showsVerticalScrollIndicator={
                  false
                }
                renderItem={({
                  item,
                }) => (
                  <Pressable
                    style={
                      styles.selectionItem
                    }
                    onPress={() =>
                      onSelect(item)
                    }
                  >
                    <View
                      style={
                        styles.selectionIcon
                      }
                    >
                      <Ionicons
                        name="business-outline"
                        size={20}
                        color={
                          colors.primary
                        }
                      />
                    </View>

                    <View
                      style={{
                        flex: 1,
                      }}
                    >
                      <Text
                        style={
                          styles.selectionTitle
                        }
                      >
                        {item.name ||
                          item.unit_name ||
                          item.unit_number ||
                          item.number ||
                          'Unnamed'}
                      </Text>

                      {item.address ? (
                        <Text
                          style={
                            styles.selectionSubtitle
                          }
                        >
                          {item.address}
                        </Text>
                      ) : null}
                    </View>

                    <Ionicons
                      name="chevron-forward"
                      size={20}
                      color={
                        colors.muted
                      }
                    />
                  </Pressable>
                )}
              />
            )}
          </View>
        </View>
      </Modal>
    );
  }

  function renderSimplePicker(
    visible,
    title,
    options,
    selectedValue,
    onSelect,
    onClose
  ) {
    return (
      <Modal
        visible={visible}
        animationType="fade"
        transparent
        onRequestClose={onClose}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.smallPicker}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>
                {title}
              </Text>

              <Pressable
                onPress={onClose}
                style={styles.closeButton}
              >
                <Ionicons
                  name="close"
                  size={24}
                  color={colors.text}
                />
              </Pressable>
            </View>

            {options.map((option) => {
              const value =
                typeof option === 'string'
                  ? option
                  : option.value;

              const label =
                typeof option === 'string'
                  ? option
                      .charAt(0)
                      .toUpperCase() +
                    option.slice(1)
                  : option.label;

              const selected =
                selectedValue === value;

              return (
                <Pressable
                  key={value}
                  style={[
                    styles.pickerOption,
                    selected &&
                      styles.selectedPickerOption,
                  ]}
                  onPress={() => {
                    onSelect(value);
                    onClose();
                  }}
                >
                  <Text
                    style={[
                      styles.pickerOptionText,
                      selected &&
                        styles.selectedPickerText,
                    ]}
                  >
                    {label}
                  </Text>

                  {selected ? (
                    <Ionicons
                      name="checkmark"
                      size={21}
                      color={
                        colors.primary
                      }
                    />
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        </View>
      </Modal>
    );
  }

  function renderRetentionModal() {
    return (
      <Modal
        visible={retentionVisible}
        animationType="fade"
        transparent
        onRequestClose={() =>
          setRetentionVisible(false)
        }
      >
        <View style={styles.modalOverlay}>
          <View style={styles.smallPicker}>
            <View style={styles.modalHeader}>
              <View>
                <Text
                  style={styles.modalTitle}
                >
                  Data Retention
                </Text>

                <Text
                  style={
                    styles.modalSubtitle
                  }
                >
                  Minimum retention is 1 month.
                </Text>
              </View>

              <Pressable
                onPress={() =>
                  setRetentionVisible(
                    false
                  )
                }
                style={styles.closeButton}
              >
                <Ionicons
                  name="close"
                  size={24}
                  color={colors.text}
                />
              </Pressable>
            </View>

            {RETENTION_OPTIONS.map(
              (months) => {
                const selected =
                  retentionMonths ===
                  months;

                return (
                  <Pressable
                    key={months}
                    style={[
                      styles.pickerOption,
                      selected &&
                        styles.selectedPickerOption,
                    ]}
                    onPress={() =>
                      saveRetention(
                        months
                      )
                    }
                    disabled={
                      savingRetention
                    }
                  >
                    <View>
                      <Text
                        style={[
                          styles.pickerOptionText,
                          selected &&
                            styles.selectedPickerText,
                        ]}
                      >
                        {months} Month
                        {months === 1
                          ? ''
                          : 's'}
                      </Text>

                      {months === 1 ? (
                        <Text
                          style={
                            styles.optionHint
                          }
                        >
                          Minimum allowed
                        </Text>
                      ) : null}
                    </View>

                    {selected ? (
                      <Ionicons
                        name="checkmark-circle"
                        size={22}
                        color={
                          colors.primary
                        }
                      />
                    ) : null}
                  </Pressable>
                );
              }
            )}
          </View>
        </View>
      </Modal>
    );
  }

  function renderDrawer() {
    return (
      <Modal
        visible={drawerVisible}
        animationType="slide"
        transparent
        onRequestClose={() =>
          setDrawerVisible(false)
        }
      >
        <View style={styles.drawerOverlay}>
          <Pressable
            style={styles.drawerBackdrop}
            onPress={() =>
              setDrawerVisible(false)
            }
          />

          <View style={styles.drawer}>
            <View
              style={
                styles.drawerHeader
              }
            >
              <View>
                <Text
                  style={
                    styles.drawerTitle
                  }
                >
                  Guests
                </Text>

                <Text
                  style={
                    styles.drawerSubtitle
                  }
                >
                  Manage guest bookings
                </Text>
              </View>

              <Pressable
                onPress={() =>
                  setDrawerVisible(false)
                }
              >
                <Ionicons
                  name="close"
                  size={25}
                  color={colors.text}
                />
              </Pressable>
            </View>

            <DrawerItem
              icon="people-outline"
              title="Currently Checked In"
              active={
                selectedSection ===
                'current'
              }
              onPress={() => {
                setSelectedSection(
                  'current'
                );

                setDrawerVisible(
                  false
                );
              }}
            />

            <DrawerItem
              icon="archive-outline"
              title="Recently Checked Out"
              active={
                selectedSection ===
                'history'
              }
              onPress={() => {
                setSelectedSection(
                  'history'
                );

                setDrawerVisible(
                  false
                );
              }}
            />

            <View
              style={
                styles.drawerDivider
              }
            />

            <DrawerItem
              icon="time-outline"
              title="Data Retention"
              onPress={() => {
                setDrawerVisible(
                  false
                );

                setRetentionVisible(
                  true
                );
              }}
            />

            <View
              style={
                styles.drawerRetention
              }
            >
              <Text
                style={
                  styles.drawerRetentionLabel
                }
              >
                Current retention
              </Text>

              <Text
                style={
                  styles.drawerRetentionValue
                }
              >
                {retentionMonths} month
                {retentionMonths === 1
                  ? ''
                  : 's'}
              </Text>
            </View>
          </View>
        </View>
      </Modal>
    );
  }

  // ============================================================
  // MAIN SCREEN
  // ============================================================

  return (
    <View style={styles.container}>

      <View style={styles.header}>

        <View style={{ flex: 1 }}>
          <PageTitle>GUESTS</PageTitle>

          <Text style={styles.subtitle}>
            Guest Management
          </Text>
        </View>

        <Pressable
          style={styles.addButton}
          onPress={openRegistration}
        >
          <Ionicons
            name="add"
            size={25}
            color={colors.onPrimary}
          />
        </Pressable>

      </View>

      <View style={styles.quickStats}>

        <Pressable
          style={[styles.statCard, selectedSection === 'current' && styles.statCardActive]}
          onPress={() => switchSection('current')}
          accessibilityRole="tab"
          accessibilityState={{ selected: selectedSection === 'current' }}
        >
          <Ionicons
            name="people-outline"
            size={22}
            color={colors.primary}
          />

          <View>
            <Text style={styles.statValue}>
              {checkedInGuests.length}
            </Text>

            <Text style={styles.statLabel}>
              Current Guests
            </Text>
          </View>
        </Pressable>

        <Pressable
          style={[styles.statCard, selectedSection === 'history' && styles.statCardActive]}
          onPress={() => switchSection('history')}
          accessibilityRole="tab"
          accessibilityState={{ selected: selectedSection === 'history' }}
        >
          <Ionicons
            name="archive-outline"
            size={22}
            color={colors.primary}
          />

          <View>
            <Text style={styles.statValue}>
              {checkedOutGuests.length}
            </Text>

            <Text style={styles.statLabel}>
              Past Guests
            </Text>
          </View>
        </Pressable>

        <Pressable
          style={[styles.statCard, selectedSection === 'complaints' && styles.statCardActive]}
          onPress={() => switchSection('complaints')}
          accessibilityRole="tab"
          accessibilityState={{ selected: selectedSection === 'complaints' }}
        >
          <View>
            <Ionicons
              name="chatbox-ellipses-outline"
              size={22}
              color={openComplaints > 0 ? '#c62828' : colors.primary}
            />
            {openComplaints > 0 ? <View style={styles.tabDot} /> : null}
          </View>

          <View>
            <Text style={[styles.statValue, openComplaints > 0 && { color: '#c62828' }]}>
              {openComplaints}
            </Text>

            <Text style={styles.statLabel}>
              Open Complaints
            </Text>
          </View>
        </Pressable>

      </View>

      {selectedSection === 'complaints' ? (
        <ComplaintsList horizontalPadding={20} />
      ) : (
        <>
      <View style={styles.searchBox}>
        <Ionicons name="search" size={18} color={colors.secondaryText} />
        <TextInput
          style={styles.searchInput}
          placeholder="Search name, booking ref., phone or email"
          placeholderTextColor={colors.secondaryText}
          value={search}
          onChangeText={setSearch}
          autoCorrect={false}
          returnKeyType="search"
        />
        {search ? (
          <Pressable onPress={() => setSearch('')} hitSlop={10}>
            <Ionicons name="close-circle" size={18} color={colors.secondaryText} />
          </Pressable>
        ) : null}
      </View>

      <View style={styles.sortRow}>
        {SORT_OPTIONS.map((option) => (
          <Pressable
            key={option.key}
            style={[styles.sortChip, sortBy === option.key && styles.sortChipActive]}
            onPress={() => setSortBy(option.key)}
          >
            <Ionicons
              name={option.icon}
              size={14}
              color={sortBy === option.key ? '#fff' : colors.text}
            />
            <Text style={[styles.sortChipText, sortBy === option.key && styles.sortChipTextActive]}>
              {option.label}
            </Text>
          </Pressable>
        ))}
      </View>

      {errorMessage ? (
        <View style={styles.errorBox}>
          <Ionicons
            name="alert-circle-outline"
            size={20}
            color={
              colors.danger ||
              '#d32f2f'
            }
          />

          <Text style={styles.errorText}>
            {errorMessage}
          </Text>
        </View>
      ) : null}

      {loading ? (
        <View style={styles.loading}>
          <ActivityIndicator
            size="large"
            color={colors.primary}
          />

          <Text style={styles.loadingText}>
            Loading guests...
          </Text>
        </View>
      ) : (
        <FlatList
          data={displayedGuests}
          keyExtractor={(item) =>
            String(item.id)
          }
          renderItem={renderGuest}
          contentContainerStyle={
            displayedGuests.length === 0
              ? styles.emptyContainer
              : styles.list
          }
          showsVerticalScrollIndicator={
            false
          }
          ListEmptyComponent={
            renderEmpty
          }
          refreshing={loading}
          onRefresh={loadGuests}
          keyboardShouldPersistTaps="handled"
        />
      )}
        </>
      )}

      {renderRegisterModal()}

      {renderSelectionModal(
        propertyPickerVisible,
        'Select Property',
        properties,
        () =>
          setPropertyPickerVisible(
            false
          ),
        selectProperty,
        'No properties available.'
      )}

      {renderSelectionModal(
        !!assignGuest,
        assignGuest?.property_id ? 'Change Property' : 'Assign Property',
        properties,
        () => setAssignGuest(null),
        assignProperty,
        'No properties yet. Add one in the Property tab.'
      )}

      {renderSelectionModal(
        unitPickerVisible,
        'Select Room / Unit',
        availableUnits,
        () =>
          setUnitPickerVisible(
            false
          ),
        selectUnit,
        'No rooms or units are available for this property.'
      )}

      {renderSimplePicker(
        paymentPickerVisible,
        'Payment Status',
        PAYMENT_OPTIONS,
        form.paymentStatus,
        (value) =>
          updateForm(
            'paymentStatus',
            value
          ),
        () =>
          setPaymentPickerVisible(
            false
          )
      )}

      {renderSimplePicker(
        statusPickerVisible,
        'Booking Status',
        STATUS_OPTIONS,
        form.status,
        (value) =>
          updateForm(
            'status',
            value
          ),
        () =>
          setStatusPickerVisible(
            false
          )
      )}

      {/* Data retention is set in Settings > Data retention. */}



    </View>
  );
}

function atTime(date, hours, minutes) {
  const result = new Date(date);
  result.setHours(hours, minutes, 0, 0);
  return result;
}

function formatPicked(date) {
  if (!date) return '';
  return date.toLocaleString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

// Tap to pick: Android shows a calendar, then a clock dial (12-hour, AM/PM);
// iOS shows date and time wheels.
function DateTimeField({ label, value, defaultValue, minimumDate, onChange }) {
  const { colors } = useTheme();
  const [iosDraft, setIosDraft] = useState(null);

  const open = () => {
    const start = value || defaultValue || new Date();
    if (Platform.OS === 'android') {
      DateTimePickerAndroid.open({
        value: start,
        mode: 'date',
        minimumDate,
        onChange: (event, day) => {
          if (event.type !== 'set' || !day) return;
          setTimeout(() => {
            DateTimePickerAndroid.open({
              value: start,
              mode: 'time',
              display: 'clock',
              is24Hour: false,
              onChange: (timeEvent, time) => {
                if (timeEvent.type !== 'set' || !time) return;
                onChange(atTime(day, time.getHours(), time.getMinutes()));
              },
            });
          }, 50);
        },
      });
    } else {
      setIosDraft(start);
    }
  };

  return (
    <View style={{ marginBottom: 15 }}>
      <Text style={{ fontSize: 13, fontWeight: '600', color: colors.text, marginBottom: 7 }}>
        {label}
      </Text>
      <Pressable
        onPress={open}
        accessibilityRole="button"
        accessibilityLabel={`${label} ${value ? formatPicked(value) : 'not set'}. Tap to choose.`}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          backgroundColor: colors.inputBackground || colors.card,
          borderWidth: 1,
          borderColor: colors.border || '#ddd',
          borderRadius: 12,
          paddingHorizontal: 14,
          minHeight: 48,
        }}
      >
        <Ionicons name="calendar-outline" size={19} color={colors.primary} />
        <Text style={{ flex: 1, fontSize: 15, color: value ? colors.text : colors.muted }}>
          {value ? formatPicked(value) : 'Choose date and time'}
        </Text>
        <Ionicons name="time-outline" size={19} color={colors.primary} />
      </Pressable>

      {Platform.OS === 'ios' && iosDraft ? (
        <Modal transparent animationType="fade" onRequestClose={() => setIosDraft(null)}>
          <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.4)' }}>
            <View style={{ backgroundColor: colors.card, borderTopLeftRadius: 18, borderTopRightRadius: 18, paddingBottom: 30 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', padding: 16 }}>
                <Pressable onPress={() => setIosDraft(null)}>
                  <Text style={{ fontSize: 16, color: colors.secondaryText }}>Cancel</Text>
                </Pressable>
                <Text style={{ fontSize: 16, fontWeight: '700', color: colors.text }}>{label.replace(' *', '')}</Text>
                <Pressable
                  onPress={() => {
                    onChange(iosDraft);
                    setIosDraft(null);
                  }}
                >
                  <Text style={{ fontSize: 16, fontWeight: '700', color: colors.primary }}>Done</Text>
                </Pressable>
              </View>
              <DateTimePicker
                value={iosDraft}
                mode="datetime"
                display="spinner"
                locale="en-US"
                minuteInterval={5}
                minimumDate={minimumDate}
                onChange={(event, picked) => picked && setIosDraft(picked)}
                textColor={colors.text}
              />
            </View>
          </View>
        </Modal>
      ) : null}
    </View>
  );
}

function Field({
  label,
  value,
  onChangeText,
  placeholder,
  keyboardType,
  autoCapitalize,
  multiline,
}) {
  const { colors } = useTheme();

  return (
    <View style={{ marginBottom: 15 }}>
      <Text
        style={{
          fontSize: 13,
          fontWeight: '600',
          color: colors.text,
          marginBottom: 7,
        }}
      >
        {label}
      </Text>

      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.muted}
        keyboardType={
          keyboardType || 'default'
        }
        autoCapitalize={
          autoCapitalize || 'sentences'
        }
        multiline={multiline}
        numberOfLines={
          multiline ? 4 : 1
        }
        style={{
          backgroundColor:
            colors.inputBackground ||
            colors.card,
          borderWidth: 1,
          borderColor:
            colors.border ||
            '#ddd',
          borderRadius: 12,
          paddingHorizontal: 14,
          paddingVertical:
            multiline ? 12 : 11,
          minHeight: multiline
            ? 90
            : 45,
          color: colors.text,
          textAlignVertical:
            multiline
              ? 'top'
              : 'center',
        }}
      />
    </View>
  );
}

function SelectField({
  label,
  value,
  onPress,
}) {
  const { colors } = useTheme();

  return (
    <View style={{ marginBottom: 15 }}>
      <Text
        style={{
          fontSize: 13,
          fontWeight: '600',
          color: colors.text,
          marginBottom: 7,
        }}
      >
        {label}
      </Text>

      <Pressable
        style={{
          minHeight: 45,
          borderWidth: 1,
          borderColor:
            colors.border ||
            '#ddd',
          borderRadius: 12,
          backgroundColor:
            colors.inputBackground ||
            colors.card,
          paddingHorizontal: 14,
          flexDirection: 'row',
          alignItems: 'center',
        }}
        onPress={onPress}
      >
        <Text
          style={{
            flex: 1,
            color:
              value.startsWith('Select')
                ? colors.muted
                : colors.text,
            fontSize: 14,
          }}
        >
          {value}
        </Text>

        <Ionicons
          name="chevron-down"
          size={19}
          color={colors.muted}
        />
      </Pressable>
    </View>
  );
}

function Detail({ styles, label, value }) {
  return (
    <View style={styles.detailItem}>
      <Text style={styles.detailLabel}>{label}</Text>
      <Text style={styles.detailValue}>{value}</Text>
    </View>
  );
}

function InfoRow({
  icon,
  text,
}) {
  const { colors } = useTheme();

  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        marginBottom: 7,
      }}
    >
      <Ionicons
        name={icon}
        size={16}
        color={colors.muted}
        style={{
          marginRight: 8,
        }}
      />

      <Text
        style={{
          flex: 1,
          fontSize: 13,
          color:
            colors.secondaryText,
        }}
        numberOfLines={2}
      >
        {text}
      </Text>
    </View>
  );
}

function DrawerItem({
  icon,
  title,
  active,
  onPress,
}) {
  const { colors } = useTheme();

  return (
    <Pressable
      onPress={onPress}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        paddingVertical: 14,
        paddingHorizontal: 12,
        borderRadius: 12,
        backgroundColor: active
          ? colors.primary + '18'
          : 'transparent',
      }}
    >
      <Ionicons
        name={icon}
        size={22}
        color={
          active
            ? colors.primary
            : colors.text
        }
      />

      <Text
        style={{
          marginLeft: 13,
          fontSize: 15,
          fontWeight: active
            ? '700'
            : '500',
          color: active
            ? colors.primary
            : colors.text,
        }}
      >
        {title}
      </Text>
    </Pressable>
  );
}

function createStyles(
  colors,
  isDark
) {
  return StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor:
        colors.background,
    },

    header: {
      paddingHorizontal: 20,
      paddingTop: 18,
      paddingBottom: 12,
      flexDirection: 'row',
      alignItems: 'center',
    },

    title: {
      fontSize: 27,
      fontWeight: '800',
      color: colors.text,
    },

    subtitle: {
      marginTop: 3,
      fontSize: 13,
      color: colors.secondaryText,
    },

    headerIconButton: {
      width: 43,
      height: 43,
      borderRadius: 13,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
      marginRight: 9,
    },

    addButton: {
      width: 43,
      height: 43,
      borderRadius: 13,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.primary,
    },

    quickStats: {
      flexDirection: 'row',
      paddingHorizontal: 20,
      gap: 10,
      marginBottom: 10,
    },

    statCard: {
      flex: 1,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 14,
      padding: 12,
      gap: 6,
    },

    tabDot: {
      position: 'absolute',
      top: -2,
      right: -4,
      width: 9,
      height: 9,
      borderRadius: 5,
      backgroundColor: '#c62828',
    },

    statValue: {
      fontSize: 19,
      fontWeight: '800',
      color: colors.text,
    },

    statLabel: {
      fontSize: 12,
      color: colors.secondaryText,
      marginTop: 1,
    },

    list: {
      padding: 20,
      paddingTop: 8,
      paddingBottom: 100,
    },

    guestCard: {
      backgroundColor: colors.card,
      borderRadius: 17,
      padding: 16,
      marginBottom: 13,
      borderWidth: 1,
      borderColor: colors.border,
    },

    guestCardOpen: {
      borderColor: colors.primary,
    },

    paymentBox: {
      marginTop: 12,
      padding: 12,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: '#f0c36d',
      backgroundColor: 'rgba(240,195,109,0.12)',
    },

    paymentBoxPaid: {
      borderColor: '#9ad0a0',
      backgroundColor: 'rgba(46,125,50,0.08)',
    },

    paymentHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },

    paymentTitle: {
      fontSize: 14,
      fontWeight: '800',
    },

    paymentMethod: {
      marginLeft: 'auto',
      fontSize: 13,
      fontWeight: '700',
      color: colors.text,
    },

    paymentLine: {
      marginTop: 6,
      fontSize: 13,
      color: colors.secondaryText,
    },

    paymentActions: {
      flexDirection: 'row',
      gap: 10,
      marginTop: 10,
    },

    paymentAction: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.border || '#ddd',
    },

    paymentActionText: {
      fontSize: 13,
      fontWeight: '700',
      color: colors.primary,
    },

    cancelledBadge: {
      backgroundColor: '#fdecea',
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: 8,
    },

    cancelledText: {
      color: '#b42318',
      fontSize: 9,
      fontWeight: '800',
    },

    earlyCheckoutButton: {
      borderColor: '#b42318',
    },

    pinInfo: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      marginTop: 10,
    },

    pinInfoText: {
      flex: 1,
      fontSize: 13,
      fontWeight: '600',
      color: colors.secondaryText,
    },

    formBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 3,
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: 8,
      backgroundColor: '#1565c01a',
    },

    formBadgeText: {
      fontSize: 10,
      fontWeight: '800',
      color: '#1565c0',
    },

    guestSummary: {
      fontSize: 14,
      color: colors.secondaryText,
      marginTop: 3,
    },

    details: {
      marginTop: 14,
      paddingTop: 14,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.border,
    },

    detailGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      rowGap: 12,
      marginBottom: 10,
    },

    detailItem: {
      width: '50%',
      paddingRight: 8,
    },

    detailLabel: {
      fontSize: 12,
      fontWeight: '700',
      letterSpacing: 0.5,
      color: colors.secondaryText,
      textTransform: 'uppercase',
    },

    detailValue: {
      fontSize: 15,
      fontWeight: '700',
      color: colors.text,
      marginTop: 3,
    },

    notesBox: {
      backgroundColor: colors.background,
      borderRadius: 12,
      padding: 12,
      marginTop: 10,
    },

    notesLabel: {
      fontSize: 12,
      fontWeight: '800',
      color: colors.secondaryText,
      marginBottom: 4,
    },

    notesText: {
      fontSize: 14,
      lineHeight: 20,
      color: colors.text,
    },

    contactRow: {
      flexDirection: 'row',
      gap: 8,
      marginTop: 12,
    },

    contactButton: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      paddingVertical: 10,
    },

    contactText: {
      fontSize: 14,
      fontWeight: '700',
      color: colors.text,
    },

    statCardActive: {
      borderColor: colors.primary,
      borderWidth: 2,
    },

    searchBox: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginHorizontal: 20,
      marginTop: 4,
      paddingHorizontal: 12,
      height: 46,
      borderRadius: 13,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
    },

    searchInput: {
      flex: 1,
      fontSize: 15,
      color: colors.text,
    },

    sortRow: {
      flexDirection: 'row',
      gap: 8,
      paddingHorizontal: 20,
      paddingTop: 10,
      paddingBottom: 4,
    },

    sortChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: 18,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
    },

    sortChipActive: {
      backgroundColor: colors.primary,
      borderColor: colors.primary,
    },

    sortChipText: {
      fontSize: 13,
      fontWeight: '700',
      color: colors.text,
    },

    sortChipTextActive: {
      color: colors.onPrimary,
    },

    guestTop: {
      flexDirection: 'row',
      alignItems: 'flex-start',
    },

    avatar: {
      width: 48,
      height: 48,
      borderRadius: 15,
      backgroundColor:
        colors.primary + '18',
      alignItems: 'center',
      justifyContent: 'center',
      marginRight: 12,
    },

    avatarText: {
      color: colors.primary,
      fontSize: 19,
      fontWeight: '800',
    },

    guestMain: {
      flex: 1,
    },

    guestName: {
      fontSize: 17,
      fontWeight: '800',
      color: colors.text,
    },

    bookingReference: {
      fontSize: 12,
      color: colors.secondaryText,
      marginTop: 3,
    },

    needsPropertyBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 3,
      paddingHorizontal: 7,
      paddingVertical: 4,
      borderRadius: 7,
      backgroundColor: 'rgba(178,106,0,0.14)',
    },

    needsPropertyText: {
      fontSize: 10,
      fontWeight: '800',
      color: '#b26a00',
    },

    assignButton: {
      backgroundColor: '#b26a00',
      borderColor: '#b26a00',
    },

    statusRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      marginTop: 8,
      gap: 7,
    },

    statusBadge: {
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: 7,
    },

    checkedBadge: {
      backgroundColor: '#2e7d3218',
    },

    reservedBadge: {
      backgroundColor: '#f59e0b18',
    },

    statusText: {
      fontSize: 9,
      fontWeight: '800',
    },

    checkedText: {
      color: '#2e7d32',
    },

    reservedText: {
      color: '#d97706',
    },

    paymentBadge: {
      backgroundColor:
        colors.secondaryBackground ||
        colors.background,
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: 7,
    },

    paymentText: {
      color: colors.secondaryText,
      fontSize: 9,
      fontWeight: '800',
    },

    infoBlock: {
      marginTop: 15,
      paddingTop: 13,
      borderTopWidth: 1,
      borderTopColor: colors.border,
    },

    checkoutButton: {
      height: 43,
      borderRadius: 11,
      borderWidth: 1,
      borderColor: colors.primary,
      alignItems: 'center',
      justifyContent: 'center',
      flexDirection: 'row',
      gap: 7,
      marginTop: 7,
    },

    checkoutText: {
      color: colors.primary,
      fontWeight: '700',
      fontSize: 13,
    },

    retentionInfo: {
      marginTop: 12,
      padding: 11,
      borderRadius: 11,
      backgroundColor:
        colors.primary + '10',
      flexDirection: 'row',
      gap: 9,
      alignItems: 'center',
    },

    retentionTitle: {
      color: colors.text,
      fontSize: 12,
      fontWeight: '700',
    },

    retentionText: {
      color: colors.secondaryText,
      fontSize: 11,
      marginTop: 2,
    },

    emptyContainer: {
      flexGrow: 1,
      justifyContent: 'center',
      padding: 25,
    },

    empty: {
      alignItems: 'center',
      justifyContent: 'center',
    },

    emptyIcon: {
      width: 76,
      height: 76,
      borderRadius: 24,
      backgroundColor:
        colors.primary + '15',
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 17,
    },

    emptyTitle: {
      fontSize: 19,
      fontWeight: '800',
      color: colors.text,
    },

    emptyText: {
      textAlign: 'center',
      fontSize: 13,
      lineHeight: 20,
      color: colors.secondaryText,
      marginTop: 7,
      maxWidth: 300,
    },

    emptyButton: {
      marginTop: 18,
      backgroundColor: colors.primary,
      paddingHorizontal: 18,
      paddingVertical: 12,
      borderRadius: 11,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },

    emptyButtonText: {
      color: colors.onPrimary,
      fontWeight: '700',
    },

    loading: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
    },

    loadingText: {
      color: colors.secondaryText,
      marginTop: 10,
      fontSize: 13,
    },

    errorBox: {
      marginHorizontal: 20,
      marginBottom: 10,
      padding: 12,
      borderRadius: 11,
      backgroundColor:
        (colors.danger ||
          '#d32f2f') + '12',
      flexDirection: 'row',
      gap: 8,
      alignItems: 'center',
    },

    errorText: {
      flex: 1,
      color: colors.text,
      fontSize: 12,
    },

    modalOverlay: {
      flex: 1,
      backgroundColor:
        'rgba(0,0,0,0.5)',
      justifyContent: 'flex-end',
    },

    formModal: {
      backgroundColor:
        colors.background,
      borderTopLeftRadius: 25,
      borderTopRightRadius: 25,
      maxHeight: '94%',
      paddingHorizontal: 20,
      paddingTop: 18,
    },

    selectionModal: {
      backgroundColor:
        colors.background,
      borderTopLeftRadius: 25,
      borderTopRightRadius: 25,
      maxHeight: '75%',
      paddingHorizontal: 20,
      paddingTop: 18,
      paddingBottom: 20,
    },

    smallPicker: {
      backgroundColor:
        colors.background,
      borderRadius: 22,
      margin: 20,
      padding: 18,
    },

    modalHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: 18,
    },

    modalTitle: {
      color: colors.text,
      fontSize: 21,
      fontWeight: '800',
    },

    modalSubtitle: {
      color: colors.secondaryText,
      fontSize: 12,
      marginTop: 3,
    },

    closeButton: {
      width: 38,
      height: 38,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.card,
    },

    sectionLabel: {
      color: colors.primary,
      fontSize: 11,
      fontWeight: '800',
      letterSpacing: 0.7,
      marginBottom: 13,
      marginTop: 3,
    },

    twoColumns: {
      flexDirection: 'row',
      gap: 10,
    },

    referencePreview: {
      borderRadius: 13,
      backgroundColor:
        colors.primary + '10',
      padding: 13,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      marginBottom: 15,
    },

    referenceLabel: {
      fontSize: 11,
      color: colors.secondaryText,
    },

    referenceValue: {
      color: colors.text,
      fontSize: 13,
      fontWeight: '700',
      marginTop: 2,
    },

    registerButton: {
      height: 50,
      backgroundColor: colors.primary,
      borderRadius: 13,
      alignItems: 'center',
      justifyContent: 'center',
      flexDirection: 'row',
      gap: 8,
    },

    registerButtonText: {
      color: colors.onPrimary,
      fontSize: 15,
      fontWeight: '800',
    },

    disabledButton: {
      opacity: 0.65,
    },

    selectionItem: {
      minHeight: 65,
      borderRadius: 13,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
      marginBottom: 9,
      padding: 12,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 11,
    },

    selectionIcon: {
      width: 39,
      height: 39,
      borderRadius: 11,
      backgroundColor:
        colors.primary + '12',
      alignItems: 'center',
      justifyContent: 'center',
    },

    selectionTitle: {
      color: colors.text,
      fontWeight: '700',
      fontSize: 14,
    },

    selectionSubtitle: {
      color: colors.secondaryText,
      fontSize: 11,
      marginTop: 2,
    },

    selectionEmpty: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 45,
    },

    selectionEmptyText: {
      color: colors.secondaryText,
      textAlign: 'center',
      marginTop: 10,
      fontSize: 13,
    },

    pickerOption: {
      minHeight: 52,
      borderRadius: 11,
      paddingHorizontal: 13,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: 5,
    },

    selectedPickerOption: {
      backgroundColor:
        colors.primary + '12',
    },

    pickerOptionText: {
      color: colors.text,
      fontSize: 15,
      fontWeight: '600',
    },

    selectedPickerText: {
      color: colors.primary,
      fontWeight: '800',
    },

    optionHint: {
      color: colors.secondaryText,
      fontSize: 10,
      marginTop: 2,
    },

    drawerOverlay: {
      flex: 1,
      flexDirection: 'row',
    },

    drawerBackdrop: {
      flex: 1,
      backgroundColor:
        'rgba(0,0,0,0.45)',
    },

    drawer: {
      width: '82%',
      backgroundColor:
        colors.background,
      padding: 20,
      paddingTop: 55,
    },

    drawerHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: 25,
    },

    drawerTitle: {
      color: colors.text,
      fontSize: 23,
      fontWeight: '800',
    },

    drawerSubtitle: {
      color: colors.secondaryText,
      fontSize: 12,
      marginTop: 3,
    },

    drawerDivider: {
      height: 1,
      backgroundColor:
        colors.border,
      marginVertical: 14,
    },

    drawerRetention: {
      marginTop: 15,
      padding: 13,
      borderRadius: 12,
      backgroundColor: colors.card,
    },

    drawerRetentionLabel: {
      color: colors.secondaryText,
      fontSize: 11,
    },

    drawerRetentionValue: {
      color: colors.text,
      fontSize: 16,
      fontWeight: '800',
      marginTop: 3,
    },
  });
}
