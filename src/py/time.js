function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * Local-time strftime matching Python datetime.datetime.now().strftime(fmt).
 * Supports %Y, %m, %d, %H, %M, %S.
 */
export function strftimeLocal(date = new Date(), fmt = '%Y-%m-%d %H:%M:%S') {
  const map = {
    '%Y': String(date.getFullYear()),
    '%m': pad2(date.getMonth() + 1),
    '%d': pad2(date.getDate()),
    '%H': pad2(date.getHours()),
    '%M': pad2(date.getMinutes()),
    '%S': pad2(date.getSeconds()),
  };
  return fmt.replace(/%[YmdHMS]/g, (tok) => map[tok] ?? tok);
}

export function nowLocalStr() {
  return strftimeLocal(new Date(), '%Y-%m-%d %H:%M:%S');
}

export function addDaysLocalStr(date, days) {
  const d = new Date(date.getTime() + days * 86400 * 1000);
  return strftimeLocal(d, '%Y-%m-%d %H:%M:%S');
}

export function addMinutesLocalStr(date, minutes) {
  const d = new Date(date.getTime() + minutes * 60 * 1000);
  return strftimeLocal(d, '%Y-%m-%d %H:%M:%S');
}
