'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Activity,
  Clock3,
  Download,
  HeartPulse,
  Landmark,
  MapPin,
  Radio,
  ShieldCheck,
  UsersRound,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import AppNavbar from '@/components/AppNavbar';
import DemoEvaluatorBadge from '@/components/DemoEvaluatorBadge';
import {
  isResetDemoIncident,
  readDemoIncidents,
  subscribeDemoIncidents,
} from '@/lib/demo/simulation';
import {
  readEvaluatorIncidents,
  subscribeEvaluatorIncidents,
} from '@/lib/demo/evaluatorData';
import { usePortalAccess } from '@/hooks/useSupabaseProfile';
import { getSupabaseBrowserClient } from '@/lib/supabase/client';
import type { Incident } from '@/types/pulseguard';

type Timeframe = '7D' | '30D' | '6M';
type IncidentStatus = 'ACTIVE' | 'DISPATCHED' | 'EN_ROUTE' | 'STABILIZED' | 'CLOSED';
type IncidentTrigger =
  | 'MANUAL_SOS'
  | 'SAFEWORD_VOICE'
  | 'PPG_BIOMETRIC_DISTRESS'
  | 'AUTOMOTIVE_CRASH_OBD'
  | 'AUTOMOTIVE_ROLLOVER_IMU'
  | 'PULSEBOX_HARDWARE_SOS';

type ComplianceLevel = 'ACTIVE' | 'PARTIAL' | 'NOT INTEGRATED' | 'NOT CONFIRMED';

interface ComplianceCheck {
  label: string;
  level: ComplianceLevel;
  detail: string;
}

interface ComplianceGroup {
  title: string;
  level: ComplianceLevel;
  checks: ComplianceCheck[];
}

interface IncidentAggregate {
  id: string;
  status: IncidentStatus;
  trigger_type: IncidentTrigger;
  geohash: string;
  created_at: string;
  accepted_at: string | null;
  stabilized_at: string | null;
  closed_at: string | null;
  triage_notes: Incident['triage_notes'];
}

interface LiveMetrics {
  totalIncidents: number | null;
  goldenHourSaves: number | null;
  averageResponseMinutes: number | null;
  /** Live accepted-incident samples behind the average; 0 means show "—", null means not live. */
  responseSampleCount: number | null;
  activeResponders: number | null;
  aedUptime: number | null;
  incidents: IncidentAggregate[];
}

interface TrendPoint {
  label: string;
  responseMinutes: number;
  resolvedCases: number;
}

interface ZonePoint {
  name: string;
  roadTrauma: number;
  cardiac: number;
  silentSos: number;
}

const REALTIME_REFRESH_MIN_INTERVAL_MS = 10_000;

const EMPTY_METRICS: LiveMetrics = {
  totalIncidents: null,
  goldenHourSaves: null,
  averageResponseMinutes: null,
  responseSampleCount: null,
  activeResponders: null,
  aedUptime: null,
  incidents: [],
};

const TREND_BASELINES: Record<Timeframe, { response: number[]; resolved: number[] }> = {
  '7D': {
    response: [15.8, 15.1, 14.7, 14.2, 13.9, 13.4, 12.9],
    resolved: [38, 42, 40, 47, 51, 49, 56],
  },
  '30D': {
    response: [16.4, 15.8, 15.2, 14.6, 13.9, 13.2],
    resolved: [162, 174, 181, 193, 205, 218],
  },
  '6M': {
    response: [18.2, 17.1, 16.4, 15.2, 14.1, 13.3],
    resolved: [490, 525, 568, 601, 647, 692],
  },
};

const PERIOD_DATASETS: Record<
  Timeframe,
  {
    metrics: {
      totalIncidents: number;
      goldenHourSaves: number;
      averageResponseMinutes: number;
      activeResponders: number;
      aedUptime: number;
    };
    zones: ZonePoint[];
    statuses: Record<IncidentStatus, number>;
  }
> = {
  '7D': {
    metrics: {
      totalIncidents: 312,
      goldenHourSaves: 248,
      averageResponseMinutes: 12.4,
      activeResponders: 318,
      aedUptime: 98.6,
    },
    zones: [
      { name: 'North arterial', roadTrauma: 18, cardiac: 12, silentSos: 8 },
      { name: 'Central corridor', roadTrauma: 16, cardiac: 14, silentSos: 11 },
      { name: 'East connector', roadTrauma: 13, cardiac: 8, silentSos: 9 },
      { name: 'South ring', roadTrauma: 17, cardiac: 11, silentSos: 7 },
    ],
    statuses: { ACTIVE: 15, DISPATCHED: 24, EN_ROUTE: 18, STABILIZED: 90, CLOSED: 165 },
  },
  '30D': {
    metrics: {
      totalIncidents: 1284,
      goldenHourSaves: 986,
      averageResponseMinutes: 12.6,
      activeResponders: 342,
      aedUptime: 98.4,
    },
    zones: [
      { name: 'North arterial', roadTrauma: 34, cardiac: 19, silentSos: 13 },
      { name: 'Central corridor', roadTrauma: 27, cardiac: 24, silentSos: 18 },
      { name: 'East connector', roadTrauma: 22, cardiac: 15, silentSos: 17 },
      { name: 'South ring', roadTrauma: 29, cardiac: 17, silentSos: 12 },
    ],
    statuses: { ACTIVE: 95, DISPATCHED: 83, EN_ROUTE: 56, STABILIZED: 400, CLOSED: 650 },
  },
  '6M': {
    metrics: {
      totalIncidents: 7418,
      goldenHourSaves: 5862,
      averageResponseMinutes: 14.2,
      activeResponders: 367,
      aedUptime: 97.9,
    },
    zones: [
      { name: 'North arterial', roadTrauma: 246, cardiac: 142, silentSos: 98 },
      { name: 'Central corridor', roadTrauma: 195, cardiac: 174, silentSos: 128 },
      { name: 'East connector', roadTrauma: 168, cardiac: 112, silentSos: 119 },
      { name: 'South ring', roadTrauma: 218, cardiac: 137, silentSos: 86 },
    ],
    statuses: { ACTIVE: 300, DISPATCHED: 450, EN_ROUTE: 668, STABILIZED: 2000, CLOSED: 4000 },
  },
};

const STATUS_COLORS: Record<IncidentStatus, string> = {
  ACTIVE: '#ef4444',
  DISPATCHED: '#f59e0b',
  EN_ROUTE: '#38bdf8',
  STABILIZED: '#34d399',
  CLOSED: '#64748b',
};

const ADVISORIES = [
  {
    corridor: 'North arterial · planning priority 1',
    recommendation: 'Stage 2 PulseBox AED units at high-footfall transit access points.',
    detail: 'Pair each cabinet with a verified Tier A responder during peak commute windows.',
  },
  {
    corridor: 'Central corridor · planning priority 2',
    recommendation: 'Add 1 rotating doctor response post near the central junction.',
    detail: 'Maintain a PulseBox AED handoff point within a 5-minute dispatch radius.',
  },
  {
    corridor: 'South ring · planning priority 3',
    recommendation: 'Expand AED coverage at fuel and rest stops along the ring route.',
    detail: 'Run a weekly cabinet readiness and responder credential check.',
  },
];

function subscribeToTransportStatus(): () => void {
  return () => {};
}

function getHttpsStatus(): boolean {
  return window.location.protocol === 'https:';
}

function getComplianceBadgeClass(level: ComplianceLevel): string {
  if (level === 'ACTIVE') return 'border-emerald-500/30 bg-emerald-950/40 text-emerald-200';
  if (level === 'PARTIAL') return 'border-amber-500/30 bg-amber-950/30 text-amber-200';
  if (level === 'NOT CONFIRMED') return 'border-cyan-500/30 bg-cyan-950/30 text-cyan-200';
  return 'border-slate-700 bg-slate-900 text-slate-400';
}

function getIncidentCategory(trigger: IncidentTrigger): keyof Omit<ZonePoint, 'name'> {
  if (trigger === 'AUTOMOTIVE_CRASH_OBD' || trigger === 'AUTOMOTIVE_ROLLOVER_IMU') {
    return 'roadTrauma';
  }
  if (trigger === 'PULSEBOX_HARDWARE_SOS') return 'cardiac';
  return 'silentSos';
}

function getTrendPoints(timeframe: Timeframe, incidents: IncidentAggregate[]): TrendPoint[] {
  const now = new Date();
  const bucketCount = TREND_BASELINES[timeframe].response.length;
  const starts: Date[] = [];

  if (timeframe === '7D') {
    for (let index = bucketCount - 1; index >= 0; index -= 1) {
      const start = new Date(now);
      start.setHours(0, 0, 0, 0);
      start.setDate(start.getDate() - index);
      starts.push(start);
    }
  } else if (timeframe === '30D') {
    for (let index = bucketCount - 1; index >= 0; index -= 1) {
      const start = new Date(now);
      start.setHours(0, 0, 0, 0);
      start.setDate(start.getDate() - index * 5);
      starts.push(start);
    }
  } else {
    for (let index = bucketCount - 1; index >= 0; index -= 1) {
      starts.push(new Date(now.getFullYear(), now.getMonth() - index, 1));
    }
  }

  const bucketIncidents = starts.map(() => [] as IncidentAggregate[]);
  incidents.forEach((incident) => {
    const createdAt = new Date(incident.created_at);
    const bucketIndex = starts.findIndex((start) => {
      const end =
        timeframe === '7D'
          ? new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1)
          : timeframe === '30D'
            ? new Date(start.getFullYear(), start.getMonth(), start.getDate() + 5)
            : new Date(start.getFullYear(), start.getMonth() + 1, 1);
      return createdAt >= start && createdAt < end;
    });
    if (bucketIndex >= 0) bucketIncidents[bucketIndex].push(incident);
  });

  return starts.map((start, index) => {
    const rows = bucketIncidents[index];
    const responseTimes = rows.flatMap((incident) => {
      if (!incident.accepted_at) return [];
      const minutes =
        (new Date(incident.accepted_at).getTime() - new Date(incident.created_at).getTime()) /
        60_000;
      return Number.isFinite(minutes) && minutes >= 0 ? [minutes] : [];
    });
    const baselineResponse = TREND_BASELINES[timeframe].response[index];
    const observedResponse = responseTimes.length
      ? responseTimes.reduce((sum, minutes) => sum + minutes, 0) / responseTimes.length
      : null;
    const resolved = rows.filter(
      (incident) => incident.status === 'STABILIZED' || incident.status === 'CLOSED'
    ).length;

    return {
      label:
        timeframe === '6M'
          ? start.toLocaleDateString('en-IN', { month: 'short' })
          : start.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }),
      responseMinutes:
        observedResponse === null
          ? baselineResponse
          : (baselineResponse * 4 + observedResponse) / 5,
      resolvedCases: TREND_BASELINES[timeframe].resolved[index] + resolved,
    };
  });
}

function getZonePoints(timeframe: Timeframe, incidents: IncidentAggregate[]): ZonePoint[] {
  const actualZones = new Map<string, ZonePoint>();
  incidents.forEach((incident) => {
    const prefix = incident.geohash?.slice(0, 3).toUpperCase();
    if (!prefix) return;
    const name = `Geo zone ${prefix}`;
    const zone = actualZones.get(name) || {
      name,
      roadTrauma: 0,
      cardiac: 0,
      silentSos: 0,
    };
    zone[getIncidentCategory(incident.trigger_type)] += 1;
    actualZones.set(name, zone);
  });
  return [...PERIOD_DATASETS[timeframe].zones, ...Array.from(actualZones.values()).slice(0, 4)];
}

function getStatusPoints(timeframe: Timeframe, incidents: IncidentAggregate[]) {
  const observed: Record<IncidentStatus, number> = { ...PERIOD_DATASETS[timeframe].statuses };
  incidents.forEach((incident) => {
    observed[incident.status] += 1;
  });
  return (Object.keys(observed) as IncidentStatus[]).map((status) => ({
    name: status.replace('_', ' '),
    value: observed[status],
    status,
  }));
}

export default function HealthMinistryPortal() {
  const {
    loading,
    profile,
    authorized,
    demoEvaluatorAccess,
    demoEvaluatorMode,
  } = usePortalAccess(['dispatcher', 'admin']);
  const [timeframe, setTimeframe] = useState<Timeframe>('30D');
  const [liveMetrics, setLiveMetrics] = useState<LiveMetrics>(EMPTY_METRICS);
  const [dataError, setDataError] = useState<string | null>(null);
  const [demoFallbackActive, setDemoFallbackActive] = useState(false);
  const httpsActive = useSyncExternalStore(
    subscribeToTransportStatus,
    getHttpsStatus,
    () => null
  );

  // Bumped per loadMetrics call so a slow, older response can't overwrite a newer one.
  const metricsRequestRef = useRef(0);

  const applyEvaluatorMetrics = useCallback(async (message: string, isCurrent: () => boolean) => {
    const baseline = PERIOD_DATASETS[timeframe].metrics;
    const evaluatorIncidents = await readEvaluatorIncidents();
    if (!isCurrent()) return;
    const incidents = evaluatorIncidents.map((incident) => ({
      id: incident.id,
      status: incident.status,
      trigger_type: incident.trigger_type,
      geohash: incident.geohash,
      created_at: incident.created_at,
      accepted_at: incident.accepted_at,
      stabilized_at: incident.stabilized_at,
      closed_at: incident.closed_at,
      triage_notes: incident.triage_notes,
    }));
    const timelySaves = incidents.filter((incident) => {
      if (incident.status !== 'STABILIZED' && incident.status !== 'CLOSED') return false;
      const resolvedAt = incident.stabilized_at || incident.closed_at;
      if (!resolvedAt) return false;
      const elapsedMinutes =
        (Date.parse(resolvedAt) - Date.parse(incident.created_at)) / 60_000;
      return Number.isFinite(elapsedMinutes) && elapsedMinutes >= 0 && elapsedMinutes <= 60;
    }).length;
    setLiveMetrics({
      totalIncidents: baseline.totalIncidents + incidents.length,
      goldenHourSaves: baseline.goldenHourSaves + timelySaves,
      averageResponseMinutes: baseline.averageResponseMinutes,
      responseSampleCount: null,
      activeResponders: baseline.activeResponders,
      aedUptime: baseline.aedUptime,
      incidents,
    });
    setDataError(message);
    setDemoFallbackActive(true);
  }, [timeframe]);

  const loadMetrics = useCallback(async (isActive: () => boolean) => {
    const requestId = ++metricsRequestRef.current;
    const isCurrent = () => isActive() && metricsRequestRef.current === requestId;

    if (demoEvaluatorAccess) {
      await applyEvaluatorMetrics(
        'Synthetic evaluator data only. No Supabase data is read or changed.',
        isCurrent
      );
      return;
    }

    const supabase = getSupabaseBrowserClient();
    const storedDemos = readDemoIncidents();
    const localResetIds = new Set(
      storedDemos.filter(isResetDemoIncident).map((incident) => incident.id)
    );
    const localDemos = storedDemos.filter((incident) => !isResetDemoIncident(incident));
    if (!supabase) {
      const localAggregates: IncidentAggregate[] = localDemos.map((incident) => ({
        id: incident.id,
        status: incident.status,
        trigger_type: incident.trigger_type,
        geohash: incident.geohash,
        created_at: incident.created_at,
        accepted_at: incident.accepted_at,
        stabilized_at: incident.stabilized_at,
        closed_at: incident.closed_at,
        triage_notes: incident.triage_notes,
      }));
      setLiveMetrics({
        ...EMPTY_METRICS,
        totalIncidents: PERIOD_DATASETS[timeframe].metrics.totalIncidents + localAggregates.length,
        goldenHourSaves: PERIOD_DATASETS[timeframe].metrics.goldenHourSaves,
        averageResponseMinutes: PERIOD_DATASETS[timeframe].metrics.averageResponseMinutes,
        activeResponders: PERIOD_DATASETS[timeframe].metrics.activeResponders,
        aedUptime: PERIOD_DATASETS[timeframe].metrics.aedUptime,
        incidents: localAggregates,
      });
      setDataError(null);
      setDemoFallbackActive(false);
      return;
    }

    const now = new Date();
    const start = new Date(now);
    start.setDate(start.getDate() - (timeframe === '7D' ? 7 : timeframe === '30D' ? 30 : 183));
    const incidentQuery = supabase
      .from('incidents')
      .select(
        'id, status, trigger_type, geohash, created_at, accepted_at, stabilized_at, closed_at, triage_notes',
        { count: 'exact' }
      )
      .gte('created_at', start.toISOString())
      // Newest first so the 1000-row cap drops the oldest rows; charts bucket by date.
      .order('created_at', { ascending: false })
      .limit(1000);

    const [incidentResult, responderResult, aedTotalResult, aedOnlineResult] = await Promise.all([
      incidentQuery,
      supabase
        .from('profiles')
        .select('id', { count: 'exact', head: true })
        .eq('role', 'responder')
        .eq('is_available', true)
        .not('responder_tier', 'is', null),
      supabase
        .from('hardware_nodes')
        .select('id', { count: 'exact', head: true })
        .eq('node_type', 'PULSEBOX_AED'),
      supabase
        .from('hardware_nodes')
        .select('id', { count: 'exact', head: true })
        .eq('node_type', 'PULSEBOX_AED')
        .eq('status', 'ONLINE'),
    ]);
    if (!isCurrent()) return;

    const errors = [
      incidentResult.error,
      responderResult.error,
      aedTotalResult.error,
      aedOnlineResult.error,
    ].filter((error): error is NonNullable<typeof error> => error !== null);
    if (errors.length && demoEvaluatorMode) {
      await applyEvaluatorMetrics(
        `Live aggregates are restricted (${errors.map((error) => error.message).join('; ')}); showing synthetic preview data.`,
        isCurrent
      );
      return;
    }
    setDataError(
      errors.length
        ? `Some live aggregates could not be loaded: ${errors.map((error) => error.message).join('; ')}`
        : null
    );

    const persistedRows = (incidentResult.data || []) as IncidentAggregate[];
    const resetDemoCount = persistedRows.filter(
      (incident) => isResetDemoIncident(incident) || localResetIds.has(incident.id)
    ).length;
    const persistedIncidents = persistedRows.filter(
      (incident) =>
        !isResetDemoIncident(incident) && !localResetIds.has(incident.id)
    );
    const persistedIds = new Set(persistedIncidents.map((incident) => incident.id));
    const localOnly = localDemos.filter((incident) => !persistedIds.has(incident.id));
    const localAggregates: IncidentAggregate[] = localOnly.map((incident) => ({
      id: incident.id,
      status: incident.status,
      trigger_type: incident.trigger_type,
      geohash: incident.geohash,
      created_at: incident.created_at,
      accepted_at: incident.accepted_at,
      stabilized_at: incident.stabilized_at,
      closed_at: incident.closed_at,
      triage_notes: incident.triage_notes,
    }));
    const incidentById = new Map(persistedIncidents.map((incident) => [incident.id, incident]));
    localAggregates.forEach((incident) => {
      incidentById.set(incident.id, incident);
    });
    const incidents = Array.from(incidentById.values());
    const timelySaves = incidents.filter((incident) => {
      if (incident.status !== 'STABILIZED' && incident.status !== 'CLOSED') return false;
      const resolvedAt = incident.stabilized_at || incident.closed_at;
      if (!resolvedAt) return false;
      const elapsedMinutes =
        (new Date(resolvedAt).getTime() - new Date(incident.created_at).getTime()) / 60_000;
      return Number.isFinite(elapsedMinutes) && elapsedMinutes >= 0 && elapsedMinutes <= 60;
    }).length;
    const responseTimes = incidents.flatMap((incident) => {
      if (!incident.accepted_at) return [];
      const minutes =
        (new Date(incident.accepted_at).getTime() - new Date(incident.created_at).getTime()) /
        60_000;
      return Number.isFinite(minutes) && minutes >= 0 ? [minutes] : [];
    });
    const aedTotal = aedTotalResult.count;

    setLiveMetrics({
      totalIncidents: incidentResult.error
        ? null
        : Math.max(0, (incidentResult.count ?? persistedIncidents.length) - resetDemoCount) +
          localOnly.length,
      goldenHourSaves: incidentResult.error ? null : timelySaves,
      averageResponseMinutes: responseTimes.length
        ? responseTimes.reduce((sum, value) => sum + value, 0) / responseTimes.length
        : null,
      responseSampleCount: incidentResult.error ? null : responseTimes.length,
      activeResponders: responderResult.error ? null : responderResult.count ?? 0,
      aedUptime:
        aedTotalResult.error || aedOnlineResult.error || aedTotal === null
          ? null
          : aedTotal === 0
            ? 0
            : ((aedOnlineResult.count || 0) / aedTotal) * 100,
      incidents: incidentResult.error ? [] : incidents,
    });
    setDemoFallbackActive(false);
  }, [applyEvaluatorMetrics, demoEvaluatorAccess, demoEvaluatorMode, timeframe]);

  useEffect(() => {
    if (!authorized) return;
    let active = true;
    const isActive = () => active;
    const refreshMetrics = () => {
      void loadMetrics(isActive).catch((error: unknown) => {
        if (!active) return;
        setDataError(
          `Metrics update failed: ${error instanceof Error ? error.message : 'Unknown error.'}`
        );
      });
    };
    // Responder GPS updates hit `profiles` many times a second; coalesce realtime events
    // into at most one full reload per REALTIME_REFRESH_MIN_INTERVAL_MS (trailing).
    let realtimeTimer: number | null = null;
    let lastRealtimeRefreshAt = 0;
    const scheduleRealtimeRefresh = () => {
      if (realtimeTimer !== null) return;
      const wait = Math.max(
        0,
        lastRealtimeRefreshAt + REALTIME_REFRESH_MIN_INTERVAL_MS - Date.now()
      );
      realtimeTimer = window.setTimeout(() => {
        realtimeTimer = null;
        lastRealtimeRefreshAt = Date.now();
        refreshMetrics();
      }, wait);
    };
    const initialLoad = setTimeout(() => {
      refreshMetrics();
    }, 0);
    const refreshInterval = window.setInterval(() => {
      refreshMetrics();
    }, 60_000);
    const supabase = demoEvaluatorAccess ? null : getSupabaseBrowserClient();
    const channel = supabase
      ?.channel('ministry-aggregate-refresh')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'incidents' },
        scheduleRealtimeRefresh
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'profiles' },
        scheduleRealtimeRefresh
      )
      .subscribe();
    const unsubscribeDemos = subscribeDemoIncidents(refreshMetrics);
    const unsubscribeEvaluator = subscribeEvaluatorIncidents(refreshMetrics);

    return () => {
      active = false;
      clearTimeout(initialLoad);
      if (realtimeTimer !== null) window.clearTimeout(realtimeTimer);
      window.clearInterval(refreshInterval);
      if (supabase && channel) void supabase.removeChannel(channel);
      unsubscribeDemos();
      unsubscribeEvaluator();
    };
  }, [authorized, demoEvaluatorAccess, loadMetrics, profile]);

  const trendData = useMemo(
    () => getTrendPoints(timeframe, liveMetrics.incidents),
    [liveMetrics.incidents, timeframe]
  );
  const zoneData = useMemo(
    () => getZonePoints(timeframe, liveMetrics.incidents),
    [liveMetrics.incidents, timeframe]
  );
  const statusData = useMemo(
    () => getStatusPoints(timeframe, liveMetrics.incidents),
    [liveMetrics.incidents, timeframe]
  );

  const periodMetrics = PERIOD_DATASETS[timeframe].metrics;
  const totalIncidents = liveMetrics.totalIncidents ?? periodMetrics.totalIncidents;
  const goldenHourSaves = liveMetrics.goldenHourSaves ?? periodMetrics.goldenHourSaves;
  // null = live data loaded but no accepted incidents to average; rendered as "—".
  const averageResponse: number | null =
    liveMetrics.responseSampleCount === 0
      ? null
      : liveMetrics.averageResponseMinutes ?? periodMetrics.averageResponseMinutes;
  const activeResponders = liveMetrics.activeResponders ?? periodMetrics.activeResponders;
  const aedUptime = liveMetrics.aedUptime ?? periodMetrics.aedUptime;
  const averageResponseLabel = averageResponse === null ? '—' : averageResponse.toFixed(1);

  const exportSummary = () => {
    const rows = [
      ['Metric', 'Value', 'Timeframe'],
      ['Total incidents', totalIncidents, timeframe],
      ['Golden-hour saves', goldenHourSaves, timeframe],
      ['Average response time (minutes)', averageResponseLabel, timeframe],
      ['Active verified responders', activeResponders, timeframe],
      ['PulseBox AED uptime (%)', aedUptime.toFixed(1), timeframe],
    ];
    const csv = rows.map((row) => row.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `pulseguard-ministry-summary-${timeframe.toLowerCase()}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  if (!authorized) {
    return (
      <div className="min-h-screen bg-[#05080F] p-8 text-center text-sm text-slate-300">
        {loading ? 'Loading your account...' : 'Redirecting to your assigned portal...'}
      </div>
    );
  }

  const kpis = [
    {
      label: 'Total Incidents / Golden Hour Saves',
      value: totalIncidents.toLocaleString('en-IN'),
      detail: `${goldenHourSaves.toLocaleString('en-IN')} resolved within 60 minutes`,
      icon: HeartPulse,
      color: 'text-red-300',
      border: 'border-red-500/30',
    },
    {
      label: 'Average Response Time',
      value: averageResponse === null ? '—' : `${averageResponseLabel} min`,
      detail: 'Incident creation to responder acceptance',
      icon: Clock3,
      color: 'text-cyan-300',
      border: 'border-cyan-500/30',
    },
    {
      label: 'Active Verified Responders',
      value: activeResponders.toLocaleString('en-IN'),
      detail: 'Verified responder pool snapshot for selected period',
      icon: UsersRound,
      color: 'text-emerald-300',
      border: 'border-emerald-500/30',
    },
    {
      label: 'PulseBox AED Uptime',
      value: `${aedUptime.toFixed(1)}%`,
      detail: 'Estimated average uptime for selected period',
      icon: Radio,
      color: 'text-amber-300',
      border: 'border-amber-500/30',
    },
  ];

  const complianceGroups: ComplianceGroup[] = [
    {
      title: 'DPDP Act & Rules 2025',
      level: 'PARTIAL',
      checks: [
        {
          label: 'Consent',
          level: profile?.dpdp_consent_granted ? 'ACTIVE' : 'PARTIAL',
          detail: profile?.dpdp_consent_granted
            ? 'The signed-in profile has explicit consent recorded.'
            : 'No active consent is recorded for the signed-in profile.',
        },
        {
          label: 'PII masking',
          level: 'ACTIVE',
          detail:
            'These analytics and AI projections omit patient names and phone numbers; only allowed clinical fields or aggregate counts are used.',
        },
        {
          label: 'Auto-erasure',
          level: 'PARTIAL',
          detail:
            'Incident closure revokes the ephemeral key and clears its in-memory reference. Encrypted incident and audit records remain retained.',
        },
      ],
    },
    {
      title: 'ABDM Readiness',
      level: 'PARTIAL',
      checks: [
        {
          label: 'ABHA M1',
          level: 'NOT INTEGRATED',
          detail: 'ABHA identity and M1 workflows are not connected in this prototype.',
        },
        {
          label: 'HPR Doctor Verification',
          level: 'PARTIAL',
          detail: 'HPR fields and responder tiers exist; external doctor verification is not integrated.',
        },
        {
          label: 'HFR Facility Mapping',
          level: 'NOT INTEGRATED',
          detail: 'No Health Facility Registry mapping or lookup is configured.',
        },
      ],
    },
    {
      title: 'PM-RAHAT 2026 Cashless Road Accident Alignment',
      level: 'NOT INTEGRATED',
      checks: [
        {
          label: '₹1.5L / 7-day PM-JAY stabilization readiness',
          level: 'NOT INTEGRATED',
          detail: 'No eligibility, cashless treatment, or settlement workflow is implemented.',
        },
        {
          label: 'eDAR / TMS 2.0 schema compatibility',
          level: 'NOT INTEGRATED',
          detail: 'No eDAR or TMS 2.0 schema adapter is present.',
        },
      ],
    },
    {
      title: 'Good Samaritan Protection Charter',
      level: 'NOT INTEGRATED',
      checks: [
        {
          label: 'MoHFW / GSR 594(E)',
          level: 'NOT INTEGRATED',
          detail: 'The application does not implement a legal protection or declaration workflow.',
        },
        {
          label: 'Voluntary identity & zero-fee responder shield',
          level: 'NOT INTEGRATED',
          detail: 'No fee handling or Good Samaritan identity-protection controls are configured.',
        },
      ],
    },
    {
      title: 'CERT-In Security Posture',
      level: 'PARTIAL',
      checks: [
        {
          label: 'RBAC enforcement',
          level: authorized ? 'ACTIVE' : 'PARTIAL',
          detail: 'Portal role checks and database RLS policies are in use.',
        },
        {
          label: '180-day audit log readiness',
          level: 'PARTIAL',
          detail: 'Consent audit events are stored; a 180-day retention policy is not configured.',
        },
        {
          label: 'HTTPS / TLS',
          level: httpsActive === null ? 'NOT CONFIRMED' : httpsActive ? 'ACTIVE' : 'PARTIAL',
          detail:
            httpsActive === null
              ? 'Checking the current browser transport.'
              : httpsActive
                ? 'This browser session is served over HTTPS; deployment policy is external.'
                : 'This session is not using HTTPS. Production TLS must be configured at the hosting edge.',
        },
      ],
    },
    {
      title: 'Clinical AI Safety',
      level: 'ACTIVE',
      checks: [
        {
          label: 'Decision-support only disclaimer',
          level: 'ACTIVE',
          detail: 'AI guidance is explicitly labeled as decision support, not a diagnosis.',
        },
        {
          label: '112 / 108 escalation',
          level: 'ACTIVE',
          detail: 'Guidance prompts and responder UI direct escalation to emergency services.',
        },
      ],
    },
  ];

  return (
    <div className="min-h-screen bg-[#05080F] text-slate-100">
      <AppNavbar profile={profile} />
      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        <section className="rounded-2xl border border-slate-800 bg-[#0B1120] p-5">
          <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
            <div className="min-w-0">
              <div className="flex items-center gap-2 font-mono text-xs text-emerald-300">
                <Landmark className="h-4 w-4" />
                PORTAL E · NATIONAL HEALTH RESPONSE ANALYTICS
              </div>
              <h1 className="mt-2 text-xl font-extrabold leading-tight text-white sm:text-2xl">
                Ministry of Health &amp; Family Welfare — National Golden-Hour Command
              </h1>
              <div className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-950/40 px-2.5 py-1 font-mono text-[10px] font-semibold text-emerald-200">
                <ShieldCheck className="h-3.5 w-3.5" />
                DPDP Controls • Anonymized Aggregate View
              </div>
              <div className="mt-2">
                <DemoEvaluatorBadge active={demoEvaluatorAccess || demoFallbackActive} />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-lg border border-slate-700 bg-slate-950/70 p-1">
                {(['7D', '30D', '6M'] as const).map((range) => (
                  <button
                    key={range}
                    type="button"
                    onClick={() => setTimeframe(range)}
                    aria-pressed={timeframe === range}
                    className={`rounded-md px-3 py-1.5 font-mono text-xs font-semibold transition ${
                      timeframe === range
                        ? 'bg-emerald-500/20 text-emerald-200'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {range}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={exportSummary}
                className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/20"
              >
                <Download className="h-4 w-4" />
                Export Summary CSV
              </button>
            </div>
          </div>
          {dataError && (
            <div
              role="status"
              className="mt-4 rounded-lg border border-amber-500/30 bg-amber-950/20 px-3 py-2 text-xs text-amber-200"
            >
              {dataError} Planning baseline remains visible where live data is unavailable.
            </div>
          )}
        </section>

        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {kpis.map((kpi) => {
            const Icon = kpi.icon;
            return (
              <article
                key={kpi.label}
                className={`rounded-2xl border ${kpi.border} bg-[#0B1120] p-4`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="text-xs font-medium leading-5 text-slate-400">{kpi.label}</div>
                  <Icon className={`h-4 w-4 shrink-0 ${kpi.color}`} />
                </div>
                <div className="mt-3 text-2xl font-bold tracking-tight text-white">{kpi.value}</div>
                <div className="mt-1 text-[11px] leading-4 text-slate-500">{kpi.detail}</div>
              </article>
            );
          })}
        </section>

        <section className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <article className="rounded-2xl border border-slate-800 bg-[#0B1120] p-4 sm:p-5">
            <div className="mb-4 flex items-start justify-between gap-4">
              <div>
                <h2 className="flex items-center gap-2 text-sm font-bold text-white">
                  <Activity className="h-4 w-4 text-emerald-400" />
                  Golden-Hour Response Time Progress
                </h2>
                <p className="mt-1 text-xs text-slate-500">
                  Resolution volume and acceptance time · live aggregate + planning baseline
                </p>
              </div>
              <span className="rounded border border-slate-700 px-2 py-1 font-mono text-[10px] text-slate-400">
                {timeframe}
              </span>
            </div>
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={trendData} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                  <defs>
                    <linearGradient id="resolvedFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#10b981" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="responseFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#38bdf8" stopOpacity={0.2} />
                      <stop offset="95%" stopColor="#38bdf8" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" />
                  <XAxis dataKey="label" tick={{ fill: '#94a3b8', fontSize: 11 }} />
                  <YAxis yAxisId="cases" tick={{ fill: '#94a3b8', fontSize: 11 }} />
                  <YAxis
                    yAxisId="minutes"
                    orientation="right"
                    tick={{ fill: '#94a3b8', fontSize: 11 }}
                  />
                  <Tooltip
                    contentStyle={{
                      background: '#0f172a',
                      border: '1px solid #334155',
                      borderRadius: 10,
                      color: '#e2e8f0',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: 11, color: '#cbd5e1' }} />
                  <Area
                    yAxisId="cases"
                    type="monotone"
                    dataKey="resolvedCases"
                    name="Resolved cases"
                    stroke="#10b981"
                    fill="url(#resolvedFill)"
                    strokeWidth={2}
                  />
                  <Area
                    yAxisId="minutes"
                    type="monotone"
                    dataKey="responseMinutes"
                    name="Avg. response (min)"
                    stroke="#38bdf8"
                    fill="url(#responseFill)"
                    strokeWidth={2}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </article>

          <article className="rounded-2xl border border-slate-800 bg-[#0B1120] p-4 sm:p-5">
            <div className="mb-4">
              <h2 className="flex items-center gap-2 text-sm font-bold text-white">
                <MapPin className="h-4 w-4 text-red-400" />
                Zone / Corridor-wise Emergency Breakdown
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                Coarse geohash aggregates; named corridor rows are illustrative planning baselines
              </p>
            </div>
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={zoneData} margin={{ top: 8, right: 8, left: -18, bottom: 4 }}>
                  <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" />
                  <XAxis
                    dataKey="name"
                    tick={{ fill: '#94a3b8', fontSize: 10 }}
                    interval={0}
                    angle={-12}
                    textAnchor="end"
                    height={46}
                  />
                  <YAxis tick={{ fill: '#94a3b8', fontSize: 11 }} />
                  <Tooltip
                    contentStyle={{
                      background: '#0f172a',
                      border: '1px solid #334155',
                      borderRadius: 10,
                      color: '#e2e8f0',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: 11, color: '#cbd5e1' }} />
                  <Bar dataKey="roadTrauma" name="Road Trauma" fill="#ef4444" radius={[3, 3, 0, 0]} />
                  <Bar dataKey="cardiac" name="Cardiac" fill="#f59e0b" radius={[3, 3, 0, 0]} />
                  <Bar dataKey="silentSos" name="Silent SOS" fill="#38bdf8" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </article>
        </section>

        <section className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)]">
          <article className="rounded-2xl border border-slate-800 bg-[#0B1120] p-4 sm:p-5">
            <h2 className="text-sm font-bold text-white">Incident Triage / Resolution Status</h2>
            <p className="mt-1 text-xs text-slate-500">
              Live status totals layered over a planning distribution
            </p>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={statusData}
                    dataKey="value"
                    nameKey="name"
                    cx="50%"
                    cy="48%"
                    innerRadius={58}
                    outerRadius={88}
                    paddingAngle={3}
                    stroke="#0B1120"
                  >
                    {statusData.map((entry) => (
                      <Cell key={entry.status} fill={STATUS_COLORS[entry.status]} />
                    ))}
                  </Pie>
                  <Tooltip
                    contentStyle={{
                      background: '#0f172a',
                      border: '1px solid #334155',
                      borderRadius: 10,
                      color: '#e2e8f0',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: 10, color: '#cbd5e1' }} />
                </PieChart>
              </ResponsiveContainer>
            </div>
          </article>

          <article className="rounded-2xl border border-emerald-500/20 bg-[#0B1120] p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="flex items-center gap-2 text-sm font-bold text-white">
                  <ShieldCheck className="h-4 w-4 text-emerald-400" />
                  AI Policy &amp; Hotspot Advisory
                </h2>
                <p className="mt-1 text-xs text-slate-500">
                  Deployment suggestions for policy review; verify against local dispatch data
                </p>
              </div>
              <span className="rounded-full border border-emerald-500/30 bg-emerald-950/30 px-2 py-1 font-mono text-[10px] text-emerald-300">
                PLANNING MODEL
              </span>
            </div>
            <div className="mt-4 space-y-3">
              {ADVISORIES.map((advisory) => (
                <div
                  key={advisory.corridor}
                  className="rounded-xl border border-slate-800 bg-slate-950/40 p-3"
                >
                  <div className="text-xs font-semibold text-red-300">{advisory.corridor}</div>
                  <div className="mt-1 text-sm font-medium text-slate-100">
                    {advisory.recommendation}
                  </div>
                  <div className="mt-1 text-xs leading-5 text-slate-400">{advisory.detail}</div>
                </div>
              ))}
            </div>
            <div className="mt-3 flex items-center gap-2 border-t border-slate-800 pt-3 text-[11px] text-slate-500">
              <UsersRound className="h-3.5 w-3.5 shrink-0" />
              No individual-level health, identity, or precise location data is shown.
            </div>
          </article>
        </section>

        <section className="rounded-2xl border border-slate-800 bg-[#0B1120] p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-white">
                MoHFW Regulatory &amp; Compliance Matrix
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                Current code and session posture only; badges are not certifications or legal advice.
              </p>
            </div>
            <span className="rounded border border-amber-500/30 bg-amber-950/20 px-2 py-1 font-mono text-[10px] text-amber-200">
              PROTOTYPE READINESS
            </span>
          </div>
          <div className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-2">
            {complianceGroups.map((group) => (
              <article
                key={group.title}
                className="rounded-xl border border-slate-800 bg-slate-950/40 p-3 sm:p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-bold text-slate-100">{group.title}</h3>
                  <span
                    className={`rounded-full border px-2 py-0.5 font-mono text-[9px] font-semibold ${getComplianceBadgeClass(group.level)}`}
                  >
                    {group.level}
                  </span>
                </div>
                <div className="mt-3 space-y-3">
                  {group.checks.map((check) => (
                    <div
                      key={check.label}
                      className="flex flex-col gap-1 border-t border-slate-800/80 pt-2.5 sm:flex-row sm:items-start sm:justify-between sm:gap-4"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-slate-200">{check.label}</div>
                        <p className="mt-0.5 text-[11px] leading-5 text-slate-500">
                          {check.detail}
                        </p>
                      </div>
                      <span
                        className={`w-fit shrink-0 rounded-full border px-2 py-0.5 font-mono text-[9px] font-semibold ${getComplianceBadgeClass(check.level)}`}
                      >
                        {check.level}
                      </span>
                    </div>
                  ))}
                </div>
              </article>
            ))}
          </div>
        </section>
      </main>
      <footer className="mx-auto max-w-7xl px-4 pb-6 text-center text-[11px] leading-5 text-slate-500 sm:px-6">
        Independent Civic-Tech Prototype aligned with MoHFW, ABDM, PM-RAHAT &amp; DPDP frameworks.
        Not an official Government of India portal.
      </footer>
    </div>
  );
}
