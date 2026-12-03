export type DispatchStatus = 'notified' | 'accepted' | 'en_route' | 'resolved';

export interface ResponderUnit {
  id: string;
  name: string;
  type: 'hospital' | 'police' | 'ambulance' | 'doctor';
  lat: number;
  lng: number;
  phone: string | null;
  is_available: boolean;
}

export interface RadiusAlert {
  id: string;
  citizen_id: string;
  citizen_name: string;
  emergency_type: string;
  lat: number;
  lng: number;
  radius_km: number;
  status: string;
  medical_profile: Record<string, unknown> | null;
  created_at: string;
}

export interface AlertDispatch {
  id: string;
  alert_id: string;
  responder_id: string;
  distance_km: number;
  status: DispatchStatus;
  notified_at: string;
  responded_at: string | null;
}

export function haversineKm(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number }
): number {
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const latitudeDelta = radians(to.lat - from.lat);
  const longitudeDelta = radians(to.lng - from.lng);
  const a =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(radians(from.lat)) *
      Math.cos(radians(to.lat)) *
      Math.sin(longitudeDelta / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
