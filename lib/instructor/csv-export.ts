/**
 * Helper to escape CSV fields adhering to RFC 4180 and protecting against
 * CSV Formula Injection (CWE-1236).
 * Prepends a single quote to strings starting with '=', '+', '@', '\t', '\r', '\n', or non-numeric '-'.
 * Double-quotes fields containing commas, double-quotes, carriage returns, or newlines.
 */
export function formatCsvMetadataLine(label: string, value?: string | number | null): string {
  const clean = (input: string | number | null | undefined) => String(input ?? '').replace(/[\r\n]+/g, ' ').trim()
  return escapeCsvField(value === undefined ? `# ${clean(label)}` : `# ${clean(label)}: ${clean(value)}`)
}

export function escapeCsvField(field: string | number | null | undefined): string {
  if (field === null || field === undefined) return ''
  let str = String(field)
  if (/^[\r\n=+\t@]/.test(str)) {
    const stripped = str.replace(/^[\r\n]+/, '')
    if (stripped.length === 0) {
      // Pure newlines alone without formula characters
    } else if (
      /^[=+\t@]/.test(stripped) ||
      (stripped.startsWith('-') && Number.isNaN(Number(stripped)))
    ) {
      str = `'${str}`
    } else if (/^[=+\t@]/.test(str)) {
      str = `'${str}`
    }
  } else if (str.startsWith('-') && Number.isNaN(Number(str))) {
    str = `'${str}`
  }
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`
  }
  return str
}
