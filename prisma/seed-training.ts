import { PrismaClient } from '@prisma/client'
import * as bcrypt from 'bcrypt'
import type { PrismaService } from '../src/prisma/prisma.service'
import { TrainingService } from '../src/training/training.service'

const prisma = new PrismaClient()

async function main() {
  console.log('🌱 Seed dữ liệu đào tạo mới (Lớp theo tháng lịch thứ & Lớp kèm riêng 5/10/15/20 buổi)...')

  const admin = await prisma.user.findFirst({ where: { role: 'admin' } })
  const branch = await prisma.branch.findUnique({ where: { code: 'V1' } })
  const court = branch
    ? await prisma.court.findFirst({ where: { branchId: branch.id }, orderBy: { id: 'asc' } })
    : null

  if (!admin || !branch?.isActive || !court) {
    throw new Error('Cần có tài khoản admin và sân tại cơ sở V1 đang hoạt động')
  }

  // 1. Tài khoản Huấn luyện viên (HLV)
  const coachPw = await bcrypt.hash('Coach@123', 10)
  const coach1 = await prisma.user.upsert({
    where: { username: 'hlv1' },
    update: { role: 'coach' },
    create: {
      username: 'hlv1',
      passwordHash: coachPw,
      fullName: 'HLV Nguyễn Minh Tuấn',
      email: 'hlv1@badmintonhub.vn',
      phone: '0908880001',
      role: 'coach',
      gender: 'nam',
    },
  })

  const coach2 = await prisma.user.upsert({
    where: { username: 'hlv2' },
    update: { role: 'coach' },
    create: {
      username: 'hlv2',
      passwordHash: coachPw,
      fullName: 'HLV Trần Thu Hà',
      email: 'hlv2@badmintonhub.vn',
      phone: '0908880002',
      role: 'coach',
      gender: 'nu',
    },
  })

  // 2. Các lớp học chuẩn theo mô hình mới
  // Lớp 1: Lớp Nhí mở T3, T5, T7, CN (HV đăng ký T3-T5 thì học bù vào T7-CN)
  const classKidMonthly = await prisma.trainingClass.upsert({
    where: { code: 'DEMO-NHI-01' },
    update: {
      name: 'Lớp Nhí T3 - T5 - T7 - CN (17:30)',
      classType: 'monthly',
      audience: 'kid',
      pricePerSession: 150000,
      extraSessionFee: 150000,
      weekdays: [2, 4, 6, 0],
      isActive: true,
    },
    create: {
      code: 'DEMO-NHI-01',
      name: 'Lớp Nhí T3 - T5 - T7 - CN (17:30)',
      classType: 'monthly',
      audience: 'kid',
      pricePerSession: 150000,
      extraSessionFee: 150000,
      coachId: coach1.id,
      branchId: branch.id,
      courtId: court?.id ?? null,
      weekdays: [2, 4, 6, 0],
      timeStart: '17:30',
      timeEnd: '19:00',
      capacity: 14,
      isActive: true,
    },
  })

  // Lớp 2: Lớp Nhí sáng cuối tuần & ngày thường của HLV Thu Hà (mở T3, T5, T7, CN lúc 08:00)
  const classKidMorning = await prisma.trainingClass.upsert({
    where: { code: 'DEMO-NHI-02' },
    update: {
      name: 'Lớp Nhí Sáng T3 - T5 - T7 - CN (08:00)',
      classType: 'monthly',
      audience: 'kid',
      pricePerSession: 150000,
      extraSessionFee: 150000,
      weekdays: [2, 4, 6, 0],
      isActive: true,
    },
    create: {
      code: 'DEMO-NHI-02',
      name: 'Lớp Nhí Sáng T3 - T5 - T7 - CN (08:00)',
      classType: 'monthly',
      audience: 'kid',
      pricePerSession: 150000,
      extraSessionFee: 150000,
      coachId: coach2.id,
      branchId: branch.id,
      courtId: court?.id ?? null,
      weekdays: [2, 4, 6, 0],
      timeStart: '08:00',
      timeEnd: '09:30',
      capacity: 14,
      isActive: true,
    },
  })

  // Lớp 3: Lớp Lớn mở T2, T4, T6, CN (HV đăng ký T2-T4 thì học bù vào T6-CN)
  const classAdultMonthly = await prisma.trainingClass.upsert({
    where: { code: 'DEMO-LON-01' },
    update: {
      name: 'Lớp Lớn T2 - T4 - T6 - CN (19:30)',
      classType: 'monthly',
      audience: 'adult',
      pricePerSession: 150000,
      extraSessionFee: 150000,
      weekdays: [1, 3, 5, 0],
      isActive: true,
    },
    create: {
      code: 'DEMO-LON-01',
      name: 'Lớp Lớn T2 - T4 - T6 - CN (19:30)',
      classType: 'monthly',
      audience: 'adult',
      pricePerSession: 150000,
      extraSessionFee: 150000,
      coachId: coach1.id,
      branchId: branch.id,
      courtId: court?.id ?? null,
      weekdays: [1, 3, 5, 0],
      timeStart: '19:30',
      timeEnd: '21:00',
      capacity: 14,
      isActive: true,
    },
  })

  // Lớp 4: Lớp Kèm riêng (Gói 5 / 10 / 15 / 20 buổi) do HLV Thu Hà phụ trách
  const classPrivate = await prisma.trainingClass.upsert({
    where: { code: 'DEMO-RIENG-01' },
    update: {
      name: 'Kèm riêng Kỹ thuật Chuyên sâu (T7 - CN)',
      classType: 'private',
      audience: 'adult',
      pricePerSession: 300000,
      extraSessionFee: 300000,
      weekdays: [6, 0],
      isActive: true,
    },
    create: {
      code: 'DEMO-RIENG-01',
      name: 'Kèm riêng Kỹ thuật Chuyên sâu (T7 - CN)',
      classType: 'private',
      audience: 'adult',
      pricePerSession: 300000,
      extraSessionFee: 300000,
      coachId: coach2.id,
      branchId: branch.id,
      courtId: court?.id ?? null,
      weekdays: [6, 0],
      timeStart: '10:00',
      timeEnd: '11:30',
      capacity: 4,
      isActive: true,
    },
  })

  // 3. Học viên mẫu theo đúng quy tắc mới
  const training = new TrainingService(prisma as PrismaService)
  const seedStudents = [
    {
      fullName: 'Bé Lê Gia Bảo',
      email: 'hv0001@badmintonhub.vn',
      phone: '0919000001',
      guardianName: 'Lê Văn Hùng',
      guardianPhone: '0919000001',
      trainingMode: 'monthly' as const,
      audience: 'kid' as const,
      price: 150000,
      packageTotalSessions: null,
      startDate: new Date('2026-11-01T00:00:00.000Z'),
      classId: classKidMonthly.id,
      registeredWeekdays: [2, 4], // Học cố định T3, T5 -> Bù T7, CN
      dob: new Date('2016-05-12'),
    },
    {
      fullName: 'Bé Phạm Minh Anh',
      email: 'hv0002@badmintonhub.vn',
      phone: '0919000002',
      guardianName: 'Phạm Thị Lan',
      guardianPhone: '0919000002',
      trainingMode: 'monthly' as const,
      audience: 'kid' as const,
      price: 150000,
      packageTotalSessions: null,
      startDate: new Date('2026-11-14T00:00:00.000Z'), // Vào giữa tháng từ 14/11!
      classId: classKidMorning.id,
      registeredWeekdays: [6, 0], // Học cố định T7, CN (HLV Thu Hà mở T7 28/11 thấy ngay!) -> Bù T3, T5
      dob: new Date('2015-09-20'),
    },
    {
      fullName: 'Hoàng Quốc Khánh',
      email: 'hv0003@badmintonhub.vn',
      phone: '0919000003',
      guardianName: null,
      guardianPhone: null,
      trainingMode: 'monthly' as const,
      audience: 'adult' as const,
      price: 150000,
      packageTotalSessions: null,
      startDate: new Date('2026-11-01T00:00:00.000Z'),
      classId: classAdultMonthly.id,
      registeredWeekdays: [1, 3], // Đăng ký Thứ 2 & Thứ 4 -> đếm đúng ngày T2 + T4 trong tháng!
      dob: new Date('2004-03-15'),
    },
    {
      fullName: 'Nguyễn Minh Khôi',
      email: 'hv0004@badmintonhub.vn',
      phone: '0919000004',
      guardianName: null,
      guardianPhone: null,
      trainingMode: 'private' as const,
      audience: 'adult' as const,
      price: 300000,
      packageTotalSessions: 10, // Gói kèm riêng 10 buổi
      startDate: new Date('2026-11-01T00:00:00.000Z'),
      classId: classPrivate.id,
      registeredWeekdays: [6, 0],
      dob: new Date('2001-08-10'),
    },
  ]

  for (const s of seedStudents) {
    if (await prisma.user.findUnique({ where: { email: s.email } })) continue
    const { issuedCredentials } = await training.createStudent({
      fullName: s.fullName,
      email: s.email,
      phone: s.phone,
      dateOfBirth: s.dob.toISOString().slice(0, 10),
      trainingMode: s.trainingMode,
      audience: s.audience,
      lockedPricePerSession: s.price,
      packageTotalSessions: s.packageTotalSessions,
      startDate: s.startDate.toISOString().slice(0, 10),
      guardianName: s.guardianName ?? undefined,
      guardianPhone: s.guardianPhone ?? undefined,
      classId: s.classId,
      registeredWeekdays: s.registeredWeekdays,
      password: 'Student@123',
    }, admin.id)
    console.log(`   - Đã tạo học viên mẫu ${issuedCredentials.studentCode}`)
  }

  console.log('✅ Seed đào tạo mới hoàn tất!')
  console.log('   - HLV: hlv1 / Coach@123, hlv2 / Coach@123')
}

main()
  .catch((e) => {
    console.error('❌ Seed training lỗi:', e)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
