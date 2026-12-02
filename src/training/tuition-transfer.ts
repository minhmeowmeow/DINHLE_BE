export function normalizeTransferContent(input: string): string {
  return String(input || '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^a-zA-Z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function tuitionTransferContent(student: {
  user: { fullName: string }
  trainingMode: string
  audience: string
  isGaChien?: boolean
  branch?: { code: string | null; name: string } | null
}, month: string) {
  const branch = student.branch?.code === 'V1' ? 'Vin' : student.branch?.name
  const group = student.trainingMode === 'private' ? 'Rieng'
    : student.isGaChien ? 'Ga Chien' : student.audience === 'adult' ? 'Lon' : 'Nhi'
  const period = `${group} thang ${Number(month.slice(5))}`
  const site = normalizeTransferContent(branch ?? '').slice(0, 30).trimEnd()
  const suffix = [site, period].filter(Boolean).join(' ')
  // SePay limits the VietQR description to 94 characters.
  const name = normalizeTransferContent(student.user.fullName).slice(0, 94 - suffix.length - 1).trimEnd()
  return [name, suffix].filter(Boolean).join(' ')
}
