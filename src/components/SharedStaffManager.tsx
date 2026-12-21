import React, { useMemo, useState } from 'react';
import { Edit2, History, Plus, Search, Shield, UserCheck, UserX, X } from 'lucide-react';
import { parseFriendlyError } from '../firebase';
import { ALL_ROLES, canAssignRole, ROLE_LABELS } from '../security/rbac';
import { saveStaffMember } from '../services/firestoreService';
import type { StaffMember, UserProfile, UserRole } from '../types/models';

interface SharedStaffManagerProps {
  stationId: string;
  staff: StaffMember[];
  userProfile: UserProfile;
  effectiveRole: UserRole;
  onNotify: (type: 'success' | 'error' | 'warning', text: string) => void;
  onDataChanged: () => Promise<void>;
}

export const SharedStaffManager: React.FC<SharedStaffManagerProps> = ({
  stationId,
  staff,
  userProfile,
  effectiveRole,
  onNotify,
  onDataChanged,
}) => {
  const isSuperAdmin = effectiveRole === 'super_admin';
  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [editing, setEditing] = useState<StaffMember | null>(null);
  const [historyMember, setHistoryMember] = useState<StaffMember | null>(null);

  const [staffName, setStaffName] = useState('');
  const [staffCode, setStaffCode] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<UserRole>('shift_operator');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  const assignableRoles = useMemo(
    () => ALL_ROLES.filter((r) => canAssignRole(effectiveRole, r)),
    [effectiveRole]
  );

  const filteredStaff = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return staff.filter((s) => {
      if (roleFilter !== 'all' && s.role !== roleFilter) return false;
      if (!q) return true;
      return (
        s.staffName.toLowerCase().includes(q) ||
        s.staffCode.toLowerCase().includes(q) ||
        (s.phone || '').toLowerCase().includes(q)
      );
    });
  }, [staff, searchQuery, roleFilter]);

  const resetForm = () => {
    setEditing(null);
    setStaffName('');
    setStaffCode('');
    setPhone('');
    setRole('shift_operator');
    setReason('');
  };

  const startEdit = (member: StaffMember) => {
    if (!canAssignRole(effectiveRole, member.role, member.role)) {
      onNotify('error', 'Admin cannot edit Super Admin staff records.');
      return;
    }
    setEditing(member);
    setStaffName(member.staffName);
    setStaffCode(member.staffCode);
    setPhone(member.phone || '');
    setRole(member.role);
    setReason('');
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await saveStaffMember({
        existingStaffList: staff,
        existing: editing,
        stationId,
        staffName,
        role,
        phone,
        staffCode,
        isActive: editing ? editing.isActive : true,
        reason: reason.trim() || (editing ? 'Staff profile updated' : 'New staff member added'),
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
      });
      await onDataChanged();
      onNotify(
        'success',
        editing
          ? `Updated staff "${staffName}" in shared directory (historical transactions keep original snapshot name).`
          : `Added staff "${staffName}" (${staffCode}) to shared Firestore staff directory.`
      );
      resetForm();
    } catch (err) {
      onNotify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (member: StaffMember) => {
    if (!canAssignRole(effectiveRole, member.role, member.role)) {
      onNotify('error', 'Privilege escalation blocked: Admin cannot modify Super Admin staff records.');
      return;
    }
    setSaving(true);
    try {
      await saveStaffMember({
        existingStaffList: staff,
        existing: member,
        stationId,
        staffName: member.staffName,
        role: member.role,
        phone: member.phone,
        staffCode: member.staffCode,
        isActive: !member.isActive,
        reason: !member.isActive ? 'Reactivated staff member' : 'Deactivated staff member (historical records preserved)',
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
      });
      await onDataChanged();
      onNotify(
        'success',
        `${member.staffName} ${!member.isActive ? 'activated' : 'deactivated'}. Historical transactions remain unchanged.`
      );
    } catch (err) {
      onNotify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-base font-bold text-slate-900 flex items-center gap-2">
            <Shield className="w-4 h-4 text-slate-700" />
            Shared Staff Name Management ({staff.length} Staff — Real-Time Synchronized)
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Operates on one shared Firestore <code className="font-num">staff</code> collection across Admin, Super Admin, Operator dropdowns, and Audit Logs. Deactivating a staff member prevents new assignments without altering historical transactions.
          </p>
        </div>
        {!isSuperAdmin && (
          <span className="text-[11px] font-semibold px-2.5 py-1 bg-amber-50 border border-amber-200 text-amber-900 rounded">
            Admin Mode: Super Admin Role Protected
          </span>
        )}
      </div>

      {/* Add / Edit Form */}
      <form onSubmit={handleSave} className="p-4 bg-slate-50 border border-slate-200 rounded-md space-y-3 text-xs">
        <div className="flex items-center justify-between">
          <strong className="text-slate-900">
            {editing ? `Edit Staff Member (${editing.staffCode})` : 'Add New Staff Member'}
          </strong>
          {editing && (
            <button type="button" onClick={resetForm} className="inline-flex items-center gap-1 text-slate-500">
              <X className="w-3.5 h-3.5" /> Cancel
            </button>
          )}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
          <input
            type="text"
            required
            value={staffName}
            onChange={(e) => setStaffName(e.target.value)}
            placeholder="Full Staff Name *"
            className="px-3 py-2 bg-white border border-slate-300 rounded-md"
          />
          <input
            type="text"
            required
            value={staffCode}
            onChange={(e) => setStaffCode(e.target.value.toUpperCase())}
            placeholder="Staff Code (e.g., DEF-01) *"
            className="px-3 py-2 bg-white border border-slate-300 rounded-md font-num"
          />
          <input
            type="text"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="Phone Number"
            className="px-3 py-2 bg-white border border-slate-300 rounded-md font-num"
          />
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as UserRole)}
            className="px-3 py-2 bg-white border border-slate-300 rounded-md"
          >
            {assignableRoles.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </select>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 font-semibold text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5" />
            {saving ? 'Saving...' : editing ? 'Update Staff' : 'Add Staff'}
          </button>
        </div>
        {editing && (
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Audit reason for staff update (optional)"
            className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded-md"
          />
        )}
      </form>

      {/* Search & Role Filter */}
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by staff name, code, or phone..."
            className="w-full pl-8 pr-3 py-2 bg-white border border-slate-300 rounded-md"
          />
        </div>
        <select
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value)}
          className="px-3 py-2 bg-white border border-slate-300 rounded-md"
        >
          <option value="all">All Roles</option>
          {ALL_ROLES.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABELS[r]}
            </option>
          ))}
        </select>
      </div>

      {/* Staff Directory Table */}
      <div className="overflow-x-auto border border-slate-200 rounded-md">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
              <th className="py-2.5 px-4">Staff Name &amp; ID</th>
              <th className="py-2.5 px-3">Code</th>
              <th className="py-2.5 px-3">Role</th>
              <th className="py-2.5 px-3">Phone</th>
              <th className="py-2.5 px-3">Status</th>
              <th className="py-2.5 px-4 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {filteredStaff.map((m) => {
              const protectedSuperAdmin = m.role === 'super_admin' && !isSuperAdmin;
              return (
                <tr key={m.staffId} className={!m.isActive ? 'opacity-65 bg-slate-50' : ''}>
                  <td className="py-2.5 px-4">
                    <div className="font-semibold text-slate-900">{m.staffName}</div>
                    <div className="text-[11px] font-num text-slate-500">{m.staffId}</div>
                  </td>
                  <td className="py-2.5 px-3 font-num font-semibold text-slate-800">{m.staffCode}</td>
                  <td className="py-2.5 px-3 font-medium">{ROLE_LABELS[m.role]}</td>
                  <td className="py-2.5 px-3 font-num text-slate-600">{m.phone || '—'}</td>
                  <td className="py-2.5 px-3">
                    <span
                      className={`font-semibold ${m.isActive ? 'text-emerald-700' : 'text-red-700'}`}
                    >
                      {m.isActive ? 'ACTIVE' : 'INACTIVE'}
                    </span>
                  </td>
                  <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-2">
                    <button
                      type="button"
                      onClick={() => setHistoryMember(m)}
                      title="View staff audit history"
                      className="text-slate-600 hover:text-slate-900 inline-flex items-center gap-1"
                    >
                      <History className="w-3.5 h-3.5" />
                    </button>
                    {!protectedSuperAdmin ? (
                      <>
                        <button
                          type="button"
                          onClick={() => startEdit(m)}
                          title="Edit staff details"
                          className="text-slate-600 hover:text-slate-900"
                        >
                          <Edit2 className="w-3.5 h-3.5 inline" />
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void handleToggleActive(m)}
                          className={`inline-flex items-center gap-1 font-medium underline ${
                            m.isActive ? 'text-amber-700' : 'text-emerald-700'
                          }`}
                        >
                          {m.isActive ? (
                            <>
                              <UserX className="w-3.5 h-3.5" /> Deactivate
                            </>
                          ) : (
                            <>
                              <UserCheck className="w-3.5 h-3.5" /> Activate
                            </>
                          )}
                        </button>
                      </>
                    ) : (
                      <span className="text-[11px] text-slate-400">Protected</span>
                    )}
                  </td>
                </tr>
              );
            })}
            {filteredStaff.length === 0 && (
              <tr>
                <td colSpan={6} className="py-6 text-center text-slate-500">
                  No staff members match the current filter.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Staff History Modal */}
      {historyMember && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="bg-white border border-slate-200 rounded-lg max-w-lg w-full p-6 shadow-lg space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">
                Staff Change History — {historyMember.staffName} ({historyMember.staffCode})
              </h3>
              <button type="button" onClick={() => setHistoryMember(null)}>
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>
            <div className="max-h-72 overflow-y-auto divide-y divide-slate-200 text-xs">
              {(historyMember.history || []).map((h, i) => (
                <div key={i} className="py-2.5 space-y-0.5">
                  <div className="font-semibold text-slate-900">
                    {h.action.toUpperCase()} · {h.changedByName} ({ROLE_LABELS[h.changedByRole]})
                  </div>
                  <div className="font-num text-[11px] text-slate-500">{h.timestamp}</div>
                  {h.reason && <div className="text-slate-600">Reason: {h.reason}</div>}
                </div>
              ))}
              {(!historyMember.history || historyMember.history.length === 0) && (
                <div className="py-4 text-slate-500">No history entries recorded yet.</div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
