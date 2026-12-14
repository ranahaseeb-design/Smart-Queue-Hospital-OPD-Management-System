// Live Overview & Alerts (FR-15 live monitoring, FR-17 congestion alerts, SR-14 real-time refresh).
// Data: GET /admin/dashboard (kpis, trend, branches, departments[].doctors, servicePoints) and
// GET /admin/alerts, scoped by ?branchId=. The page re-fetches on socket events 'queue:updated' /
// 'alert' (debounced) and polls every 15 s while the socket is down (Decision 8).
// Layout: congestion alert strip, six "today at a glance" tiles, department load + alerts, then
// branches and service points. Forecasts and model accuracy have their own pages.
// Every number comes from the API; missing fields (trend, doctors) simply hide those extras.
import { useCallback, useMemo, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { Link } from 'react-router-dom';
import DataTable from '../components/DataTable.jsx';
import Icon from '../components/Icon.jsx';
import AlertStrip from '../components/AlertStrip.jsx';
import DepartmentMatrix from '../components/DepartmentMatrix.jsx';
import LiveIndicator from '../components/LiveIndicator.jsx';
import LiveKpiTile from '../components/LiveKpiTile.jsx';
import LiveToken from '@staff/components/LiveToken.jsx';
import {
  Badge, Card, CongestionBadge, EmptyState, ErrorBanner, LastUpdated, Loading, PageHeader, PageSkeleton,
} from '../components/ui.jsx';
import { useScope } from '../context/ScopeContext.jsx';
import { useResource } from '../hooks/useResource.js';
import { useLiveRefresh, LIVE_POLL_MS } from '../hooks/useLiveRefresh.js';
import { fmtMinutes, formatDateTime, timeAgo } from '../utils/format.js';
import { filterDepartments, kpiAnnouncement, trendSeries } from '../utils/overview.js';
import { ServicePointType } from './ServicePointsPage.jsx';

const LEVEL_RANK = { CRITICAL: 2, HIGH: 1, NORMAL: 0 };

/** `nowServing` may be a display number string or a { displayNumber } object. */
function nowServingText(v) {
  if (!v) return null;
  if (typeof v === 'string') return v;
  return v.displayNumber || (v.tokenNumber ? `#${v.tokenNumber}` : null);
}

function AlertList({ alerts, loading }) {
  if (loading && !alerts.length) return <Loading text="Loading alerts…" lines={3} />;
  if (!alerts.length) {
    return (
      <EmptyState icon="check" title="No active congestion alerts">
        All departments are within the configured thresholds.
      </EmptyState>
    );
  }
  return (
    <ul className="alert-list">
      {alerts.map((a) => (
        <li key={a.id ?? `${a.departmentId}-${a.at}-${a.level}`} className={`alert-item alert-${String(a.level).toLowerCase()}`}>
          <div className="alert-item-head">
            <CongestionBadge level={a.level} />
            <Badge tone={a.source === 'FORECAST' ? 'primary' : 'info'}>{a.source === 'FORECAST' ? 'Forecast' : 'Live'}</Badge>
            <span className="muted small" title={formatDateTime(a.at)}>{timeAgo(a.at)}</span>
          </div>
          <p className="alert-msg">{a.message}</p>
          <div className="alert-item-foot">
            <span className="muted small">{[a.branchName, a.departmentName].filter(Boolean).join(' · ')}</span>
            {a.departmentId !== undefined && a.departmentId !== null && (
              <Link className="link-btn" to={`/workload?departmentId=${encodeURIComponent(a.departmentId)}`}>
                Simulate staffing fix <span aria-hidden="true">→</span>
              </Link>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

export default function OverviewPage() {
  const { scopeQuery, branchName, branchId, branch } = useScope();
  const dash = useResource('/admin/dashboard', scopeQuery);
  const alerts = useResource('/admin/alerts', scopeQuery);
  const reduceMotion = useReducedMotion();
  const [deptFilter, setDeptFilter] = useState('');

  const refresh = useCallback(() => {
    dash.reload({ silent: true });
    alerts.reload({ silent: true });
  }, [dash.reload, alerts.reload]); // eslint-disable-line react-hooks/exhaustive-deps

  // Ignore queue events from other branches when a branch is selected.
  useLiveRefresh(refresh, {
    filter: (p) => !branchId || !p?.branchId || Number(p.branchId) === Number(branchId),
  });

  const data = dash.data || {};
  const kpis = data.kpis || {};
  const trend = useMemo(() => (Array.isArray(data.trend) ? data.trend : []), [data.trend]);
  const trendLabels = trend.map((p) => p?.hour);
  // The branch scope filters immediately on the client while the re-fetch for the new scope runs.
  const departments = useMemo(
    () => filterDepartments(Array.isArray(data.departments) ? data.departments : [], { branchId }),
    [data.departments, branchId],
  );
  const branches = Array.isArray(data.branches) ? data.branches : [];
  const servicePoints = (Array.isArray(data.servicePoints) ? data.servicePoints : [])
    .filter((sp) => !branchId || !branch?.name || !sp.branchName || sp.branchName === branch.name);

  // FR-15 input: department filter (client side, applied to the matrix, chart and alerts).
  const deptOptions = useMemo(() => departments
    .map((d) => ({ value: String(d.departmentId), label: `${d.name || d.specialty}${branchId ? '' : ` — ${d.branchName}`}` }))
    .sort((a, b) => a.label.localeCompare(b.label)), [departments, branchId]);
  const selectedDept = departments.find((d) => String(d.departmentId) === deptFilter);
  const deptRows = useMemo(
    () => filterDepartments(departments, { departmentId: selectedDept ? deptFilter : '' }),
    [departments, deptFilter, selectedDept],
  );
  const scopedAlerts = (Array.isArray(alerts.data) ? alerts.data : [])
    .filter((a) => !branchId || a.branchId === undefined || Number(a.branchId) === Number(branchId))
    .filter((a) => !selectedDept || String(a.departmentId) === deptFilter);
  // Order: CRITICAL before HIGH, live before forecast; live alerts newest first, forecast alerts
  // by forecast hour (soonest first) so the next expected peak is on top.
  const alertRows = [...scopedAlerts]
    .sort((a, b) => (LEVEL_RANK[b.level] ?? 0) - (LEVEL_RANK[a.level] ?? 0)
      || (a.source === 'FORECAST') - (b.source === 'FORECAST')
      || (a.source === 'FORECAST'
        ? String(a.at).localeCompare(String(b.at))
        : String(b.at).localeCompare(String(a.at))));
  const spRows = selectedDept
    ? servicePoints.filter((sp) => !sp.branchName || sp.branchName === selectedDept.branchName)
    : servicePoints;

  const congested = departments.filter((d) => d.congestionLevel === 'HIGH' || d.congestionLevel === 'CRITICAL').length;
  const levelTone = (lvl) => (lvl === 'CRITICAL' ? 'danger' : lvl === 'HIGH' ? 'warning' : 'default');
  const tiles = selectedDept ? [
    { key: 'waiting', label: 'Waiting', value: selectedDept.waiting, icon: 'users', tone: 'primary', hint: selectedDept.name || selectedDept.specialty },
    { key: 'avg', label: 'Avg current wait', value: selectedDept.avgWaitMinutes, unit: 'min', icon: 'schedules' },
    { key: 'max', label: 'Max current wait', value: selectedDept.maxWaitMinutes, unit: 'min', icon: 'alert', tone: levelTone(selectedDept.congestionLevel) },
    { key: 'doctors', label: 'Active doctors', value: selectedDept.activeDoctors, icon: 'doctors' },
    {
      key: 'load', label: 'Load (Eq. 4.3)',
      value: Number.isFinite(Number(selectedDept.congestionRatio)) && selectedDept.congestionRatio !== null ? Number(selectedDept.congestionRatio) * 100 : null,
      unit: '%', icon: 'workload', hint: <CongestionBadge level={selectedDept.congestionLevel} />,
    },
  ] : [
    {
      key: 'waiting', label: 'Waiting now', value: kpis.waiting, icon: 'users', tone: 'primary',
      hint: 'OPD, lab and pharmacy queues', trend: trendSeries(trend, 'waiting'),
    },
    { key: 'inService', label: 'Being served', value: kpis.inService, icon: 'doctors', trend: trendSeries(trend, 'inService') },
    { key: 'completed', label: 'Completed today', value: kpis.completedToday, icon: 'check', tone: 'success', trend: trendSeries(trend, 'completed') },
    { key: 'avg', label: 'Average wait', value: kpis.avgWaitMinutes, unit: 'min', icon: 'schedules', hint: 'OPD, from token to call, today', trend: trendSeries(trend, 'avgWaitMinutes') },
    { key: 'doctors', label: 'Doctors on duty', value: kpis.activeDoctors, icon: 'doctors' },
    {
      key: 'congested', label: 'Busy departments', value: congested, icon: 'alert', tone: congested ? 'warning' : 'default',
      hint: congested ? 'High or critical congestion' : 'All departments normal',
    },
  ];
  const announcement = kpiAnnouncement(tiles);

  const branchColumns = [
    { key: 'name', label: 'Branch', render: (r) => <strong>{r.name}</strong> },
    { key: 'waiting', label: 'Waiting', align: 'right' },
    { key: 'avgWaitMinutes', label: 'Avg wait', align: 'right', render: (r) => fmtMinutes(r.avgWaitMinutes) },
    {
      key: 'congestionLevel', label: 'Congestion', sortValue: (r) => LEVEL_RANK[r.congestionLevel] ?? 0,
      render: (r) => <CongestionBadge level={r.congestionLevel} />,
    },
  ];

  const spColumns = [
    { key: 'name', label: 'Service point', render: (r) => <strong>{r.name}</strong> },
    { key: 'type', label: 'Type', render: (r) => <ServicePointType type={r.type} /> },
    ...(branchId ? [] : [{ key: 'branchName', label: 'Branch' }]),
    { key: 'waiting', label: 'Waiting', align: 'right' },
    {
      key: 'nowServing', label: 'Now serving', sortValue: (r) => nowServingText(r.nowServing) || '',
      searchValue: (r) => nowServingText(r.nowServing),
      render: (r) => {
        const t = nowServingText(r.nowServing);
        return <LiveToken value={t} idle={<span className="muted">Idle</span>} />;
      },
    },
  ];

  return (
    <div className="page">
      <PageHeader
        title="Live Overview & Alerts"
        subtitle={`Today's OPD, lab and pharmacy queues — ${branchName}.`}
        actions={(
          <>
            <LastUpdated at={dash.updatedAt} refreshing={dash.refreshing} />
            <label className="inline-field">
              <span>Department</span>
              <select value={selectedDept ? deptFilter : ''} onChange={(e) => setDeptFilter(e.target.value)} aria-label="Department filter">
                <option value="">All departments</option>
                {deptOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </label>
            <button type="button" className="btn btn-secondary btn-icon" onClick={refresh} title="Refresh now" aria-label="Refresh now">
              <Icon name="refresh" size={16} />
            </button>
          </>
        )}
      />

      <AlertStrip alerts={scopedAlerts} />

      <ErrorBanner error={dash.error} onRetry={() => dash.reload()} />

      {dash.loading && !dash.data ? <PageSkeleton text="Loading live overview…" kpis={6} cards={2} /> : (
        <>
          <section className="kpi-section" aria-labelledby="kpi-heading">
            <div className="section-head">
              <h2 className="overline" id="kpi-heading">
                {selectedDept ? `${selectedDept.name || selectedDept.specialty} — right now` : 'Today at a glance'}
              </h2>
              <LiveIndicator refreshing={dash.refreshing} pollSeconds={LIVE_POLL_MS / 1000} />
              {!selectedDept && trend.length > 1 && <span className="muted small section-note">Sparklines: hourly trend today</span>}
            </div>
            <motion.div
              className="kpi-grid"
              key={selectedDept ? 'dept' : 'all'}
              initial={reduceMotion ? false : 'hidden'}
              animate="show"
              variants={{ hidden: {}, show: { transition: { staggerChildren: 0.045 } } }}
            >
              {tiles.map(({ key, ...t }) => (
                <motion.div
                  key={`${selectedDept ? 'd' : 'k'}-${key}`}
                  className="kpi-cell"
                  variants={{ hidden: { opacity: 0, y: 12 }, show: { opacity: 1, y: 0, transition: { type: 'spring', stiffness: 260, damping: 26 } } }}
                >
                  <LiveKpiTile {...t} trendLabels={trendLabels} />
                </motion.div>
              ))}
            </motion.div>
            <p className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</p>
          </section>


          <div className="grid-main-side">
            <Card
              title="Department load"
              subtitle="Patients waiting, waits and how full each department is. Expand a row to see its doctors."
              actions={(
                <div className="legend-row" aria-label="Utilisation legend">
                  <span><i className="legend-swatch util-swatch-low" /> &lt; 70 %</span>
                  <span><i className="legend-swatch util-swatch-mid" /> 70–85 %</span>
                  <span><i className="legend-swatch util-swatch-high" /> &gt; 85 %</span>
                </div>
              )}
            >
              <DepartmentMatrix
                rows={deptRows}
                showBranch={!branchId}
                emptyText={branchId ? 'This branch has no active departments.' : 'No departments are configured yet.'}
              />
            </Card>
            <Card
              title={`Alerts${alertRows.length ? ` (${alertRows.length})` : ''}`}
              subtitle="Live and forecast congestion above the configured thresholds (FR-17)."
              actions={<LastUpdated at={alerts.updatedAt} refreshing={alerts.refreshing} />}
              className="alerts-card"
              id="alerts"
            >
              <ErrorBanner error={alerts.error} onRetry={() => alerts.reload()} title="Could not load alerts" />
              <AlertList alerts={alertRows} loading={alerts.loading} />
            </Card>
          </div>

          <div className="grid-2">
            {!branchId && (
              <Card title="Branches" subtitle="Hospital-wide comparison.">
                <DataTable
                  columns={branchColumns}
                  rows={branches}
                  rowKey="branchId"
                  searchable={false}
                  initialSort={{ key: 'waiting', dir: 'desc' }}
                  emptyTitle="No branch data"
                  dense
                />
              </Card>
            )}
            <Card title="Service points" subtitle="Who is being served at each room and counter.">
              <DataTable columns={spColumns} rows={spRows} searchable={spRows.length > 8} dense pageSize={12}
                emptyTitle="No service points" initialSort={{ key: 'waiting', dir: 'desc' }} />
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
