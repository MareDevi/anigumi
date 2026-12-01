export interface Reporter {
  info(message: string): void
  warn(message: string): void
  error(message: string): void
}

export function createConsoleReporter(prefix = ''): Reporter {
  const tag = prefix.length > 0 ? `${prefix} ` : ''
  return {
    info: (message) => console.info(`${tag}${message}`),
    warn: (message) => console.warn(`${tag}${message}`),
    error: (message) => console.error(`${tag}${message}`),
  }
}
