import { useEffect, useRef, useState } from 'react'
import { toPng, toSvg } from 'html-to-image'
import { buildTablePdf } from '../reportPdf'
import { api } from '../api'
import { vehicleTypeOf } from '../vehicleTypes'
import { driverOf } from '../drivers'
import { usedForOf } from '../usedFor'
import { supervisorOf } from '../supervisors'
import { findThreshold } from '../thresholds'
import { dayRange } from '../reportRange'
import { logActivity } from '../activityLogger'
import LoadingOverlay from './LoadingOverlay'
import { useNotifications } from '../NotificationContext'
import { useThresholdVersion } from '../ThresholdContext'

const COLUMNS = [
  { key: 'sr', label: 'Sr', align: 'text-center', noWrap: true },
  { key: 'vehicleCode', label: 'Vehicle Code', align: 'text-left' },
  { key: 'vehType', label: 'Veh Type', align: 'text-left' },
  { key: 'driverName', label: 'Driver Name', align: 'text-left' },
  { key: 'usedFor', label: 'Used For', align: 'text-left' },
  { key: 'supervisor', label: 'Supervisor', align: 'text-left' },
  { key: 'mileage', label: 'Mileage', align: 'text-right' },
  { key: 'workingHours', label: 'Working Hours', align: 'text-right' },
  { key: 'status', label: 'Status', align: 'text-center' },
  { key: 'lastUpdated', label: 'Last Updated', align: 'text-left' },
]

const NUMERIC_KEYS = new Set(['mileage', 'workingHours'])

const AUTO_REFRESH_MS = 60 * 1000

const DATA_COLUMNS = COLUMNS.slice(2)

const COLUMN_WIDTHS = [
  '5%',
  '11%',
  '12%',
  '13%',
  '11%',
  '11%',
  '8%',
  '10%',
  '7%',
  '12%',
]

const MOBILE_COLUMN_WIDTHS = [
  '7%',
  '13%',
  '10%',
  '11%',
  '10%',
  '10%',
  '8%',
  '9%',
  '10%',
  '12%',
]

function useIsNarrow() {
  const query = '(max-width: 639px)'
  const [narrow, setNarrow] = useState(
    () => typeof window !== 'undefined' && window.matchMedia(query).matches,
  )
  useEffect(() => {
    const mq = window.matchMedia(query)
    const onChange = (event) => setNarrow(event.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  return narrow
}

const PDF_ALIGN = {
  'text-center': 'center',
  'text-right': 'right',
  'text-left': 'left',
}

const PDF_LABELS = {
  sr: 'Sr',
  vehicleCode: 'Vehicle Code',
  vehType: 'Veh Type',
  driverName: 'Driver Name',
  usedFor: 'Used For',
  supervisor: 'Supervisor',
  mileage: 'Mileage',
  workingHours: 'Whours',
  status: 'Status',
  lastUpdated: 'Last Update Time',
}

const PDF_WIDTH_SAMPLE = { sr: '999' }

const PDF_MUTED = [156, 163, 175]

const outlineBtnClass =
  'rounded-full border border-green-300 bg-white px-5 py-2 text-sm font-semibold text-green-700 transition-all duration-200 hover:border-green-600 hover:bg-green-50 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-white'
const PDF_OK_TEXT = [120, 53, 15]
const PDF_LOW_TEXT = [234, 88, 12]
const PDF_ZEBRA = [240, 253, 244]

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]

function formatDate(date) {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function formatDay(date) {
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`
}

function formatTime(date) {
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

function formatStamp(date) {
  return `${formatDay(date)}, ${formatTime(date)}`
}

function normalizeKey(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
}

function parseNumber(value) {
  const n = parseFloat(String(value ?? '').replace(/[^0-9.]/g, ''))
  return Number.isFinite(n) ? n : null
}

function parseDuration(value) {
  const text = String(value ?? '').trim()
  if (!text) return null
  const parts = text.split(':').map((part) => parseFloat(part))
  if (parts.some((part) => !Number.isFinite(part))) return null
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  if (parts.length === 2) return parts[0] * 3600 + parts[1] * 60
  return parts[0] * 3600
}

function formatDuration(totalSeconds) {
  const seconds = Math.max(0, Math.round(totalSeconds))
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function mergeMileage(values) {
  if (values.length === 1) return values[0] ?? ''
  const numbers = values.map(parseNumber).filter((n) => n !== null)
  if (numbers.length === 0) return ''
  const total = numbers.reduce((sum, n) => sum + n, 0)
  return String(Math.round(total * 10) / 10)
}

function mergeHours(values) {
  if (values.length === 1) return values[0] ?? ''
  const durations = values.map(parseDuration)
  if (durations.every((d) => d === null)) return ''
  const total = durations.reduce((sum, d) => sum + (d ?? 0), 0)
  return formatDuration(total)
}

function formatMileage(value) {
  const n = parseNumber(value)
  return n === null ? '' : n.toFixed(2)
}

function computeStatus(code, reportMap) {
  const threshold = findThreshold(displayValue(code, 'vehType', reportMap))
  if (!threshold) return ''
  const mileage = parseNumber(displayValue(code, 'mileage', reportMap))
  const hours = parseDuration(displayValue(code, 'workingHours', reportMap))
  const requiredHours = parseDuration(threshold.workingHours)
  if (mileage === null || hours === null) return ''
  const mileageOk = mileage >= threshold.mileage
  const hoursOk = requiredHours === null || hours >= requiredHours
  return mileageOk && hoursOk ? 'Ok' : 'Low'
}

function pdfStamp(value) {
  const m = String(value ?? '').match(/^(\d{4})-(\d{2})-(\d{2})(.*)$/)
  return m ? `${m[3]}-${m[2]}-${m[1]}${m[4]}` : String(value ?? '')
}

function displayValue(code, field, reportMap) {
  if (field === 'status') return computeStatus(code, reportMap)
  if (field === 'lastUpdated') {
    const fetched = reportMap[normalizeKey(code)]?.lastUpdated
    return fetched === undefined || fetched === null
      ? ''
      : String(fetched).replace('T', ' ')
  }
  if (field === 'vehType') return vehicleTypeOf(code)
  if (field === 'driverName') return driverOf(code)
  if (field === 'usedFor') return usedForOf(code)
  if (field === 'supervisor') return supervisorOf(code)
  if (field === 'mileage') {
    const fetched = reportMap[normalizeKey(code)]?.mileage
    return fetched === undefined || fetched === null ? '' : formatMileage(fetched)
  }
  if (field === 'workingHours') {
    const fetched = reportMap[normalizeKey(code)]?.workingHours
    return fetched === undefined || fetched === null ? '' : String(fetched)
  }
  return ''
}

const STATUS_BADGE_STYLES = {
  Ok: 'bg-amber-100 text-amber-900 border border-amber-300 font-semibold',
  Low: 'bg-brand-600 text-white border border-brand-600',
}

const STATUS_DOT_STYLES = {
  Ok: 'bg-amber-500',
  Low: 'bg-white',
}

function StatusCell({ value }) {
  if (!value) return <span className="text-neutral-300">—</span>
  const style = STATUS_BADGE_STYLES[value]
  if (!style) {
    return (
      <span className="inline-block rounded-full border border-neutral-200 bg-neutral-100 px-1 py-0.5 text-[10px] font-semibold tracking-wide whitespace-nowrap text-neutral-600 sm:px-2">
        {value}
      </span>
    )
  }
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-1 py-0.5 text-[10px] font-semibold tracking-wide whitespace-nowrap uppercase sm:px-2 ${style}`}
    >
      <span
        className={`hidden h-1.5 w-1.5 rounded-full sm:inline-block ${STATUS_DOT_STYLES[value]}`}
      />
      {value}
    </span>
  )
}

function Meta({ label, value }) {
  return (
    <div>
      <dt className="text-[10px] font-semibold tracking-wider text-green-700 uppercase">
        {label}
      </dt>
      <dd className="mt-1 text-sm font-semibold tabular-nums text-green-900">
        {value}
      </dd>
    </div>
  )
}

function cellClass(column) {
  const base =
    'px-1 py-2 sm:px-3 sm:py-2.5 align-middle border border-black font-semibold text-black'
  if (column.key === 'sr') return `${base} text-center tabular-nums`
  if (column.key === 'vehicleCode') return `${base} break-all`
  if (NUMERIC_KEYS.has(column.key))
    return `${base} text-right tabular-nums break-all`
  if (column.key === 'status')
    return 'px-1 py-2 sm:px-3 sm:py-2.5 align-middle border border-black text-center'
  if (column.key === 'lastUpdated')
    return `${base} tabular-nums break-all sm:whitespace-nowrap`
  return `${base} break-words`
}

function codeOf(vehicle) {
  return String(vehicle.alias || vehicle.unitID).trim()
}

const STATUS_FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'Ok', label: 'Ok' },
  { key: 'Low', label: 'Low' },
  { key: 'zero', label: '0 Mileage' },
]

function hasZeroMileage(vehicle, reportMap) {
  const mileage = parseNumber(displayValue(codeOf(vehicle), 'mileage', reportMap))
  return mileage === null || mileage === 0
}

async function copyNodeAsImage(node, filename) {
  const renderOptions = {
    pixelRatio: 4,
    backgroundColor: '#ffffff',
    style: {
      position: 'fixed',
      left: '0px',
      top: '0px',
      zIndex: '9999',
      visibility: 'visible',
      opacity: '1',
    },
    filter: (element) => !element.classList?.contains('copy-exclude'),
  }
  const [svgDataUrl, pngDataUrl] = await Promise.all([
    toSvg(node, renderOptions),
    toPng(node, renderOptions),
  ])
  const [svgBlob, pngBlob] = await Promise.all([
    fetch(svgDataUrl).then((response) => response.blob()),
    fetch(pngDataUrl).then((response) => response.blob()),
  ])
  if (navigator.clipboard && typeof ClipboardItem !== 'undefined') {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'image/svg+xml': svgBlob,
          'image/png': pngBlob,
        }),
      ])
      return 'Image copied to clipboard'
    } catch {
      try {
        await navigator.clipboard.write([
          new ClipboardItem({ 'image/png': pngBlob }),
        ])
        return 'Image copied to clipboard'
      } catch {
        // Fall through to downloading the high-resolution PNG.
      }
    }
  }
  const url = URL.createObjectURL(pngBlob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
  return 'Clipboard unavailable — image downloaded'
}
export default function MileageUpdateTab({ token }) {
  const { refreshFingerprint, markMileageViewed } = useNotifications()
  useThresholdVersion()
  const [vehicles, setVehicles] = useState([])
  const [reportMap, setReportMap] = useState({})
  const [generatedAt, setGeneratedAt] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [statusFilters, setStatusFilters] = useState(['all'])
  const [selectedSupervisors, setSelectedSupervisors] = useState([])
  const [statusDropdownOpen, setStatusDropdownOpen] = useState(false)
  const [supervisorDropdownOpen, setSupervisorDropdownOpen] = useState(false)
  const [supervisorDropdownPos, setSupervisorDropdownPos] = useState({
    top: 0,
    left: 0,
  })
  const [codeSort, setCodeSort] = useState('asc')
  const [selectedVehicleCodes, setSelectedVehicleCodes] = useState([])
  const [search, setSearch] = useState('')
  const [codeFilterDropdownOpen, setCodeFilterDropdownOpen] = useState(false)
  const [codeFilterDropdownPos, setCodeFilterDropdownPos] = useState({
    top: 0,
    left: 0,
  })
  const tableRef = useRef(null)
  const copyImageRef = useRef(null)
  const visibleTableRef = useRef(null)
  const [exporting, setExporting] = useState('')
  const [exportMessage, setExportMessage] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [autoRefresh, setAutoRefresh] = useState(false)
  const runIdRef = useRef(0)
  const statusDropdownRef = useRef(null)
  const supervisorDropdownRef = useRef(null)
  const supervisorBtnRef = useRef(null)
  const codeFilterDropdownRef = useRef(null)
  const codeFilterBtnRef = useRef(null)
  const isNarrow = useIsNarrow()

  async function copyAsImage() {
    const node = visibleTableRef.current
    if (!node || exporting) return
    setExporting('copy')
    setExportMessage('')
    try {
      const message = await copyNodeAsImage(
        node,
        `mileage-update-${formatDate(new Date())}.png`,
      )
      setExportMessage(message)
    } catch (err) {
      setExportMessage(err?.message || 'Could not copy image')
    } finally {
      setExporting('')
    }
  }

  function downloadPdf() {
    if (exporting || sortedVehicles.length === 0) return
    setExporting('pdf')
    setExportMessage('')
    try {
      const columns = COLUMNS.map((col) => ({
        label: PDF_LABELS[col.key] ?? col.label,
        align: PDF_ALIGN[col.align] ?? 'left',
        widthSample: PDF_WIDTH_SAMPLE[col.key],
        noWrap: col.noWrap,
      }))
      const pdfRows = sortedVehicles.map((vehicle, index) => {
        const code = codeOf(vehicle)
        const status = displayValue(code, 'status', reportMap)
        return {
          bg: index % 2 === 1 ? PDF_ZEBRA : [255, 255, 255],
          cells: COLUMNS.map((col) => {
            if (col.key === 'sr') {
              return { text: index + 1, align: 'center', color: [0, 0, 0] }
            }
            if (col.key === 'status') {
              if (status === 'Ok') return { text: 'Ok', color: PDF_OK_TEXT }
              if (status === 'Low') return { text: 'Low', color: PDF_LOW_TEXT }
              return { text: '—', align: 'center', color: PDF_MUTED }
            }
            if (col.key === 'lastUpdated') {
              const value = displayValue(code, 'lastUpdated', reportMap)
              if (!value) return { text: '—', color: PDF_MUTED }
              return { text: pdfStamp(value) }
            }
            const value =
              col.key === 'vehicleCode'
                ? code
                : displayValue(code, col.key, reportMap)
            if (!value) return { text: '—', color: PDF_MUTED }
            return {
              text: value,
              bold: col.key === 'vehicleCode',
            }
          }),
        }
      })
      buildTablePdf({
        filename: `mileage-update-${formatDate(new Date())}.pdf`,
        zebra: PDF_ZEBRA,
        columns,
        rows: pdfRows,
      })
      logActivity('mileage_update_pdf', `Downloaded Mileage Update for ${formatDate(new Date())} (${sortedVehicles.length} vehicles)`)
      setExportMessage('PDF downloaded')
    } catch (err) {
      setExportMessage(err?.message || 'Could not download PDF')
    } finally {
      setExporting('')
    }
  }

  async function downloadExcel() {
    if (exporting || sortedVehicles.length === 0) return
    setExporting('excel')
    setExportMessage('')
    try {
      const ExcelJS = await import('exceljs')
      const Workbook = ExcelJS.Workbook ?? ExcelJS.default?.Workbook
      const workbook = new Workbook()
      const sheet = workbook.addWorksheet('Mileage Update')

      const widths = [6, 15, 18, 20, 18, 18, 12, 14, 10, 22]
      const contentWidths = [...widths]
      const border = {
        top: { style: 'thin', color: { argb: 'FF000000' } },
        left: { style: 'thin', color: { argb: 'FF000000' } },
        bottom: { style: 'thin', color: { argb: 'FF000000' } },
        right: { style: 'thin', color: { argb: 'FF000000' } },
      }
      const alignOfColumn = (align) =>
        align === 'text-right'
          ? 'right'
          : align === 'text-center'
            ? 'center'
            : 'left'
      const styleCell = (cell, align, { bold = false, color, bg } = {}) => {
        cell.font = {
          name: 'Calibri',
          size: 10,
          bold,
          color: { argb: color ?? 'FF000000' },
        }
        cell.alignment = {
          horizontal: align,
          vertical: 'middle',
          wrapText: true,
        }
        cell.border = border
        if (bg) {
          cell.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: bg },
          }
        }
      }

      sheet.columns = COLUMNS.map((col, index) => ({ width: widths[index] }))
      const headers = COLUMNS.map((col) => PDF_LABELS[col.key] ?? col.label)
      headers.forEach((label, index) => {
        contentWidths[index] = Math.max(
          contentWidths[index],
          String(label).length + 2,
        )
      })
      const headerRow = sheet.addRow(headers)
      headerRow.height = 22
      headerRow.eachCell((cell) => {
        styleCell(cell, 'center', { bold: true, color: 'FFFFFFFF', bg: 'FF15803D' })
      })

      sortedVehicles.forEach((vehicle, index) => {
        const code = codeOf(vehicle)
        const status = displayValue(code, 'status', reportMap)
        const bg = index % 2 === 1 ? 'FFF0FDF4' : 'FFFFFFFF'
        const values = COLUMNS.map((col) => {
          if (col.key === 'sr') {
            return { text: index + 1, color: 'FF000000', align: 'center' }
          }
          if (col.key === 'status') {
            if (status === 'Ok') {
              return { text: 'Ok', color: 'FF78350F', align: 'center' }
            }
            if (status === 'Low') {
              return { text: 'Low', color: 'FFEA580C', align: 'center' }
            }
            return { text: '—', color: 'FF9CA3AF', align: 'center' }
          }
          if (col.key === 'lastUpdated') {
            const value = displayValue(code, 'lastUpdated', reportMap)
            return value
              ? { text: pdfStamp(value), color: 'FF000000' }
              : { text: '—', color: 'FF9CA3AF' }
          }
          const value =
            col.key === 'vehicleCode'
              ? code
              : displayValue(code, col.key, reportMap)
          if (!value) return { text: '—', color: 'FF9CA3AF' }
          return {
            text: value,
            color: 'FF000000',
            bold: col.key === 'vehicleCode',
          }
        })
        const row = sheet.addRow(values.map((value) => value.text))
        values.forEach((value, valueIndex) => {
          contentWidths[valueIndex] = Math.max(
            contentWidths[valueIndex],
            String(value.text).length + 2,
          )
        })
        row.eachCell((cell, colNumber) => {
          const col = COLUMNS[colNumber - 1]
          const value = values[colNumber - 1]
          styleCell(
            cell,
            value.align ?? alignOfColumn(col.align),
            { bold: value.bold, color: value.color, bg },
          )
        })
      })
      contentWidths.forEach((width, index) => {
        sheet.getColumn(index + 1).width = Math.min(width, 60)
      })

      const buffer = await workbook.xlsx.writeBuffer()
      const blob = new Blob([buffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `mileage-update-${formatDate(new Date())}.xlsx`
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
      logActivity('mileage_update_excel', `Downloaded Mileage Update Excel for ${formatDate(new Date())} (${sortedVehicles.length} vehicles)`)
      setExportMessage('Excel downloaded')
    } catch (err) {
      setExportMessage(err?.message || 'Could not download Excel')
    } finally {
      setExporting('')
    }
  }

  function statusOf(vehicle) {
    return displayValue(codeOf(vehicle), 'status', reportMap)
  }

  const statusCounts = { all: vehicles.length, Ok: 0, Low: 0, zero: 0 }
  for (const vehicle of vehicles) {
    const value = statusOf(vehicle)
    if (statusCounts[value] !== undefined) statusCounts[value] += 1
    if (hasZeroMileage(vehicle, reportMap)) statusCounts.zero += 1
  }
  const supervisorFilterActive = selectedSupervisors.length > 0
  const supervisorFilteredVehicles = supervisorFilterActive
    ? vehicles.filter((vehicle) =>
        selectedSupervisors.includes(supervisorOf(codeOf(vehicle))),
      )
    : vehicles
  const vehicleFilterActive = selectedVehicleCodes.length > 0
  const vehicleFilteredVehicles = vehicleFilterActive
    ? supervisorFilteredVehicles.filter((vehicle) =>
        selectedVehicleCodes.includes(codeOf(vehicle)),
      )
    : supervisorFilteredVehicles
  const searchQuery = search.trim().toLowerCase()
  const searchFilteredVehicles = searchQuery
    ? vehicleFilteredVehicles.filter((vehicle) => {
        const code = codeOf(vehicle)
        return [
          code,
          displayValue(code, 'vehType', reportMap),
          displayValue(code, 'driverName', reportMap),
          displayValue(code, 'usedFor', reportMap),
          displayValue(code, 'supervisor', reportMap),
          displayValue(code, 'mileage', reportMap),
          displayValue(code, 'workingHours', reportMap),
          displayValue(code, 'status', reportMap),
          displayValue(code, 'lastUpdated', reportMap),
        ].some((field) =>
          String(field ?? '')
            .toLowerCase()
            .includes(searchQuery),
        )
      })
    : vehicleFilteredVehicles
  const showAllStatuses =
    statusFilters.length === 0 || statusFilters.includes('all')
  const visibleVehicles = showAllStatuses
    ? searchFilteredVehicles
    : searchFilteredVehicles.filter((vehicle) => {
        const status = statusOf(vehicle)
        return statusFilters.some(
          (key) =>
            key === 'zero'
              ? hasZeroMileage(vehicle, reportMap)
              : key === status,
        )
      })
  const statusFilterLabel = showAllStatuses
    ? 'All'
    : STATUS_FILTERS.filter((filter) => statusFilters.includes(filter.key))
        .map((filter) => filter.label)
        .join(', ')

  function toggleStatusFilter(key) {
    setStatusFilters((prev) => {
      if (key === 'all') return ['all']
      const next = prev.filter((k) => k !== 'all')
      return next.includes(key)
        ? next.length > 1
          ? next.filter((k) => k !== key)
          : ['all']
        : [...next, key]
    })
  }

  const supervisorOptions = (() => {
    const counts = new Map()
    for (const vehicle of vehicles) {
      const name = supervisorOf(codeOf(vehicle))
      if (!name) continue
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    return [...counts.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([name, count]) => ({ name, count }))
  })()

  const vehicleCodeOptions = (() => {
    const counts = new Map()
    for (const vehicle of vehicles) {
      const code = codeOf(vehicle)
      if (!code) continue
      counts.set(code, (counts.get(code) ?? 0) + 1)
    }
    return [...counts.entries()]
      .sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))
      .map(([code, count]) => ({ code, count }))
  })()

  function dropdownPosFromRect(rect) {
    const width = 224
    const estimatedHeight = 300
    const left = Math.max(
      8,
      Math.min(rect.left, window.innerWidth - width - 8),
    )
    let top = rect.bottom + 4
    if (
      top + estimatedHeight > window.innerHeight &&
      rect.top - estimatedHeight > 0
    ) {
      top = Math.max(8, rect.top - estimatedHeight - 4)
    }
    return { top, left }
  }

  function toggleSupervisorDropdown() {
    if (supervisorDropdownOpen) {
      setSupervisorDropdownOpen(false)
      return
    }
    const rect = supervisorBtnRef.current?.getBoundingClientRect()
    if (rect) setSupervisorDropdownPos(dropdownPosFromRect(rect))
    setSupervisorDropdownOpen(true)
  }

  function toggleSupervisor(name) {
    setSelectedSupervisors((prev) =>
      prev.includes(name) ? prev.filter((s) => s !== name) : [...prev, name],
    )
  }

  function toggleVehicleCode(code) {
    setSelectedVehicleCodes((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code],
    )
  }

  function toggleCodeFilterDropdown() {
    if (codeFilterDropdownOpen) {
      setCodeFilterDropdownOpen(false)
      return
    }
    const rect = codeFilterBtnRef.current?.getBoundingClientRect()
    if (rect) setCodeFilterDropdownPos(dropdownPosFromRect(rect))
    setCodeFilterDropdownOpen(true)
  }

  const sortedVehicles =
    codeSort === 'none'
      ? visibleVehicles
      : [...visibleVehicles].sort((a, b) => {
          const result = codeOf(a).localeCompare(codeOf(b), undefined, {
            numeric: true,
            sensitivity: 'base',
          })
          return codeSort === 'asc' ? result : -result
        })

  function toggleCodeSort() {
    setCodeSort((prev) => (prev === 'asc' ? 'desc' : 'asc'))
  }

  const stamp = generatedAt ?? new Date()

  async function loadMileage(initial = false) {
    const runId = ++runIdRef.current
    const isCurrent = () => runIdRef.current === runId
    if (initial) setLoading(true)
    else setRefreshing(true)
    setError('')
    try {
      const data = await api('/vehicle/getlist', { token })
      const list = data?.data ?? []
      if (!isCurrent()) return
      setVehicles(list)
      if (list.length > 0) {
        const range = dayRange(new Date())
        const map = {}
        try {
          const report = await api('/report/distance/preview', {
            token,
            body: {
              UnitIDs: list.map((u) => u.unitID),
              ...range,
            },
          })
          if (!isCurrent()) return
          const grouped = new Map()
          for (const row of report?.summary ?? []) {
            const key = normalizeKey(row.vehicleRegNumber)
            if (!key) continue
            if (!grouped.has(key)) grouped.set(key, [])
            grouped.get(key).push(row)
          }
          for (const [key, rows] of grouped) {
            map[key] = {
              mileage: mergeMileage(rows.map((row) => row.mileage)),
              workingHours: mergeHours(rows.map((row) => row.igONTime)),
            }
          }
        } catch (err) {
          if (isCurrent()) setError(err.message)
        }
        try {
          const status = await api('/vehicle/getstatus', { token })
          if (!isCurrent()) return
          for (const v of status?.vehicles ?? []) {
            const key = normalizeKey(v.regNo)
            if (!key) continue
            map[key] = { ...map[key], lastUpdated: v.reportingDateTime }
          }
        } catch (err) {
          if (isCurrent()) setError(err.message)
        }
        if (!isCurrent()) return
        setReportMap(map)
        setGeneratedAt(new Date())
        refreshFingerprint(token).then(() => markMileageViewed())
      }
    } catch (err) {
      if (isCurrent()) setError(err.message)
    } finally {
      if (isCurrent()) {
        setLoading(false)
        setRefreshing(false)
      }
    }
  }

  useEffect(() => {
    loadMileage(true)
    return () => {
      runIdRef.current += 1
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  useEffect(() => {
    if (!autoRefresh) return
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') loadMileage(false)
    }, AUTO_REFRESH_MS)
    const onVisible = () => {
      if (document.visibilityState === 'visible') loadMileage(false)
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisible)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRefresh, token])

  useEffect(() => {
    if (!statusDropdownOpen) return
    const onPointerDown = (event) => {
      if (!statusDropdownRef.current?.contains(event.target)) {
        setStatusDropdownOpen(false)
      }
    }
    const onKeyDown = (event) => {
      if (event.key === 'Escape') setStatusDropdownOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [statusDropdownOpen])

  useEffect(() => {
    if (!supervisorDropdownOpen) return
    const onPointerDown = (event) => {
      if (!supervisorDropdownRef.current?.contains(event.target)) {
        setSupervisorDropdownOpen(false)
      }
    }
    const onKeyDown = (event) => {
      if (event.key === 'Escape') setSupervisorDropdownOpen(false)
    }
    const reposition = () => {
      const rect = supervisorBtnRef.current?.getBoundingClientRect()
      if (rect) setSupervisorDropdownPos(dropdownPosFromRect(rect))
    }
    let frame = 0
    const onScroll = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(reposition)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', reposition)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', reposition)
    }
  }, [supervisorDropdownOpen])

  useEffect(() => {
    if (!codeFilterDropdownOpen) return
    const onPointerDown = (event) => {
      if (!codeFilterDropdownRef.current?.contains(event.target)) {
        setCodeFilterDropdownOpen(false)
      }
    }
    const onKeyDown = (event) => {
      if (event.key === 'Escape') setCodeFilterDropdownOpen(false)
    }
    const reposition = () => {
      const rect = codeFilterBtnRef.current?.getBoundingClientRect()
      if (rect) setCodeFilterDropdownPos(dropdownPosFromRect(rect))
    }
    let frame = 0
    const onScroll = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(reposition)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', reposition)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', reposition)
    }
  }, [codeFilterDropdownOpen])

  return (
    <div>
      {(loading || refreshing || Boolean(exporting)) && (
        <LoadingOverlay label={exporting ? 'Preparing export…' : 'Refreshing mileage…'} />
      )}
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <span className="mt-1.5 h-7 w-1.5 rounded-full bg-green-700" />
          <div>
            <h2 className="text-xl font-bold tracking-tight text-ink">
              Mileage Update
            </h2>
            <p className="mt-1 text-sm text-neutral-500">
              Daily mileage, working hours and vehicle assignment records
            </p>
          </div>
        </div>
        <div className="flex flex-1 flex-wrap items-center justify-end gap-3">
          {selectedSupervisors.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-semibold tracking-wide text-green-700 uppercase">
                Supervisors
              </span>
              {selectedSupervisors.map((name) => (
                <button
                  key={name}
                  type="button"
                  onClick={() => toggleSupervisor(name)}
                  title="Untick supervisor"
                  className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-green-700 bg-green-700 px-2.5 py-1 text-xs font-semibold text-white transition-colors hover:bg-green-600"
                >
                  {name}
                  <svg
                    viewBox="0 0 24 24"
                    className="h-3 w-3"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.6"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <path d="M6 6l12 12M18 6 6 18" />
                  </svg>
                </button>
              ))}
              <button
                type="button"
                onClick={() => setSelectedSupervisors([])}
                className="cursor-pointer rounded-full border border-green-300 bg-white px-2.5 py-1 text-xs font-semibold text-green-700 transition-colors hover:border-green-600 hover:bg-green-50"
              >
                Clear all
              </button>
            </div>
          )}
          {selectedVehicleCodes.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-semibold tracking-wide text-green-700 uppercase">
                Vehicle Codes
              </span>
              {selectedVehicleCodes.map((code) => (
                <button
                  key={code}
                  type="button"
                  onClick={() => toggleVehicleCode(code)}
                  title="Untick vehicle code"
                  className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-green-700 bg-green-700 px-2.5 py-1 text-xs font-semibold text-white transition-colors hover:bg-green-600"
                >
                  {code}
                  <svg
                    viewBox="0 0 24 24"
                    className="h-3 w-3"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.6"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <path d="M6 6l12 12M18 6 6 18" />
                  </svg>
                </button>
              ))}
              <button
                type="button"
                onClick={() => setSelectedVehicleCodes([])}
                className="cursor-pointer rounded-full border border-green-300 bg-white px-2.5 py-1 text-xs font-semibold text-green-700 transition-colors hover:border-green-600 hover:bg-green-50"
              >
                Clear all
              </button>
            </div>
          )}
          {exportMessage && (
            <span className="text-xs font-medium text-green-700">
              {exportMessage}
            </span>
          )}
          <label className="flex items-center gap-2">
            <span className="text-sm font-semibold text-black">
              Status
            </span>
            <span className="relative inline-flex" ref={statusDropdownRef}>
              <button
                type="button"
                onClick={() => setStatusDropdownOpen((open) => !open)}
                aria-haspopup="listbox"
                aria-expanded={statusDropdownOpen}
                className="cursor-pointer appearance-none rounded-full border border-green-300 bg-white py-2 pr-10 pl-4 text-sm font-semibold text-black shadow-sm transition-all duration-200 hover:border-green-600 focus:border-green-600 focus:ring-2 focus:ring-green-700/20 focus:outline-none"
              >
                {statusFilterLabel}
              </button>
              <svg
                viewBox="0 0 24 24"
                className={`pointer-events-none absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 text-green-700 transition-transform duration-200 ${statusDropdownOpen ? 'scale-y-[-1]' : ''}`}
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="m6 9 6 6 6-6" />
              </svg>
              {statusDropdownOpen && (
                <div
                  role="listbox"
                  aria-multiselectable="true"
                  className="absolute top-full left-0 z-20 mt-2 w-52 rounded-xl border border-green-200 bg-white p-1.5 shadow-lg"
                >
                  {STATUS_FILTERS.map((filter) => {
                    const selected = statusFilters.includes(filter.key)
                    return (
                      <button
                        key={filter.key}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onClick={() => toggleStatusFilter(filter.key)}
                        title={selected ? 'Deselect' : 'Select'}
                        className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-semibold text-black transition-colors hover:bg-green-50"
                      >
                        <span
                          aria-hidden="true"
                          className={`grid h-4.5 w-4.5 shrink-0 place-items-center rounded-[5px] border transition-colors duration-150 ${selected ? 'border-green-700 bg-green-700' : 'border-neutral-300 bg-white'}`}
                        >
                          {selected && (
                            <svg
                              viewBox="0 0 24 24"
                              className="h-3 w-3 text-white"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="3.2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            >
                              <path d="m5 13 4 4L19 7" />
                            </svg>
                          )}
                        </span>
                        <span className="flex-1">
                          {filter.label} ({statusCounts[filter.key] ?? 0})
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}
            </span>
          </label>
          <button
            type="button"
            onClick={() => loadMileage(false)}
            disabled={refreshing || loading || Boolean(exporting)}
            className={outlineBtnClass}
          >
            {refreshing ? 'Refreshing…' : 'Refresh Mileage'}
          </button>
          <button
            type="button"
            onClick={() => setAutoRefresh((on) => !on)}
            title={autoRefresh ? 'Disable auto refresh' : 'Enable auto refresh'}
            aria-label={
              autoRefresh ? 'Disable auto refresh' : 'Enable auto refresh'
            }
            aria-pressed={autoRefresh}
            className={
              autoRefresh
                ? 'btn-shine relative grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-full bg-gradient-to-br from-green-700 to-green-600 text-white shadow-md shadow-green-700/25 transition-all duration-200 hover:from-green-600 hover:to-green-500 hover:shadow-lg hover:shadow-green-700/40 active:scale-95'
                : 'relative grid h-10 w-10 shrink-0 place-items-center rounded-full border border-green-300 bg-white text-green-700 transition-all duration-200 hover:border-green-600 hover:bg-green-50 active:scale-95'
            }
          >
            <svg
              viewBox="0 0 24 24"
              className={`h-5 w-5 ${refreshing ? 'anim-spin' : ''}`}
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M21 12a9 9 0 1 1-2.64-6.36" />
              <path d="M21 3v6h-6" />
            </svg>
            {autoRefresh && (
              <span className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-white" />
            )}
          </button>
          <button
            type="button"
            onClick={downloadPdf}
            disabled={Boolean(exporting) || visibleVehicles.length === 0}
            title={exporting === 'pdf' ? 'Preparing PDF…' : 'Download PDF'}
            aria-label={exporting === 'pdf' ? 'Preparing PDF' : 'Download PDF'}
            className="btn-shine relative grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-full bg-gradient-to-br from-green-700 to-green-600 text-white shadow-md shadow-green-700/25 transition-all duration-200 hover:from-green-600 hover:to-green-500 hover:shadow-lg hover:shadow-green-700/40 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none"
          >
            {exporting === 'pdf' ? (
              <svg
                viewBox="0 0 24 24"
                className="anim-spin h-5 w-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M21 12a9 9 0 1 1-6.2-8.56" />
              </svg>
            ) : (
              <svg
                viewBox="0 0 24 24"
                className="h-5 w-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <path d="M14 2v6h6" />
                <path d="M9 15h6" />
                <path d="M9 18h4" />
              </svg>
            )}
          </button>
          <button
            type="button"
            onClick={downloadExcel}
            disabled={Boolean(exporting) || visibleVehicles.length === 0}
            title={exporting === 'excel' ? 'Preparing Excel…' : 'Download Excel'}
            aria-label={exporting === 'excel' ? 'Preparing Excel' : 'Download Excel'}
            className="relative grid h-10 w-10 shrink-0 place-items-center rounded-full border border-green-300 bg-white text-green-700 transition-all duration-200 hover:border-green-600 hover:bg-green-50 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {exporting === 'excel' ? (
              <svg
                viewBox="0 0 24 24"
                className="anim-spin h-5 w-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M21 12a9 9 0 1 1-6.2-8.56" />
              </svg>
            ) : (
              <svg
                viewBox="0 0 24 24"
                className="h-5 w-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <path d="M3 9h18M3 15h18M9 3v18M15 3v18" />
              </svg>
            )}
          </button>
          <button
            type="button"
            onClick={copyAsImage}
            disabled={Boolean(exporting) || visibleVehicles.length === 0}
            className={outlineBtnClass}
          >
            {exporting === 'copy' ? 'Copying…' : 'Copy as Image'}
          </button>
          <div className="relative w-full sm:ml-8 sm:w-64">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search vehicle, driver, supervisor..."
              aria-label="Search mileage vehicles"
              className="w-full rounded-full border border-green-300 bg-white py-2 pr-9 pl-4 text-sm font-medium text-ink shadow-sm transition-all duration-200 placeholder:text-neutral-400 hover:border-green-600 focus:border-green-600 focus:ring-2 focus:ring-green-700/20 focus:outline-none"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Clear search"
                className="absolute top-1/2 right-3 grid h-5 w-5 -translate-y-1/2 place-items-center rounded-full text-sm leading-none text-neutral-400 transition-colors hover:bg-neutral-100 hover:text-green-700"
              >
                ×
              </button>
            )}
          </div>
        </div>
      </div>

      {error && (
        <p className="mb-4 border-l-4 border-green-700 bg-green-50 px-4 py-3 text-sm font-medium text-green-700">
          {error}
        </p>
      )}

      {!loading && vehicles.length === 0 && !error && (
        <p className="text-sm text-neutral-500">No vehicles found.</p>
      )}

      {!loading &&
        vehicles.length > 0 &&
        visibleVehicles.length === 0 && (
          <p className="text-sm text-neutral-500">
            {searchQuery
              ? `No vehicles match “${search.trim()}”.`
              : statusFilters.length === 1 && statusFilters[0] === 'zero'
                ? 'No vehicles with 0 mileage.'
                : statusFilters.length === 1 && statusFilters[0] !== 'all'
                  ? `No vehicles with status ${statusFilters[0]}.`
                  : supervisorFilterActive && vehicleFilterActive
                    ? 'No vehicles match the selected supervisors and vehicle codes.'
                    : supervisorFilterActive
                      ? 'No vehicles match the selected supervisors.'
                      : vehicleFilterActive
                        ? 'No vehicles match the selected vehicle codes.'
                        : 'No vehicles match the selected status filters.'}
          </p>
        )}

      {visibleVehicles.length > 0 && (
        <div
          ref={tableRef}
          className="overflow-hidden rounded-xl border-2 border-neutral-400 bg-white shadow-sm"
        >
          <div className="h-1.5 w-full bg-green-700" />
          <div className="flex flex-wrap items-end justify-between gap-6 border-b border-neutral-200 px-4 py-5 sm:px-6">
            <div className="flex items-center gap-4">
              <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-green-700 text-sm font-bold text-white">
                VA
              </span>
              <div>
                <p className="text-[10px] font-semibold tracking-widest text-green-700 uppercase">
                  Vehicle Automation
                </p>
                <h3 className="text-lg font-bold tracking-tight text-ink">
                  Mileage Update Report
                </h3>
                <p className="mt-0.5 text-xs text-neutral-500">
                  Daily mileage, working hours and assignment status per vehicle
                </p>
              </div>
            </div>
            <dl className="grid grid-cols-2 gap-x-8 gap-y-3 rounded-xl border border-green-200 bg-green-50 px-5 py-3.5 sm:grid-cols-4">
              <Meta label="Report Date" value={formatDay(stamp)} />
              <Meta label="Generated" value={formatTime(stamp)} />
              <Meta label="Vehicles" value={sortedVehicles.length} />
              <Meta
                label="Ok / Low"
                value={`${statusCounts.Ok} / ${statusCounts.Low}`}
              />
            </dl>
          </div>

          <div className="overflow-x-auto">
            <table
              ref={visibleTableRef}
              className="w-full table-fixed border-collapse text-left text-[10px] sm:text-sm"
            >
              <colgroup>
                {(isNarrow ? MOBILE_COLUMN_WIDTHS : COLUMN_WIDTHS).map(
                  (width, index) => (
                    <col
                      key={`${isNarrow ? 'm' : 'd'}-${width}-${index}`}
                      style={{ width }}
                    />
                  ),
                )}
              </colgroup>
              <thead>
                <tr className="copy-exclude bg-green-700 tracking-wider text-white uppercase">
                  <th className="border border-black px-1 py-2 text-[10px] sm:px-3 sm:py-2.5" />
                  <th
                    colSpan={2}
                    className="border border-l-2 border-l-black border-black px-1 py-2 text-center text-[10px] font-semibold sm:px-3 sm:py-2.5"
                  >
                    Vehicle
                  </th>
                  <th
                    colSpan={3}
                    className="border border-l-2 border-l-black border-black px-1 py-2 text-center text-[10px] font-semibold sm:px-3 sm:py-2.5"
                  >
                    Assignment
                  </th>
                  <th
                    colSpan={4}
                    className="border border-l-2 border-l-black border-black px-1 py-2 text-center text-[10px] font-semibold sm:px-3 sm:py-2.5"
                  >
                    Today&apos;s Performance
                  </th>
                </tr>
                <tr className="bg-green-100 tracking-wider text-green-900 uppercase">
                  {COLUMNS.map((column) => (
                    <th
                      key={column.key}
                      className={`border border-b-2 border-b-black border-black px-1 py-2 text-center align-middle text-[12px] font-semibold sm:px-3 sm:py-2.5`}
                    >
                      {column.key === 'supervisor' ? (
                        <span
                          className="relative inline-flex"
                          ref={supervisorDropdownRef}
                        >
                          <button
                            type="button"
                            ref={supervisorBtnRef}
                            onClick={toggleSupervisorDropdown}
                            aria-haspopup="listbox"
                            aria-expanded={supervisorDropdownOpen}
                            title="Filter by supervisor"
                            className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap transition-colors hover:text-green-900"
                          >
                            {column.label}
                            {selectedSupervisors.length > 0 && (
                              <span
                                aria-hidden="true"
                                className="h-1.5 w-1.5 rounded-full bg-brand-600"
                              />
                            )}
                            <svg
                              viewBox="0 0 24 24"
                              className={`h-3.5 w-3.5 transition-transform duration-200 ${supervisorDropdownOpen ? 'scale-y-[-1]' : ''}`}
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2.4"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden="true"
                            >
                              <path d="m6 9 6 6 6-6" />
                            </svg>
                          </button>
                          {supervisorDropdownOpen && (
                            <div
                              role="listbox"
                              aria-multiselectable="true"
                              style={{
                                position: 'fixed',
                                top: supervisorDropdownPos.top,
                                left: supervisorDropdownPos.left,
                              }}
                              className="z-30 max-h-72 w-56 overflow-y-auto rounded-xl border border-green-200 bg-white p-1.5 shadow-lg"
                            >
                              {supervisorOptions.map((option) => {
                                const selected = selectedSupervisors.includes(
                                  option.name,
                                )
                                return (
                                  <button
                                    key={option.name}
                                    type="button"
                                    role="option"
                                    aria-selected={selected}
                                    onClick={() => toggleSupervisor(option.name)}
                                    title={selected ? 'Untick' : 'Tick'}
                                    className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-semibold text-black transition-colors hover:bg-green-50"
                                  >
                                    <span
                                      aria-hidden="true"
                                      className={`grid h-4.5 w-4.5 shrink-0 place-items-center rounded-[5px] border transition-colors duration-150 ${selected ? 'border-green-700 bg-green-700' : 'border-neutral-300 bg-white'}`}
                                    >
                                      {selected && (
                                        <svg
                                          viewBox="0 0 24 24"
                                          className="h-3 w-3 text-white"
                                          fill="none"
                                          stroke="currentColor"
                                          strokeWidth="3.2"
                                          strokeLinecap="round"
                                          strokeLinejoin="round"
                                        >
                                          <path d="m5 13 4 4L19 7" />
                                        </svg>
                                      )}
                                    </span>
                                    <span className="flex-1 break-words">
                                      {option.name} ({option.count})
                                    </span>
                                  </button>
                                )
                              })}
                            </div>
                          )}
                        </span>
                      ) : column.key === 'vehicleCode' ? (
                        <span
                          className="relative inline-flex"
                          ref={codeFilterDropdownRef}
                        >
                          <button
                            type="button"
                            onClick={toggleCodeSort}
                            title="Sort by vehicle code"
                            className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap transition-colors hover:text-green-900"
                          >
                            {column.label}
                            <span className="text-[9px]">
                              {codeSort === 'asc' ? '▲' : '▼'}
                            </span>
                          </button>
                          <button
                            type="button"
                            ref={codeFilterBtnRef}
                            onClick={toggleCodeFilterDropdown}
                            aria-haspopup="listbox"
                            aria-expanded={codeFilterDropdownOpen}
                            title="Filter by vehicle code"
                            className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap transition-colors hover:text-green-900"
                          >
                            {selectedVehicleCodes.length > 0 && (
                              <span
                                aria-hidden="true"
                                className="h-1.5 w-1.5 rounded-full bg-brand-600"
                              />
                            )}
                            <svg
                              viewBox="0 0 24 24"
                              className={`h-3.5 w-3.5 transition-transform duration-200 ${codeFilterDropdownOpen ? 'scale-y-[-1]' : ''}`}
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2.4"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden="true"
                            >
                              <path d="m6 9 6 6 6-6" />
                            </svg>
                          </button>
                          {codeFilterDropdownOpen && (
                            <div
                              role="listbox"
                              aria-multiselectable="true"
                              style={{
                                position: 'fixed',
                                top: codeFilterDropdownPos.top,
                                left: codeFilterDropdownPos.left,
                              }}
                              className="z-30 max-h-72 w-56 overflow-y-auto rounded-xl border border-green-200 bg-white p-1.5 shadow-lg"
                            >
                              {vehicleCodeOptions.map((option) => {
                                const selected = selectedVehicleCodes.includes(
                                  option.code,
                                )
                                return (
                                  <button
                                    key={option.code}
                                    type="button"
                                    role="option"
                                    aria-selected={selected}
                                    onClick={() => toggleVehicleCode(option.code)}
                                    title={selected ? 'Untick' : 'Tick'}
                                    className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-semibold text-black transition-colors hover:bg-green-50"
                                  >
                                    <span
                                      aria-hidden="true"
                                      className={`grid h-4.5 w-4.5 shrink-0 place-items-center rounded-[5px] border transition-colors duration-150 ${selected ? 'border-green-700 bg-green-700' : 'border-neutral-300 bg-white'}`}
                                    >
                                      {selected && (
                                        <svg
                                          viewBox="0 0 24 24"
                                          className="h-3 w-3 text-white"
                                          fill="none"
                                          stroke="currentColor"
                                          strokeWidth="3.2"
                                          strokeLinecap="round"
                                          strokeLinejoin="round"
                                        >
                                          <path d="m5 13 4 4L19 7" />
                                        </svg>
                                      )}
                                    </span>
                                    <span className="flex-1 break-words">
                                      {option.code} ({option.count})
                                    </span>
                                  </button>
                                )
                              })}
                            </div>
                          )}
                        </span>
                      ) : (
                        column.label
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sortedVehicles.map((vehicle, index) => {
                  const code = codeOf(vehicle)
                  const status = displayValue(code, 'status', reportMap)
                  const supSelected = selectedSupervisors.includes(
                    supervisorOf(code),
                  )
                  const codeSelected = selectedVehicleCodes.includes(code)
                  return (
                    <tr
                      key={vehicle.unitID}
                      className={`transition-colors hover:bg-green-100 ${
                        supSelected || codeSelected
                          ? 'bg-green-100'
                          : index % 2 === 0
                            ? 'bg-green-50'
                            : 'bg-white'
                      }`}
                    >
                      <td
                        className="px-1 py-2 text-center align-middle tabular-nums border border-black font-semibold text-black sm:px-3 sm:py-2.5"
                      >
                        {index + 1}
                      </td>
                      <td
                        className="px-1 py-2 sm:px-3 sm:py-2.5 align-middle font-semibold border border-black text-black break-all"
                      >
                        {code}
                      </td>
                      {DATA_COLUMNS.map((column) => {
                        const value =
                          column.key === 'status'
                            ? status
                            : displayValue(code, column.key, reportMap)
                        return (
                          <td
                            key={column.key}
                            className={cellClass(column)}
                          >
                            {column.key === 'status' ? (
                              <StatusCell value={value} />
                            ) : value ? (
                              value
                            ) : (
                              <span className="text-neutral-300">—</span>
                            )}
                          </td>
                        )
                      })}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-green-200 bg-green-50 px-4 py-3.5 sm:px-6">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[11px] font-medium text-green-900/80">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-amber-500" />
                Ok — meets mileage and working-hour threshold
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-brand-600" />
                Low — below threshold
              </span>
            </div>
            <p className="text-[11px] text-green-800">
              Source: TrackingWorld · Generated {formatStamp(stamp)}
            </p>
          </div>
          <div className="h-1 w-full bg-green-700" />
        </div>
      )}

      {visibleVehicles.length > 0 && (
        <div
          ref={copyImageRef}
          className="pointer-events-none fixed top-0 left-0 bg-white p-4"
          style={{ width: '1920px', opacity: 0.001 }}
        >
          <table className="w-full table-fixed border-collapse text-[24px] text-black">
            <colgroup>
              {COLUMN_WIDTHS.map((width, index) => (
                <col key={`copy-${width}-${index}`} style={{ width }} />
              ))}
            </colgroup>
            <thead>
              <tr className="bg-green-700 text-white">
                {COLUMNS.map((column) => (
                  <th
                    key={column.key}
                    className="border border-black px-3 py-3 text-center align-middle text-[28px] font-semibold uppercase"
                  >
                    {PDF_LABELS[column.key] ?? column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sortedVehicles.map((vehicle, index) => {
                const code = codeOf(vehicle)
                const status = displayValue(code, 'status', reportMap)
                return (
                  <tr
                    key={`copy-${vehicle.unitID}`}
                    className={index % 2 === 0 ? 'bg-green-50' : 'bg-white'}
                  >
                    {COLUMNS.map((column) => {
                      let value = ''
                      if (column.key === 'sr') value = index + 1
                      else if (column.key === 'vehicleCode') value = code
                      else if (column.key === 'status') value = status || '—'
                      else if (column.key === 'lastUpdated') {
                        const raw = displayValue(code, 'lastUpdated', reportMap)
                        value = raw ? pdfStamp(raw) : '—'
                      } else {
                        value = displayValue(code, column.key, reportMap) || '—'
                      }
                      const color =
                        column.key === 'status' && value === 'Ok'
                          ? '#78350f'
                          : column.key === 'status' && value === 'Low'
                            ? '#ea580c'
                            : '#000000'
                      const align = PDF_ALIGN[column.align] ?? 'left'
                      return (
                        <td
                          key={column.key}
                          className="border border-black px-3 py-5 align-middle"
                          style={{
                            color,
                            textAlign: column.key === 'sr' ? 'center' : align,
                            fontWeight: column.key === 'vehicleCode' ? 700 : 400,
                            whiteSpace: column.key === 'sr' ? 'nowrap' : 'normal',
                          }}
                        >
                          {value}
                        </td>
                      )
                    })}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}    </div>
  )
}
