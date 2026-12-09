// Real Multi-Sensor Biometric & Automotive Crash Physics Fusion Engine
// Zero simulated biometrics, zero synthetic RR intervals, zero preset overrides.

export const GRAVITY_MS2 = 9.80665;
export const PANIC_DELTA_HR_BPM = 35;
export const PANIC_SUSTAINED_SECONDS = 15;
export const PANIC_RMSSD_DROP_PCT = 40;
export const PANIC_LINEAR_IMU_MAX_G = 0.15;

export const CRASH_G_PEAK_THRESHOLD = 10.0;
export const CRASH_CAN_DELTA_V_KMH = 25.0;
export const ROLLOVER_TILT_DEG = 60.0;
export const ROLLOVER_OMEGA_DEGS = 90.0;
/** How long the orientation must stay rolled away from its baseline. */
export const ROLLOVER_SUSTAINED_MS = 2000;
/** Impact needed to corroborate a rollover (phone IMU or OBD-reported). */
export const ROLLOVER_IMPACT_G = 3.0;
/** An impact counts if it happened at most this long before the roll began (or after it). */
const ROLLOVER_IMPACT_LEAD_MS = 3000;
/** A roll with no corroborating impact this long is treated as a new resting orientation. */
const ROLLOVER_REBASELINE_MS = 10000;
/** Time constant for slowly following the resting orientation while not rolled. */
const ROLLOVER_BASELINE_TAU_MS = 30000;

const PPG_DETREND_HALF_WINDOW_MS = 250;

export interface BleHeartRateReading {
  hrBpm: number;
  rrIntervalsMs: number[];
  sensorContactDetected: boolean | null;
  energyExpendedKj: number | null;
  timestampMs: number;
}

/**
 * Parses standard Bluetooth GATT Heart Rate Measurement characteristic (UUID 0x2A37)
 * per Bluetooth SIG GATT specification.
 */
export function parseBleHeartRateMeasurement(value: DataView): BleHeartRateReading {
  const flags = value.getUint8(0);
  const is16BitHr = (flags & 0x01) !== 0;
  const contactSupported = (flags & 0x04) !== 0;
  const contactDetected = contactSupported ? (flags & 0x02) !== 0 : null;
  const hasEnergyExpended = (flags & 0x08) !== 0;
  const hasRrIntervals = (flags & 0x10) !== 0;

  let offset = 1;
  let hrBpm: number;
  if (is16BitHr) {
    hrBpm = value.getUint16(offset, true);
    offset += 2;
  } else {
    hrBpm = value.getUint8(offset);
    offset += 1;
  }

  let energyExpendedKj: number | null = null;
  if (hasEnergyExpended && offset + 2 <= value.byteLength) {
    energyExpendedKj = value.getUint16(offset, true);
    offset += 2;
  }

  const rrIntervalsMs: number[] = [];
  if (hasRrIntervals) {
    while (offset + 2 <= value.byteLength) {
      const rawRr = value.getUint16(offset, true);
      // Bluetooth SIG encodes RR-Interval in units of 1/1024 seconds
      const rrMs = Number(((rawRr / 1024) * 1000).toFixed(1));
      if (rrMs >= 250 && rrMs <= 2200) {
        rrIntervalsMs.push(rrMs);
      }
      offset += 2;
    }
  }

  return {
    hrBpm,
    rrIntervalsMs,
    sensorContactDetected: contactDetected,
    energyExpendedKj,
    timestampMs: Date.now(),
  };
}

export interface ObdBleTelemetry {
  speedKmh: number;
  deltaVKmh: number;
  imuGPeak: number | null;
  dtcCode: string | null;
  timestampMs: number;
  rawFrame: string;
}

/**
 * Parses real incoming ESP32-S3 OBD-II Lite/Pro BLE UART JSON or CSV packets.
 * Packet fields: speed, delta-V, peak G-force, and diagnostic trouble code.
 */
export function parseObdBlePacket(rawText: string, previousSpeedKmh: number | null): ObdBleTelemetry | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const spd = Number(parsed.spd ?? parsed.speed_kmh ?? parsed.speed ?? 0);
    const explicitDv = parsed.dv !== undefined || parsed.can_delta_v !== undefined
      ? Number(parsed.dv ?? parsed.can_delta_v)
      : null;
    const deltaVKmh =
      explicitDv !== null && Number.isFinite(explicitDv)
        ? Math.max(0, explicitDv)
        : previousSpeedKmh !== null
          ? Math.max(0, previousSpeedKmh - spd)
          : 0;
    const imuGPeak =
      parsed.g !== undefined || parsed.g_peak !== undefined
        ? Number(parsed.g ?? parsed.g_peak)
        : null;
    const dtcCode = typeof parsed.dtc === 'string' ? parsed.dtc : null;

    if (!Number.isFinite(spd)) return null;

    return {
      speedKmh: spd,
      deltaVKmh: Number(deltaVKmh.toFixed(1)),
      imuGPeak: imuGPeak !== null && Number.isFinite(imuGPeak) ? Number(imuGPeak.toFixed(2)) : null,
      dtcCode,
      timestampMs: Date.now(),
      rawFrame: trimmed,
    };
  } catch {
    return null;
  }
}

export function computeRmssdMs(rrIntervalsMs: number[]): number {
  if (rrIntervalsMs.length < 2) return 0;
  let sumSqDiff = 0;
  for (let i = 1; i < rrIntervalsMs.length; i++) {
    const diff = rrIntervalsMs[i] - rrIntervalsMs[i - 1];
    sumSqDiff += diff * diff;
  }
  return Number(Math.sqrt(sumSqDiff / (rrIntervalsMs.length - 1)).toFixed(1));
}

export interface PpgSamplePoint {
  tMs: number;
  value: number;
}

export interface OpticalPpgResult {
  hrBpm: number | null;
  rmssdMs: number | null;
  rrIntervalsMs: number[];
  signalQuality: 'CALIBRATING' | 'GOOD' | 'LOW_CONTACT';
  filteredWaveform: number[];
}

/**
 * Real Camera Optical PPG Signal Processor.
 * Extracts arterial pulse peaks from live rear-camera red-channel intensity values.
 */
export class OpticalPpgProcessor {
  private samples: PpgSamplePoint[] = [];
  private readonly maxWindowMs = 10000;

  reset(): void {
    this.samples = [];
  }

  pushIntensitySample(redMean: number, greenMean: number, blueMean: number, tMs = Date.now()): OpticalPpgResult {
    // Hemoglobin absorption differential highlights arterial pulsatility while rejecting ambient flicker
    const intensity = redMean - 0.3 * greenMean - 0.1 * blueMean;
    this.samples.push({ tMs, value: intensity });

    const cutoff = tMs - this.maxWindowMs;
    while (this.samples.length > 0 && this.samples[0].tMs < cutoff) {
      this.samples.shift();
    }

    const fingerPresent = redMean > 95 && redMean > greenMean * 1.35;
    if (!fingerPresent) {
      return {
        hrBpm: null,
        rmssdMs: null,
        rrIntervalsMs: [],
        signalQuality: 'LOW_CONTACT',
        filteredWaveform: [],
      };
    }

    if (this.samples.length < 45) {
      return {
        hrBpm: null,
        rmssdMs: null,
        rrIntervalsMs: [],
        signalQuality: 'CALIBRATING',
        filteredWaveform: this.samples.slice(-60).map((s) => s.value),
      };
    }

    // Moving-average DC baseline subtraction over a ~0.5s window. The window is measured on
    // the sample timestamps, not a sample count, because camera frame rates vary (15–60 fps).
    const samples = this.samples;
    const detrended: number[] = [];
    let lo = 0;
    let hi = -1;
    let windowSum = 0;
    for (let i = 0; i < samples.length; i++) {
      const t = samples[i].tMs;
      while (hi + 1 < samples.length && samples[hi + 1].tMs <= t + PPG_DETREND_HALF_WINDOW_MS) {
        hi++;
        windowSum += samples[hi].value;
      }
      while (samples[lo].tMs < t - PPG_DETREND_HALF_WINDOW_MS) {
        windowSum -= samples[lo].value;
        lo++;
      }
      detrended.push(samples[i].value - windowSum / (hi - lo + 1));
    }

    // Adaptive standard deviation threshold for systolic peaks
    const variance =
      detrended.reduce((acc, v) => acc + v * v, 0) / Math.max(1, detrended.length);
    const std = Math.sqrt(variance);
    const minProminence = Math.max(0.15, std * 0.45);

    const peakTimestamps: number[] = [];
    let lastPeakTs = -Infinity;
    for (let i = 1; i < detrended.length - 1; i++) {
      const cur = detrended[i];
      if (
        cur > detrended[i - 1] &&
        cur >= detrended[i + 1] &&
        cur > minProminence &&
        this.samples[i].tMs - lastPeakTs >= 320 // max ~187 BPM physiological cap
      ) {
        lastPeakTs = this.samples[i].tMs;
        peakTimestamps.push(lastPeakTs);
      }
    }

    const rrIntervalsMs: number[] = [];
    for (let i = 1; i < peakTimestamps.length; i++) {
      const rr = peakTimestamps[i] - peakTimestamps[i - 1];
      if (rr >= 320 && rr <= 1600) {
        rrIntervalsMs.push(Number(rr.toFixed(1)));
      }
    }

    if (rrIntervalsMs.length < 3) {
      return {
        hrBpm: null,
        rmssdMs: null,
        rrIntervalsMs,
        signalQuality: 'CALIBRATING',
        filteredWaveform: detrended.slice(-90),
      };
    }

    const meanRr = rrIntervalsMs.reduce((a, b) => a + b, 0) / rrIntervalsMs.length;
    const hrBpm = Math.round(60000 / meanRr);
    const rmssdMs = computeRmssdMs(rrIntervalsMs);

    return {
      hrBpm,
      rmssdMs,
      rrIntervalsMs,
      signalQuality: 'GOOD',
      filteredWaveform: detrended.slice(-90),
    };
  }
}

export interface ImuState {
  axMs2: number;
  ayMs2: number;
  azMs2: number;
  linearImuG: number;
  gPeak: number;
  tiltDeg: number;
  omegaDegSec: number;
  hasHardwareData: boolean;
  lastSampleAt: number | null;
}

export interface BiometricFusionAssessment {
  classification:
    | 'STANDBY'
    | 'NORMAL_BASELINE'
    | 'EXERTION_FILTERED'
    | 'ELEVATED_MONITORING'
    | 'SUSTAINED_WINDOW_ACCUMULATING'
    | 'PANIC_DISTRESS_TRIGGERED';
  panicTriggered: boolean;
  deltaHrBpm: number;
  rmssdDropPct: number;
  linearImuG: number;
  sustainedSeconds: number;
  predicates: {
    deltaHrGte35: boolean;
    rmssdDropGt40: boolean;
    linearImuLt015g: boolean;
    sustained15s: boolean;
  };
}

export interface CrashAssessment {
  crashTriggered: boolean;
  triggerType: 'AUTOMOTIVE_CRASH_OBD' | 'AUTOMOTIVE_ROLLOVER_IMU' | null;
  gPeak: number;
  canDeltaVKmh: number;
  tiltDeg: number;
  omegaDegSec: number;
  predicates: {
    gPeakGt10G: boolean;
    canDeltaVGte25: boolean;
    rolloverTiltGt60: boolean;
    rolloverOmegaGt90: boolean;
  };
}

export class BiometricDistressTracker {
  private sustainedStartMs: number | null = null;

  reset(): void {
    this.sustainedStartMs = null;
  }

  evaluate(params: {
    hrBpm: number | null;
    rmssdMs: number | null;
    baselineHrBpm: number;
    baselineRmssdMs: number;
    linearImuG: number;
    nowMs?: number;
  }): BiometricFusionAssessment {
    const nowMs = params.nowMs ?? Date.now();

    if (params.hrBpm === null || params.rmssdMs === null) {
      this.sustainedStartMs = null;
      return {
        classification: 'STANDBY',
        panicTriggered: false,
        deltaHrBpm: 0,
        rmssdDropPct: 0,
        linearImuG: params.linearImuG,
        sustainedSeconds: 0,
        predicates: {
          deltaHrGte35: false,
          rmssdDropGt40: false,
          linearImuLt015g: params.linearImuG < PANIC_LINEAR_IMU_MAX_G,
          sustained15s: false,
        },
      };
    }

    const deltaHrBpm = Number((params.hrBpm - params.baselineHrBpm).toFixed(1));
    const rmssdDropPct = Number(
      Math.max(
        0,
        ((params.baselineRmssdMs - params.rmssdMs) / Math.max(1, params.baselineRmssdMs)) * 100
      ).toFixed(1)
    );

    const deltaHrGte35 = deltaHrBpm >= PANIC_DELTA_HR_BPM;
    const rmssdDropGt40 = rmssdDropPct > PANIC_RMSSD_DROP_PCT;
    const linearImuLt015g = params.linearImuG < PANIC_LINEAR_IMU_MAX_G;

    if (deltaHrGte35 && rmssdDropGt40 && linearImuLt015g) {
      if (this.sustainedStartMs === null) {
        this.sustainedStartMs = nowMs;
      }
    } else {
      this.sustainedStartMs = null;
    }

    const sustainedSeconds =
      this.sustainedStartMs === null ? 0 : Number(((nowMs - this.sustainedStartMs) / 1000).toFixed(1));
    const sustained15s = sustainedSeconds >= PANIC_SUSTAINED_SECONDS;
    const panicTriggered = deltaHrGte35 && rmssdDropGt40 && linearImuLt015g && sustained15s;

    let classification: BiometricFusionAssessment['classification'] = 'NORMAL_BASELINE';
    if (deltaHrGte35 && !linearImuLt015g) {
      classification = 'EXERTION_FILTERED';
    } else if (panicTriggered) {
      classification = 'PANIC_DISTRESS_TRIGGERED';
    } else if (deltaHrGte35 && rmssdDropGt40 && linearImuLt015g) {
      classification = 'SUSTAINED_WINDOW_ACCUMULATING';
    } else if (deltaHrGte35 || rmssdDropGt40) {
      classification = 'ELEVATED_MONITORING';
    }

    return {
      classification,
      panicTriggered,
      deltaHrBpm,
      rmssdDropPct,
      linearImuG: params.linearImuG,
      sustainedSeconds,
      predicates: {
        deltaHrGte35,
        rmssdDropGt40,
        linearImuLt015g,
        sustained15s,
      },
    };
  }
}

/** Unit "up" vector in the device frame for a DeviceOrientation beta/gamma (heading ignored). */
function orientationUpVector(betaDeg: number, gammaDeg: number): [number, number, number] {
  const b = (betaDeg * Math.PI) / 180;
  const g = (gammaDeg * Math.PI) / 180;
  return [-Math.sin(g) * Math.cos(b), Math.sin(b), Math.cos(g) * Math.cos(b)];
}

function angleBetweenDeg(a: [number, number, number], b: [number, number, number]): number {
  const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const lenA = Math.hypot(a[0], a[1], a[2]);
  const lenB = Math.hypot(b[0], b[1], b[2]);
  const cos = dot / Math.max(1e-9, lenA * lenB);
  return (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
}

/**
 * Tracks phone orientation relative to its resting baseline so that a rollover is only reported
 * when the device stays rolled away from where it was (not merely held upright, where beta≈90°)
 * and an impact spike happened around the time the roll began.
 */
export class RolloverTracker {
  private baseline: [number, number, number] | null = null;
  private lastOrientationMs: number | null = null;
  private rolledSinceMs: number | null = null;
  private lastImpactMs: number | null = null;

  reset(): void {
    this.baseline = null;
    this.lastOrientationMs = null;
    this.rolledSinceMs = null;
    this.lastImpactMs = null;
  }

  recordGForce(gForce: number, nowMs = Date.now()): void {
    if (gForce >= ROLLOVER_IMPACT_G) this.lastImpactMs = nowMs;
  }

  updateOrientation(
    betaDeg: number,
    gammaDeg: number,
    nowMs = Date.now()
  ): { tiltChangeDeg: number; sustained: boolean; impactCorroborated: boolean } {
    const up = orientationUpVector(betaDeg, gammaDeg);
    if (!this.baseline) {
      this.baseline = up;
      this.lastOrientationMs = nowMs;
      return { tiltChangeDeg: 0, sustained: false, impactCorroborated: false };
    }

    let tiltChangeDeg = angleBetweenDeg(this.baseline, up);
    if (tiltChangeDeg > ROLLOVER_TILT_DEG) {
      this.rolledSinceMs ??= nowMs;
      const impactNearRoll =
        this.lastImpactMs !== null &&
        this.lastImpactMs >= this.rolledSinceMs - ROLLOVER_IMPACT_LEAD_MS;
      if (!impactNearRoll && nowMs - this.rolledSinceMs >= ROLLOVER_REBASELINE_MS) {
        // Re-oriented without any impact (pocketed, picked up): adopt it as the new rest pose.
        this.baseline = up;
        this.rolledSinceMs = null;
        tiltChangeDeg = 0;
      }
    } else {
      this.rolledSinceMs = null;
      const dt = nowMs - (this.lastOrientationMs ?? nowMs);
      const k = Math.min(1, Math.max(0, dt) / ROLLOVER_BASELINE_TAU_MS);
      const blended: [number, number, number] = [
        this.baseline[0] + (up[0] - this.baseline[0]) * k,
        this.baseline[1] + (up[1] - this.baseline[1]) * k,
        this.baseline[2] + (up[2] - this.baseline[2]) * k,
      ];
      const len = Math.hypot(blended[0], blended[1], blended[2]);
      if (len > 1e-6) this.baseline = [blended[0] / len, blended[1] / len, blended[2] / len];
    }
    this.lastOrientationMs = nowMs;

    const sustained =
      this.rolledSinceMs !== null && nowMs - this.rolledSinceMs >= ROLLOVER_SUSTAINED_MS;
    const impactCorroborated =
      this.rolledSinceMs !== null &&
      this.lastImpactMs !== null &&
      this.lastImpactMs >= this.rolledSinceMs - ROLLOVER_IMPACT_LEAD_MS;
    return { tiltChangeDeg, sustained, impactCorroborated };
  }
}

export function evaluateCrashPhysics(params: {
  gPeak: number;
  canDeltaVKmh: number;
  /** Tilt in degrees; from the phone this is the change from its resting orientation. */
  tiltDeg: number;
  omegaDegSec: number;
  /** Whether the tilt has been held long enough. Single-sample callers may omit it. */
  tiltSustained?: boolean;
  /** An impact (≥ ROLLOVER_IMPACT_G) was seen around the start of the roll. */
  impactCorroborated?: boolean;
}): CrashAssessment {
  const gPeakGt10G = params.gPeak > CRASH_G_PEAK_THRESHOLD;
  const canDeltaVGte25 = params.canDeltaVKmh >= CRASH_CAN_DELTA_V_KMH;
  const rolloverTiltGt60 = params.tiltDeg > ROLLOVER_TILT_DEG;
  const rolloverOmegaGt90 = params.omegaDegSec > ROLLOVER_OMEGA_DEGS;

  const linearCrash = gPeakGt10G && canDeltaVGte25;
  // Tilt or rotation alone is normal phone handling; a rollover needs a sustained roll AND an
  // impact (phone/OBD g-spike, or an OBD-confirmed Δv).
  const rolloverImpact =
    Boolean(params.impactCorroborated) ||
    params.gPeak >= ROLLOVER_IMPACT_G ||
    canDeltaVGte25;
  const rolloverCrash =
    rolloverTiltGt60 && (params.tiltSustained ?? true) && rolloverImpact;

  let triggerType: CrashAssessment['triggerType'] = null;
  if (linearCrash) {
    triggerType = 'AUTOMOTIVE_CRASH_OBD';
  } else if (rolloverCrash) {
    triggerType = 'AUTOMOTIVE_ROLLOVER_IMU';
  }

  return {
    crashTriggered: linearCrash || rolloverCrash,
    triggerType,
    gPeak: Number(params.gPeak.toFixed(2)),
    canDeltaVKmh: Number(params.canDeltaVKmh.toFixed(1)),
    tiltDeg: Number(params.tiltDeg.toFixed(1)),
    omegaDegSec: Number(params.omegaDegSec.toFixed(1)),
    predicates: {
      gPeakGt10G,
      canDeltaVGte25,
      rolloverTiltGt60,
      rolloverOmegaGt90,
    },
  };
}
