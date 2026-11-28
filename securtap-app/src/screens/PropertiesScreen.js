
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  TextInput,
  Alert,
  ActivityIndicator,
  Platform,
  ScrollView,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';

import { api, getErrorMessage } from '../lib/api';
import { useTheme } from '../context/ThemeContext';
import { useRole } from '../lib/useRole';
import { APP_NAME } from '../constants';
import { PageTitle } from '../components/PageTitle';
import { FadeInView } from '../components/Motion';
import { propertyStatus } from '../lib/propertyStatus';

// Only needed for troubleshooting now: the Google Forms list properties by name.
async function copyPropertyId(property) {
  try {
    await Clipboard.setStringAsync(property.id);
    Alert.alert('Property ID copied', property.id);
  } catch {
    Alert.alert('Property ID', property.id);
  }
}

export default function PropertiesScreen({ navigation }) {
  const { colors } = useTheme();
  const { isOwner } = useRole(); // only owners may remove properties

  const [properties, setProperties] = useState([]);
  // Current and upcoming guests, for each property's AVAILABLE / RESERVED / OCCUPIED status.
  const [guests, setGuests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [editingProperty, setEditingProperty] = useState(null);
  const scrollRef = useRef(null);
  const [unitNumber, setUnitNumber] = useState('');

  const [name, setName] = useState('');
  const [address, setAddress] = useState('');

  // Load every property the authenticated administrator is authorized to see.
  const loadProperties = useCallback(async () => {
    try {
      setLoading(true);

      const {
        data: { user },
        error: userError,
      } = await api.auth.getUser();

      if (userError) {
        throw userError;
      }

      if (!user) {
        setProperties([]);
        return;
      }

      const [{ data, error }, guestResult] = await Promise.all([
        api
          .from('properties')
          .select('*')
          .order('created_at', {
            ascending: false,
          }),
        api
          .from('guests')
          .select('id,property_id,status,check_in,check_out,first_name,last_name')
          .in('status', ['reserved', 'checked_in']),
      ]);

      if (error) {
        throw error;
      }

      setProperties(data || []);
      if (!guestResult.error) setGuests(guestResult.data || []);
    } catch (error) {
      console.error('Load properties error:', error);

      Alert.alert(
        'Unable to Load Properties',
        getErrorMessage(error)
      );
    } finally {
      setLoading(false);
    }
  }, []);

  // Load properties and listen for database changes.
  useEffect(() => {
    loadProperties();

    const channel = api
      .channel('properties-realtime')
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'properties',
        },
        () => {
          loadProperties();
        }
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'guests' }, () => {
        loadProperties();
      })
      .subscribe((status, error) => {
        console.log('Properties realtime status:', status);

        if (
          status === 'CHANNEL_ERROR' ||
          status === 'TIMED_OUT'
        ) {
          console.error('Properties realtime error:', error);
        }
      });

    return () => {
      api.removeChannel(channel);
    };
  }, [loadProperties]);

  // Add a new shared property.
  const handleAddProperty = async () => {
    const cleanName = name.trim();
    const cleanAddress = address.trim();

    if (!cleanName) {
      Alert.alert(
        'Missing Property Name',
        'Please enter a property name.'
      );
      return;
    }

    if (adding) {
      return;
    }

    try {
      setAdding(true);

      const {
        data: { user },
        error: userError,
      } = await api.auth.getUser();

      if (userError) {
        throw userError;
      }

      if (!user) {
        Alert.alert(
          'Session Expired',
          'Please log in again.'
        );
        return;
      }

      // property_name is required by the database.
      // name is also populated for compatibility with the current UI.
      const { error } = await api
        .from('properties')
        .insert({
          property_name: cleanName,
          name: cleanName,
          address: cleanAddress || null,
          admin_id: user.id,
          created_by: user.id,
        });

      if (error) {
        throw error;
      }

      setName('');
      setAddress('');
      setShowAddForm(false);

      await loadProperties();

      Alert.alert(
        'Property Added',
        `${cleanName} has been added successfully.`
      );
    } catch (error) {
      console.error('Add property error:', error);

      console.error('API error details:', {
        code: error?.code,
        message: error?.message,
        details: error?.details,
        hint: error?.hint,
      });

      Alert.alert(
        'Unable to Add Property',
        getErrorMessage(error)
      );
    } finally {
      setAdding(false);
    }
  };

  const openEditProperty = async (property) => {
    setEditingProperty(property);
    setName(property.property_name || property.name || '');
    setAddress(property.address || '');
    setUnitNumber('');
    setShowAddForm(false);
    // The details open at the top of the list; bring them into view.
    scrollRef.current?.scrollTo({ y: 0, animated: true });
  };

  const handleSaveProperty = async () => {
    if (!editingProperty) return;
    const cleanName = name.trim();
    if (!cleanName) {
      Alert.alert('Missing Property Name', 'Please enter a property name.');
      return;
    }
    try {
      setAdding(true);
      const { error } = await api.from('properties').update({
        property_name: cleanName,
        name: cleanName,
        address: address.trim() || null,
      }).eq('id', editingProperty.id);
      if (error) throw error;

      // Unit numbers are stored in property_units, not on the property itself.
      const cleanUnit = unitNumber.trim();
      if (cleanUnit) {
        const { error: unitError } = await api.from('property_units').insert({
          property_id: editingProperty.id,
          unit_name: cleanUnit,
          unit_number: cleanUnit,
        });
        if (unitError) throw unitError;
      }
      setEditingProperty(null);
      setName(''); setAddress(''); setUnitNumber('');
      await loadProperties();
      Alert.alert('Property Updated', 'Property details were saved.');
    } catch (error) {
      console.error('Update property error:', error);
      Alert.alert('Unable to Save Changes', getErrorMessage(error));
    } finally {
      setAdding(false);
    }
  };

  // Removes the property with its rooms and its locks (from SecurTap only; the locks
  // stay paired in Smart Life). The server refuses while guests are booked or staying.
  const removeProperty = (property) => {
    const label = property.property_name || property.name || 'this property';
    Alert.alert(
      'Remove property?',
      `"${label}" will be removed from ${APP_NAME}, together with its rooms and its smart locks and their PINs.\n\n` +
        'The locks stay paired in the Smart Life app. Past guest records are kept until their retention date. ' +
        'If this property is used by your Google Forms (PROPERTY_ID), new registrations for it will fail.\n\n' +
        'This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            try {
              setAdding(true);
              const { error } = await api.from('properties').delete().eq('id', property.id);
              if (error) throw error;
              if (editingProperty?.id === property.id) {
                setEditingProperty(null);
                setName(''); setAddress(''); setUnitNumber('');
              }
              await loadProperties();
              Alert.alert('Property Removed', `"${label}" was removed.`);
            } catch (error) {
              console.error('Remove property error:', error);
              Alert.alert('Unable to Remove Property', getErrorMessage(error));
            } finally {
              setAdding(false);
            }
          },
        },
      ]
    );
  };

  const handleCancelAdd = () => {
    if (adding) {
      return;
    }

    setShowAddForm(false);
    setName('');
    setAddress('');
  };

  return (
    <SafeAreaView edges={['top']}
      style={[
        styles.container,
        { backgroundColor: colors.background },
      ]}
    >
      <ScrollView
        ref={scrollRef}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        <PageTitle>PROPERTY</PageTitle>

        <Text
          style={[
            styles.welcomeSub,
            { color: colors.secondaryText },
          ]}
        >
          Properties Management
        </Text>

        {editingProperty && (
          <View style={[styles.formCard, { backgroundColor: colors.card }]}>
            <View style={styles.formHeader}>
              <Text style={[styles.cardHeader, { color: colors.text }]}>Edit Property</Text>
              <TouchableOpacity onPress={() => { setEditingProperty(null); setName(''); setAddress(''); setUnitNumber(''); }} disabled={adding}>
                <Ionicons name="close" size={24} color={colors.text} />
              </TouchableOpacity>
            </View>

            <View style={[styles.idBox, { borderColor: colors.border, backgroundColor: colors.background }]}>
              <Text style={[styles.idBoxLabel, { color: colors.secondaryText }]}>PROPERTY ID</Text>
              <Text selectable style={[styles.idBoxValue, { color: colors.text }]}>
                {editingProperty.id}
              </Text>
              <Text style={[styles.idBoxHelp, { color: colors.secondaryText }]}>
                Not needed for the Google Forms: guests pick this property by its name in the form, and the list updates
                by itself within 5 minutes. Keep the name clear (for example "Mesa Verte Unit 3").
              </Text>
              <TouchableOpacity style={styles.idCopyButton} onPress={() => copyPropertyId(editingProperty)}>
                <Ionicons name="copy-outline" size={18} color="#fff" />
                <Text style={styles.idCopyText}>Copy Property ID</Text>
              </TouchableOpacity>
            </View>

            <Text style={[styles.label, { color: colors.text }]}>Property Name *</Text>
            <TextInput style={[styles.input, { backgroundColor: colors.input, color: colors.text, borderColor: colors.border }]} value={name} onChangeText={setName} placeholder="Property name" placeholderTextColor={colors.secondaryText} editable={!adding} />
            <Text style={[styles.label, { color: colors.text }]}>Address</Text>
            <TextInput style={[styles.input, { backgroundColor: colors.input, color: colors.text, borderColor: colors.border }]} value={address} onChangeText={setAddress} placeholder="Property address" placeholderTextColor={colors.secondaryText} editable={!adding} />
            <Text style={[styles.label, { color: colors.text }]}>Add Unit / Room Number</Text>
            <TextInput style={[styles.input, { backgroundColor: colors.input, color: colors.text, borderColor: colors.border }]} value={unitNumber} onChangeText={setUnitNumber} placeholder="e.g. Room 101 (optional)" placeholderTextColor={colors.secondaryText} editable={!adding} />
            <Text style={{ color: colors.secondaryText, fontSize: 12, marginBottom: 12 }}>Adding a unit here creates a new unit under this property. Leave blank if you only want to edit the property details.</Text>
            <TouchableOpacity style={[styles.primaryButton, adding && styles.disabledButton]} onPress={handleSaveProperty} disabled={adding}>
              {adding ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryButtonText}>Save Changes</Text>}
            </TouchableOpacity>
            {isOwner ? (
              <TouchableOpacity
                style={[styles.removeButton, adding && styles.disabledButton]}
                onPress={() => removeProperty(editingProperty)}
                disabled={adding}
                accessibilityRole="button"
              >
                <Ionicons name="trash-outline" size={18} color="#b42318" />
                <Text style={styles.removeButtonText}>Remove Property</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        )}

        {showAddForm && (
          <View
            style={[
              styles.formCard,
              { backgroundColor: colors.card },
            ]}
          >
            <View style={styles.formHeader}>
              <Text
                style={[
                  styles.cardHeader,
                  { color: colors.text },
                ]}
              >
                Add Property
              </Text>

              <TouchableOpacity
                onPress={handleCancelAdd}
                disabled={adding}
                accessibilityLabel="Close add property form"
              >
                <Ionicons
                  name="close"
                  size={24}
                  color={colors.text}
                />
              </TouchableOpacity>
            </View>

            <Text
              style={[
                styles.label,
                { color: colors.text },
              ]}
            >
              Property Name *
            </Text>

            <TextInput
              style={[
                styles.input,
                {
                  backgroundColor: colors.input,
                  color: colors.text,
                  borderColor: colors.border,
                },
              ]}
              placeholder="e.g. Airbnb 1"
              placeholderTextColor={colors.secondaryText}
              value={name}
              onChangeText={setName}
              autoCapitalize="words"
              maxLength={100}
              editable={!adding}
              returnKeyType="next"
            />

            <Text
              style={[
                styles.label,
                { color: colors.text },
              ]}
            >
              Address
            </Text>

            <TextInput
              style={[
                styles.input,
                {
                  backgroundColor: colors.input,
                  color: colors.text,
                  borderColor: colors.border,
                },
              ]}
              placeholder="Property address"
              placeholderTextColor={colors.secondaryText}
              value={address}
              onChangeText={setAddress}
              autoCapitalize="sentences"
              maxLength={300}
              editable={!adding}
              returnKeyType="done"
            />

            <TouchableOpacity
              style={[
                styles.primaryButton,
                adding && styles.disabledButton,
              ]}
              onPress={handleAddProperty}
              disabled={adding}
              accessibilityRole="button"
            >
              {adding ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <Text style={styles.primaryButtonText}>
                  Add Property
                </Text>
              )}
            </TouchableOpacity>
          </View>
        )}

        {!showAddForm && (
          <TouchableOpacity
            style={styles.addButton}
            onPress={() => setShowAddForm(true)}
            accessibilityRole="button"
          >
            <Ionicons
              name="add"
              size={20}
              color="#fff"
            />

            <Text style={styles.addButtonText}>
              Add Property
            </Text>
          </TouchableOpacity>
        )}

        {loading ? (
          <ActivityIndicator
            size="large"
            color={colors.text}
            style={styles.loader}
          />
        ) : properties.length === 0 ? (
          <View
            style={[
              styles.emptyCard,
              { backgroundColor: colors.card },
            ]}
          >
            <Ionicons
              name="business-outline"
              size={42}
              color={colors.secondaryText}
            />

            <Text
              style={[
                styles.emptyTitle,
                { color: colors.text },
              ]}
            >
              No Properties
            </Text>

            <Text
              style={[
                styles.emptyText,
                { color: colors.secondaryText },
              ]}
            >
              Add your first property to start
              managing smart locks.
            </Text>
          </View>
        ) : (
          properties.map((property, propertyIndex) => {
            const propertyName =
              property.property_name ||
              property.name ||
              'Unnamed Property';
            const { status, detail } = propertyStatus(property.id, guests);

            return (
              <FadeInView key={property.id} index={propertyIndex}>
              <TouchableOpacity
                style={[
                  styles.propertyCard,
                  { backgroundColor: colors.card },
                ]}
                onPress={() => openEditProperty(property)}
                accessibilityRole="button"
              >
                <View style={styles.propertyIcon}>
                  <Ionicons
                    name="business-outline"
                    size={24}
                    color="#111"
                  />
                </View>

                <View style={styles.propertyInfo}>
                  <Text
                    style={[
                      styles.propertyName,
                      { color: colors.text },
                    ]}
                  >
                    {propertyName}
                  </Text>

                  <Text
                    style={[
                      styles.propertyAddress,
                      { color: colors.secondaryText },
                    ]}
                  >
                    {property.address || 'No address provided'}
                  </Text>

                  <View
                    style={[styles.statusChip, { backgroundColor: status.bg }]}
                    accessibilityLabel={`Status: ${status.label}. ${detail}`}
                  >
                    <Ionicons name={status.icon} size={13} color={status.color} />
                    <Text style={[styles.statusChipText, { color: status.color }]}>{status.label}</Text>
                  </View>
                  <Text style={[styles.statusDetail, { color: colors.secondaryText }]} numberOfLines={1}>
                    {detail}
                  </Text>
                </View>

                {isOwner ? <TouchableOpacity
                  onPress={() => removeProperty(property)}
                  disabled={adding}
                  hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                  style={styles.cardRemove}
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${propertyName}`}
                >
                  <Ionicons name="trash-outline" size={20} color="#b42318" />
                </TouchableOpacity> : null}
                <Ionicons
                  name="chevron-forward"
                  size={20}
                  color={colors.secondaryText}
                />
              </TouchableOpacity>
              </FadeInView>
            );
          })
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  removeButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 48,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: '#b42318',
    backgroundColor: 'rgba(180,35,24,0.08)',
    marginTop: 10,
  },
  removeButtonText: { color: '#b42318', fontSize: 15, fontWeight: '800' },
  cardRemove: { padding: 6, marginRight: 4 },
  statusChip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    marginTop: 8,
  },
  statusChipText: { fontSize: 11, fontWeight: '800', letterSpacing: 0.6 },
  statusDetail: { fontSize: 12, marginTop: 4 },
  container: {
    flex: 1,
  },

  idChip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 5,
    marginTop: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 14,
    backgroundColor: '#e9e9e9',
  },

  idChipText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#555',
  },

  idBox: {
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    marginBottom: 16,
  },

  idBoxLabel: {
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 1.2,
  },

  idBoxValue: {
    fontSize: 16,
    fontWeight: '700',
    marginTop: 6,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },

  idBoxHelp: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: 8,
  },

  idCopyButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#111',
    borderRadius: 12,
    paddingVertical: 12,
    marginTop: 12,
  },

  idCopyText: {
    color: '#fff',
    fontWeight: '800',
    fontSize: 15,
  },

  content: {
    padding: 20,
    paddingBottom: 100,
  },

  welcomeSub: {
    fontSize: 14,
    marginTop: 4,
    marginBottom: 18,
  },

  addButton: {
    height: 48,
    borderRadius: 14,
    backgroundColor: '#111',
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 16,
  },

  addButtonText: {
    color: '#fff',
    fontWeight: '700',
    marginLeft: 7,
  },

  formCard: {
    borderRadius: 18,
    padding: 18,
    marginBottom: 16,
  },

  formHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 18,
  },

  cardHeader: {
    fontSize: 18,
    fontWeight: '800',
  },

  label: {
    fontSize: 13,
    fontWeight: '700',
    marginBottom: 7,
  },

  input: {
    height: 50,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    marginBottom: 14,
  },

  primaryButton: {
    height: 50,
    borderRadius: 12,
    backgroundColor: '#111',
    justifyContent: 'center',
    alignItems: 'center',
  },

  disabledButton: {
    opacity: 0.6,
  },

  primaryButtonText: {
    color: '#fff',
    fontWeight: '700',
  },

  propertyCard: {
    minHeight: 78,
    borderRadius: 18,
    padding: 14,
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 12,
  },

  propertyIcon: {
    width: 48,
    height: 48,
    borderRadius: 14,
    backgroundColor: '#e8e8e8',
    justifyContent: 'center',
    alignItems: 'center',
  },

  propertyInfo: {
    flex: 1,
    marginLeft: 12,
  },

  propertyName: {
    fontSize: 15,
    fontWeight: '800',
  },

  propertyAddress: {
    fontSize: 12,
    marginTop: 4,
  },

  emptyCard: {
    borderRadius: 18,
    padding: 30,
    alignItems: 'center',
    marginTop: 20,
  },

  emptyTitle: {
    fontSize: 18,
    fontWeight: '800',
    marginTop: 12,
  },

  emptyText: {
    textAlign: 'center',
    fontSize: 13,
    lineHeight: 19,
    marginTop: 6,
  },

  loader: {
    marginTop: 40,
  },
});
