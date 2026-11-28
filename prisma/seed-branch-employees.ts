import { randomBytes } from 'node:crypto'
import { writeFileSync, unlinkSync } from 'node:fs'
import { resolve } from 'node:path'
import { PrismaClient } from '@prisma/client'
import * as bcrypt from 'bcrypt'

const prisma = new PrismaClient()

async function main() {
  if (!process.argv[2]) {
    throw new Error('Cần chỉ định đường dẫn đến tệp bàn giao mật khẩu mới.')
  }
  const outputPath = resolve(process.argv[2])
  const branches = await prisma.branch.findMany({
    where: { isActive: true, code: { not: null } },
    orderBy: { id: 'asc' },
  })
  const accounts = branches.map((branch) => {
    const username = `nv-${branch.code!.toLowerCase().replace('đ', 'd')}`
    const password = randomBytes(18).toString('base64url')
    return { branch, username, password }
  })
  const existing = await prisma.user.findMany({
    where: { username: { in: accounts.map((account) => account.username) } },
    select: { username: true, role: true, branchId: true },
  })
  const pending = accounts.filter(({ username, branch }) => {
    const user = existing.find((account) => account.username === username)
    if (user && (user.role !== 'employee' || user.branchId !== branch.id)) {
      throw new Error(`Tên đăng nhập ${username} đã được dùng cho tài khoản khác.`)
    }
    return !user
  })
  if (!pending.length) {
    console.log('Không có tài khoản cơ sở cần tạo.')
    return
  }

  const records = await Promise.all(pending.map(async ({ branch, username, password }) => ({
    username,
    passwordHash: await bcrypt.hash(password, 10),
    fullName: `Nhân viên ${branch.name}`,
    email: `${username}@staff.badmintonhub.local`,
    phone: `NV${randomBytes(6).toString('hex')}`,
    branchId: branch.id,
    role: 'employee' as const,
  })))
  const handoff = [
    'MÃ CƠ SỞ\tTÊN CƠ SỞ\tTÊN ĐĂNG NHẬP\tMẬT KHẨU BAN ĐẦU',
    ...pending.map(({ branch, username, password }) =>
      [branch.code, branch.name, username, password].join('\t')),
  ].join('\r\n')

  let wroteFile = false
  try {
    await prisma.$transaction(async (tx) => {
      await tx.user.createMany({ data: records })
      writeFileSync(outputPath, '\uFEFF' + handoff + '\r\n', { flag: 'wx', mode: 0o600 })
      wroteFile = true
    })
  } catch (error) {
    if (wroteFile) unlinkSync(outputPath)
    throw error
  }
  console.log(`Đã tạo ${records.length} tài khoản nhân viên và lưu tệp bàn giao mật khẩu.`)
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
}).finally(() => prisma.$disconnect())
