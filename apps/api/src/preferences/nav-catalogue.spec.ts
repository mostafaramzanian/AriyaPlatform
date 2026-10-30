import { isNavTargetAllowed, NAV_TARGETS, navTargetFor } from './nav-catalogue';

for (const [domain, path] of [['leave', '/admin/hr/leave'], ['mission', '/admin/hr/missions']] as const) {
  describe(`${domain} workspace navigation`, () => {
    it.each(['read.self', 'read.team', 'read', 'approve'])('accepts a single %s grant', (suffix) => {
      expect(isNavTargetAllowed(path, new Set([`hr.${domain}.${suffix}`]))).toBe(true);
    });
    it('rejects missing grants and does not keep legacy child targets', () => {
      expect(isNavTargetAllowed(path, new Set())).toBe(false);
      expect(isNavTargetAllowed(path, new Set([`hr.${domain}.manage`, `hr.${domain}.policy`]))).toBe(false);
      expect(navTargetFor(`${path}/team`)).toBeUndefined();
      expect(navTargetFor(`${path}/approvals`)).toBeUndefined();
      expect(navTargetFor(path)?.anyOfPermissions).toHaveLength(4);
    });
  });
}
it('declares exactly two operational leave/mission targets and preserves configuration targets', () => {
  expect(NAV_TARGETS.filter(({ href }) => /^\/admin\/hr\/(leave|missions)(\/(team|approvals))?$/.test(href))).toHaveLength(2);
  expect(navTargetFor('/admin/hr/leave-policies')?.permission).toBe('hr.leave.policy');
  expect(navTargetFor('/admin/hr/missions/configuration')?.permission).toBe('hr.mission.policy');
});
