-- Hide profiles.safeword_hash from every API role. Applied after the app stopped using
-- select('*') on profiles; the owner reads the hash through get_my_safeword_hash().
revoke select on public.profiles from anon, authenticated;
grant select (
  id, email, full_name, role, responder_application_status, phone, blood_group, allergies,
  medical_conditions, emergency_contact_name, emergency_contact_email, emergency_contact_phone,
  safeword_word_count, baseline_hr_bpm, baseline_rmssd_ms, responder_tier,
  nmc_registration_id, abdm_hpr_id, bls_certification_id, specialty, is_available,
  current_lat, current_lng, current_geohash, last_location_at, ecdh_public_key_jwk,
  dpdp_consent_granted, dpdp_consent_at, created_at, updated_at
) on public.profiles to authenticated;

