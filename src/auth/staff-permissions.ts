export type StaffType = 'manager' | 'branch_staff'

export type StaffModuleKey =
  | 'bookings'
  | 'sales'
  | 'inventory'
  | 'training'
  | 'courts'
  | 'reports'
  | 'accounts'

export interface StaffPermissions {
  staffType: StaffType
  bookings: boolean
  sales: boolean
  inventory: boolean
  training: boolean
  courts: boolean
  reports: boolean
  accounts: boolean
  canView: boolean
  canEdit: boolean
  canDelete: boolean
}

export const DEFAULT_MANAGER_PERMISSIONS: StaffPermissions = {
  staffType: 'manager',
  bookings: true,
  sales: true,
  inventory: true,
  training: true,
  courts: true,
  reports: false,
  accounts: true,
  canView: true,
  canEdit: true,
  canDelete: true,
}

export const DEFAULT_BRANCH_STAFF_PERMISSIONS: StaffPermissions = {
  staffType: 'branch_staff',
  bookings: true,
  sales: true,
  inventory: true,
  training: false,
  courts: false,
  reports: false,
  accounts: false,
  canView: true,
  canEdit: true,
  canDelete: false,
}

export function resolveStaffPermissions(user: {
  role?: string
  permissions?: unknown
}): StaffPermissions | null {
  if (user.role !== 'employee') return null
  const raw =
    user.permissions && typeof user.permissions === 'object' && !Array.isArray(user.permissions)
      ? (user.permissions as Record<string, unknown>)
      : {}
  const staffType: StaffType = raw.staffType === 'manager' ? 'manager' : 'branch_staff'
  const base =
    staffType === 'manager' ? DEFAULT_MANAGER_PERMISSIONS : DEFAULT_BRANCH_STAFF_PERMISSIONS

  const bool = (key: keyof Omit<StaffPermissions, 'staffType'>): boolean =>
    typeof raw[key] === 'boolean' ? (raw[key] as boolean) : base[key]

  return {
    staffType,
    bookings: bool('bookings'),
    sales: bool('sales'),
    inventory: bool('inventory'),
    training: bool('training'),
    courts: bool('courts'),
    reports: false, // Chỉ duy nhất Admin xem được phần Báo cáo
    accounts: bool('accounts'),
    canView: bool('canView'),
    canEdit: bool('canEdit'),
    canDelete: bool('canDelete'),
  }
}

export function isStaffManager(user: { role?: string; permissions?: unknown } | null | undefined): boolean {
  if (!user || user.role !== 'employee') return false
  return resolveStaffPermissions(user)?.staffType === 'manager'
}

export function sanitizePermissionsInput(
  input: Record<string, unknown>,
  fallbackType: StaffType = 'branch_staff',
): StaffPermissions {
  const staffType: StaffType =
    input.staffType === 'manager'
      ? 'manager'
      : input.staffType === 'branch_staff'
        ? 'branch_staff'
        : fallbackType
  const base =
    staffType === 'manager' ? DEFAULT_MANAGER_PERMISSIONS : DEFAULT_BRANCH_STAFF_PERMISSIONS

  const bool = (key: keyof Omit<StaffPermissions, 'staffType'>): boolean =>
    typeof input[key] === 'boolean' ? (input[key] as boolean) : base[key]

  return {
    staffType,
    bookings: bool('bookings'),
    sales: bool('sales'),
    inventory: bool('inventory'),
    training: bool('training'),
    courts: bool('courts'),
    reports: false, // Chỉ duy nhất Admin xem được phần Báo cáo
    accounts: bool('accounts'),
    canView: bool('canView'),
    canEdit: bool('canEdit'),
    canDelete: bool('canDelete'),
  }
}

/** Map API URL path to the StaffModuleKey required for employee access */
export function resolveModuleFromPath(url: string): StaffModuleKey | null {
  const path = String(url || '').split('?')[0].replace(/^\/api(?=\/|$)/, '')
  if (/^\/(bookings|fixed-schedules|court-services)(\/|$)/.test(path)) return 'bookings'
  if (/^\/(orders|sales|pos|warranty|products|promotions)(\/|$)/.test(path)) return 'sales'
  if (/^\/(inventory|warehouses|transfers|suppliers|purchase-orders)(\/|$)/.test(path)) return 'inventory'
  if (/^\/training(\/|$)/.test(path)) return 'training'
  if (/^\/(courts|branches)(\/|$)/.test(path)) return 'courts'
  if (/^\/(stats|reports|analytics|dashboard|audit|document-audit)(\/|$)/.test(path)) return 'reports'
  if (/^\/users(\/|$)/.test(path)) return 'accounts'
  return null
}
