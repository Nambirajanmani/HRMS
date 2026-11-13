// Pure functions, checked against hand-worked numbers (no HTTP)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { calculatePay } from '../src/services/payrollService.js'
import { csvCell, toCsv } from '../src/utils/csv.js'
import { describeAudit, diffAudit } from '../src/services/auditDescribe.js'

const structure = {
  basic: 30000, hra: 12000, conveyance: 1600, specialAllowance: 6400, otherAllowances: 0,
  providentFund: 3600, professionalTax: 200, incomeTax: 1000, otherDeductions: 0,
}

test('payroll: full month pays full salary minus fixed deductions', () => {
  const r = calculatePay({ structure, basisDays: 22, payableDays: 22, lopDays: 0 })
  assert.equal(r.gross, 50000)
  assert.equal(r.totalDeductions, 3600 + 200 + 1000)
  assert.equal(r.net, 45200)
  assert.equal(r.paidDays, 22)
})

test('payroll: loss of pay reduces earnings and PF pro rata, PT/TDS stay fixed', () => {
  // 2.5 LOP days out of 22: factor = 19.5 / 22
  const r = calculatePay({ structure, basisDays: 22, payableDays: 22, lopDays: 2.5 })
  const f = 19.5 / 22
  const round = (n) => Math.round(n * 100) / 100
  const gross = round(30000 * f) + round(12000 * f) + round(1600 * f) + round(6400 * f)
  assert.equal(r.gross, round(gross))
  assert.equal(r.deductions.find((d) => d.key === 'providentFund').amount, round(3600 * f))
  assert.equal(r.deductions.find((d) => d.key === 'professionalTax').amount, 200)
  assert.equal(r.net, round(r.gross - round(3600 * f) - 200 - 1000))
})

test('payroll: mid-month joiner is paid only for days employed', () => {
  const r = calculatePay({ structure: { ...structure, providentFund: 0, incomeTax: 0 }, basisDays: 22, payableDays: 12, lopDays: 0 })
  assert.equal(r.paidDays, 12)
  assert.equal(r.gross, Math.round(50000 * 12 / 22 * 100) / 100)
})

test('payroll: bonus is added in full and extra deduction taken', () => {
  const r = calculatePay({ structure, basisDays: 22, payableDays: 22, lopDays: 0, bonus: 5000, extraDeduction: 300 })
  assert.equal(r.gross, 55000)
  assert.equal(r.net, 55000 - 4800 - 300)
})

test('payroll: net pay never goes negative; deductions are capped and flagged', () => {
  const r = calculatePay({ structure: { ...structure, incomeTax: 100000 }, basisDays: 22, payableDays: 22, lopDays: 0 })
  assert.equal(r.net, 0)
  assert.equal(r.capped, true)
})

test('payroll: LOP larger than payable days gives zero pay, not negative days', () => {
  const r = calculatePay({ structure, basisDays: 22, payableDays: 10, lopDays: 15 })
  assert.equal(r.paidDays, 0)
  assert.equal(r.gross, 0)
  assert.equal(r.net, 0)
  assert.equal(r.deductions.length, 0, 'no fixed deductions in a month with no paid days')
})

test('CSV: formula injection is neutralised, numbers are left alone', () => {
  assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`)
  assert.equal(csvCell('+1 555'), "'+1 555")
  assert.equal(csvCell('@sum'), "'@sum")
  assert.equal(csvCell('-12.5'), '-12.5')
  assert.equal(csvCell('a,b'), '"a,b"')
  assert.equal(csvCell(null), '')
})

test('CSV: BOM and CRLF line endings for Excel', () => {
  const out = toCsv([['a', 'b'], [1, 2]])
  assert.ok(out.startsWith('﻿'))
  assert.equal(out, '﻿a,b\r\n1,2\r\n')
})

test('audit: readable descriptions and field diffs', () => {
  const log = { action: 'UPDATE', resource: 'employees', resourceId: 'x', userId: 'u', oldValues: { phone: '1', city: 'A' }, newValues: { phone: '2', city: 'A', firstName: 'Ann', lastName: 'Lee' } }
  assert.equal(describeAudit(log), 'updated employee Ann Lee')
  assert.deepEqual(diffAudit(log).map((d) => d.field).sort(), ['firstName', 'lastName', 'phone'])
  assert.equal(describeAudit({ action: 'PASSWORD_CHANGE', resource: 'users', resourceId: 'u', userId: 'u' }), 'changed their password')
  assert.equal(describeAudit({ action: 'UPDATE', resource: 'payroll_runs', newValues: { month: '2026-10' } }), 'updated payroll run Oct 2026')
})
