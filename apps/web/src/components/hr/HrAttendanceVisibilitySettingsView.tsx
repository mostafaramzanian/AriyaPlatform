'use client';

import * as React from 'react';
import { CoreError, CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { CoreSelect } from '@/components/core/CoreSelect';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  fetchHrAttendanceVisibilityPolicies,
  fetchHrOrganizationTree,
  upsertHrAttendanceVisibilityPolicy,
  type HrAttendanceVisibilityPolicy,
  type HrAttendanceVisibilityScope,
  type HrOrganizationNode,
} from '@/lib/hr-api';

const SCOPE_LABELS: Record<HrAttendanceVisibilityScope, string> = {
  SELF: 'خودم',
  DIRECT_REPORTS: 'زیرمجموعه مستقیم',
  REPORTING_TREE: 'درخت گزارش‌دهی',
  ORGANIZATION_UNIT: 'واحد سازمانی',
  TENANT: 'کل سازمان',
};

function flattenUnits(nodes: HrOrganizationNode[]): HrOrganizationNode[] {
  return nodes.flatMap((node) => [node, ...flattenUnits(node.children)]);
}

export function HrAttendanceVisibilitySettingsView() {
  const { permissions, isLoading } = useCorePermissions(true);
  const allowed = !isLoading && permissions.includes('hr.attendance.scope.manage');
  const [policies, setPolicies] = React.useState<HrAttendanceVisibilityPolicy[]>([]);
  const [units, setUnits] = React.useState<HrOrganizationNode[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [success, setSuccess] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [userId, setUserId] = React.useState('');
  const [scope, setScope] = React.useState<HrAttendanceVisibilityScope>('SELF');
  const [organizationUnitId, setOrganizationUnitId] = React.useState('');
  const [includeDescendants, setIncludeDescendants] = React.useState(false);
  const [canExport, setCanExport] = React.useState(false);

  React.useEffect(() => {
    if (!allowed) return;
    let active = true;
    Promise.all([fetchHrAttendanceVisibilityPolicies(), fetchHrOrganizationTree()])
      .then(([result, tree]) => {
        if (!active) return;
        setPolicies(result);
        setUnits(flattenUnits(tree.roots));
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : 'دریافت سیاست‌ها با خطا مواجه شد.');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [allowed]);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!allowed || saving) return;
    setSaving(true);
    setError(null);
    setSuccess(false);
    try {
      await upsertHrAttendanceVisibilityPolicy(userId.trim(), {
        scope,
        ...(scope === 'ORGANIZATION_UNIT' ? { organizationUnitId } : {}),
        includeDescendants: scope === 'ORGANIZATION_UNIT' && includeDescendants,
        canExport,
      });
      const result = await fetchHrAttendanceVisibilityPolicies();
      setPolicies(result);
      setSuccess(true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'ذخیره سیاست با خطا مواجه شد.');
    } finally {
      setSaving(false);
    }
  }

  if (isLoading) return <CoreLoading />;
  if (!allowed) return <CoreForbidden message="برای مدیریت محدوده مشاهده تردد به مجوز hr.attendance.scope.manage نیاز دارید." />;

  return (
    <div dir="rtl" className="space-y-core-gap">
      <h1 className="text-lg font-semibold">محدوده مشاهده تردد</h1>
      {error ? <CoreError message={error} /> : null}
      {success ? <p role="status" className="text-sm text-success">سیاست با موفقیت ذخیره شد.</p> : null}
      {loading ? <CoreLoading /> : (
        <div className="core-card overflow-x-auto p-core-card">
          <table className="w-full text-start text-sm">
            <thead><tr>{['شناسه کاربر', 'محدوده', 'واحد سازمانی', 'شامل زیرواحد‌ها', 'خروجی'].map((label) => <th key={label} className="p-2 text-start">{label}</th>)}</tr></thead>
            <tbody>{policies.map((policy) => (
              <tr key={policy.userId} className="border-t border-border">
                <td className="p-2" dir="ltr">{policy.userId}</td>
                <td className="p-2">{SCOPE_LABELS[policy.scope]}</td>
                <td className="p-2">{units.find((unit) => unit.id === policy.organizationUnitId)?.name ?? policy.organizationUnitId ?? '—'}</td>
                <td className="p-2">{policy.includeDescendants ? 'بله' : 'خیر'}</td>
                <td className="p-2">{policy.canExport ? 'بله' : 'خیر'}</td>
              </tr>
            ))}</tbody>
          </table>
          {policies.length === 0 ? <p className="p-2 text-muted-foreground">سیاستی ثبت نشده است.</p> : null}
        </div>
      )}
      <form onSubmit={save} className="core-card space-y-4 p-core-card">
        <h2 className="font-semibold">ثبت یا به‌روزرسانی سیاست</h2>
        <label className="block space-y-2"><span>شناسه کاربر</span><Input required value={userId} onChange={(event) => setUserId(event.target.value)} dir="ltr" /></label>
        <div className="space-y-2"><span id="attendance-scope-label">محدوده</span><CoreSelect ariaLabelledBy="attendance-scope-label" value={scope} onChange={(value) => setScope(value as HrAttendanceVisibilityScope)} options={Object.entries(SCOPE_LABELS).map(([value, label]) => ({ value, label }))} /></div>
        <div className="space-y-2"><span id="attendance-unit-label">واحد سازمانی</span><CoreSelect ariaLabelledBy="attendance-unit-label" disabled={scope !== 'ORGANIZATION_UNIT'} value={organizationUnitId} onChange={setOrganizationUnitId} options={[{ value: '', label: 'انتخاب واحد' }, ...units.map((unit) => ({ value: unit.id, label: unit.name }))]} /></div>
        <label className="flex items-center gap-2"><input type="checkbox" disabled={scope !== 'ORGANIZATION_UNIT'} checked={includeDescendants} onChange={(event) => setIncludeDescendants(event.target.checked)} />شامل زیرواحد‌ها</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={canExport} onChange={(event) => setCanExport(event.target.checked)} />اجازه خروجی</label>
        <Button type="submit" disabled={saving || loading || !userId.trim() || (scope === 'ORGANIZATION_UNIT' && !organizationUnitId)}>{saving ? 'در حال ذخیره...' : 'ذخیره سیاست'}</Button>
      </form>
    </div>
  );
}
