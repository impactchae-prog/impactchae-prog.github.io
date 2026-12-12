const dayMs = 86_400_000;
const weekMs = dayMs * 7;
const weekdays = ['일', '월', '화', '수', '목', '금', '토'];
const fullDate = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'full', timeZone: 'UTC' });
const timestamp = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'short', timeStyle: 'short' });
export const kinds = Object.freeze({ exam: '시험', math: '수학 시험', preparation: '시험 대비', remark: '특이사항', activity: '활동' });

export const defaultView = Object.freeze({
  mondayFirst: false, continuous: true, fixedSixRows: false, rows: 5, pastWeeks: 0,
  showWeekNumbers: false, showLunar: false, hideCompleted: false, dateFormat: 0,
  background: '#171d26', cellColor: '#232c37', weekendColor: '#202833', todayColor: '#23483f',
  textColor: '#edf3f7', fontName: '', textSize: 11, eventBarHeight: 22, eventBarGap: 3,
});

export function dateKey(date) {
  return String(date.getUTCFullYear()).padStart(4, '0') + '-' +
    String(date.getUTCMonth() + 1).padStart(2, '0') + '-' + String(date.getUTCDate()).padStart(2, '0');
}

export function parseDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return null;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && dateKey(date) === value ? date : null;
}

const firstDate = parseDate('1900-01-01');
const lastDate = parseDate('9999-12-31');
export const scrollWeekBatch = 8;
export const maximumRenderedWeeks = 32;

export function browseDate(key) {
  return typeof key === 'string' && key >= '1900-01-01' && key <= '9999-12-31' && Boolean(parseDate(key));
}

export function todayKey(now = new Date()) {
  const year = String(now.getFullYear()).padStart(4, '0');
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return year + '-' + month + '-' + day;
}

export function dateLabel(date, format) {
  const day = date.getUTCDate();
  const month = date.getUTCMonth() + 1;
  const weekday = ' (' + weekdays[date.getUTCDay()] + ')';
  return [String(day), month + '/' + day, month + '월 ' + day + '일',
    day + weekday, month + '/' + day + weekday, month + '월 ' + day + '일' + weekday][format] ?? String(day);
}

export function dateHeading(key) {
  return fullDate.format(parseDate(key));
}

export function formatTimestamp(value) {
  return value ? timestamp.format(new Date(value)) : '';
}

export function googleAge(value, now = Date.now()) {
  if (!value) return { label: 'Google 일정 수신 기록 없음', stale: true };
  const minutes = Math.floor((now - Date.parse(value)) / 60_000);
  const elapsed = minutes < -5 ? '기기 시각 확인' : minutes < 1 ? '방금'
    : minutes < 60 ? minutes + '분 전' : minutes < 1440 ? Math.floor(minutes / 60) + '시간 전'
    : Math.floor(minutes / 1440) + '일 전';
  return { label: 'Google 일정 확인 ' + formatTimestamp(value) + ' (' + elapsed + ')',
    stale: minutes >= 120 || minutes < -5 };
}

export function googleCoverage(snapshot) {
  if (!snapshot?.googleUpdatedUtc) return null;
  let { googleDateFrom: from, googleDateTo: to } = snapshot;
  const estimated = from === undefined && to === undefined;
  if (estimated) {
    // Old snapshots lack the PC time zone. Keep only dates common to the
    // possible sync days in UTC−12 through UTC+14, including leap years.
    const day = Date.parse(snapshot.googleUpdatedUtc);
    function shifted(hours, years) {
      const date = new Date(day + hours * 3_600_000);
      const month = date.getUTCMonth();
      date.setUTCFullYear(date.getUTCFullYear() + years);
      if (month !== date.getUTCMonth()) date.setUTCDate(0);
      return dateKey(date);
    }
    from = shifted(14, -2);
    to = shifted(-12, 1);
  }
  if (!from || !to) return null;
  if (from < snapshot.dateFrom) from = snapshot.dateFrom;
  if (to > snapshot.dateTo) to = snapshot.dateTo;
  return from <= to ? { from, to, estimated } : null;
}

export function googleCovered(coverage, key) {
  return Boolean(coverage && key >= coverage.from && key <= coverage.to);
}

function addDays(date, days) {
  return new Date(date.getTime() + days * dayMs);
}

export function moveDate(key, direction, continuous) {
  const date = parseDate(key);
  if (continuous) return offsetDate(key, direction * 7) ?? (direction < 0 ? '1900-01-01' : '9999-12-31');
  const next = new Date(date);
  next.setUTCMonth(date.getUTCMonth() + direction, 1);
  const result = dateKey(next);
  return browseDate(result) ? result : key;
}

export function offsetDate(key, days) {
  const candidate = addDays(parseDate(key), days);
  return candidate >= firstDate && candidate <= lastDate ? dateKey(candidate) : null;
}

function isoWeek(start, mondayFirst) {
  const thursday = addDays(start, mondayFirst ? 3 : 4);
  const yearStart = new Date(thursday);
  yearStart.setUTCMonth(0, 1);
  return Math.ceil(((thursday - yearStart) / dayMs + 1) / 7);
}

function weekStart(date, mondayFirst) {
  const offset = (date.getUTCDay() - Number(mondayFirst) + 7) % 7;
  return addDays(date, -offset);
}

function calendarWeek(week, mondayFirst, month) {
  return {
    number: isoWeek(week, mondayFirst),
    days: Array.from({ length: 7 }, (_, column) => {
      const date = addDays(week, column);
      return { date, key: dateKey(date), outside: month !== undefined && date.getUTCMonth() !== month,
        supported: date >= firstDate && date <= lastDate };
    }),
  };
}

export function createWeekWindow(focusKey, view, startAtFirstWeek = false) {
  const base = weekStart(firstDate, view.mondayFirst).getTime();
  const total = Math.floor((lastDate - base) / weekMs) + 1;
  const focus = Math.floor((parseDate(focusKey) - base) / weekMs);
  const pastWeeks = startAtFirstWeek ? 0 : Math.max(0, Math.min(view.pastWeeks, view.rows - 1));
  const first = Math.max(0, focus - pastWeeks);
  return { base, total, mondayFirst: view.mondayFirst, origin: first, first, end: Math.min(total, first + view.rows) };
}

export function shiftWeekWindow(window, direction) {
  if (direction > 0 && window.end < window.total) {
    const end = Math.min(window.total, window.end + scrollWeekBatch);
    return { ...window, end, first: Math.max(window.first, end - maximumRenderedWeeks) };
  }
  if (direction < 0 && window.first > window.origin) {
    const first = Math.max(window.origin, window.first - scrollWeekBatch);
    return { ...window, first, end: Math.min(window.end, first + maximumRenderedWeeks) };
  }
  return window;
}

export function windowWeeks(window, first = window.first, end = window.end) {
  return Array.from({ length: end - first }, (_, offset) => {
    const index = first + offset;
    return { ...calendarWeek(new Date(window.base + index * weekMs), window.mondayFirst), index };
  });
}

export function calendarWeeks(focusKey, view) {
  if (view.continuous) return windowWeeks(createWeekWindow(focusKey, view));
  const first = parseDate(focusKey);
  first.setUTCDate(1);
  const start = weekStart(first, view.mondayFirst);
  const monthEnd = new Date(first);
  monthEnd.setUTCMonth(first.getUTCMonth() + 1, 0);
  const rows = view.fixedSixRows ? 6 : Math.ceil(((monthEnd - start) / dayMs + 1) / 7);
  return Array.from({ length: rows }, (_, row) => calendarWeek(addDays(start, row * 7), view.mondayFirst, first.getUTCMonth()))
    .filter(week => week.days.some(day => day.supported));
}

export function weekdayLabels(mondayFirst) {
  const start = Number(mondayFirst);
  return weekdays.slice(start).concat(weekdays.slice(0, start)).map(day => day + '요일');
}

export function noteFor(snapshot, key) {
  return snapshot?.notes[key];
}

function displayItem(item) {
  let label = item.label;
  let details = item.details;
  let allDay = item.allDay;
  const plain = details.replace(/^[•○─]\s*/, '').trim();
  if (plain === label.trim()) details = '';
  if (item.kind === 'activity') label = label.replace(/^([0-2]\d:[0-5]\d)\s+\1(?=\s|$)/, '$1');
  if (item.kind === 'math' || item.kind === 'preparation') {
    const timePrefix = /^((?:[01]\d|2[0-3]):[0-5]\d(?:, (?:[01]\d|2[0-3]):[0-5]\d)*) /;
    const base = label.replace(timePrefix, '');
    if (timePrefix.test(label) || /(?:^|[\s·,])(?:[01]\d|2[0-3]):[0-5]\d\b/.test(plain)) allDay = false;
    if (base && plain.startsWith(base + ' · ') && !plain.includes('\n')) {
      const parts = plain.slice(base.length + 3).split(' · ');
      if (timePrefix.exec(parts[0] + ' ')?.[1] === parts[0]) {
        if (label === base) label = parts[0] + ' ' + base;
        if (label.startsWith(parts[0] + ' ')) parts.shift();
      }
      details = parts.join(' · ');
    }
  }
  return { ...item, label, details, school: item.school ?? '', allDay };
}

export function itemsFor(snapshot, key) {
  const items = snapshot?.days[key]?.items ?? [];
  const visible = snapshot?.view.hideCompleted ? items.filter(item => item.kind !== 'activity' || !item.completed) : items;
  // Older PC snapshots can include duplicated time prefixes, identical detail
  // lines, or allDay on timed math and preparation rows.
  return visible.map(displayItem);
}

export function arrangeExams(days) {
  const spans = [];
  for (const [column, items] of days.entries()) {
    for (const item of items.filter(item => item.kind === 'exam')) {
      const previous = item.allDay && spans.find(span => span.item.allDay && span.item.key === item.key && span.last === column - 1);
      if (previous) {
        previous.last = column;
      } else {
        spans.push({ item, first: column, last: column });
      }
    }
  }
  spans.sort((a, b) => a.item.school.localeCompare(b.item.school, 'ko-KR')
    || a.item.key.localeCompare(b.item.key) || a.first - b.first);
  const lanes = Array(days.length).fill(0);
  const placed = [];
  for (const span of spans) {
    let lane = 0;
    while (placed.some(other => other.lane === lane && other.first <= span.last && other.last >= span.first)) lane += 1;
    placed.push({ ...span, lane });
    for (let column = span.first; column <= span.last; column += 1) lanes[column] = Math.max(lane + 1, lanes[column]);
  }
  return { spans: placed, lanes };
}

export function findEntries(snapshot, query, { from, to, pastFirst = false } = {}) {
  const terms = query.trim().toLocaleLowerCase('ko-KR').split(/\s+/).filter(Boolean);
  if (!snapshot || !terms.length) return [];
  const today = todayKey();
  const keys = new Set([...Object.keys(snapshot.notes), ...Object.keys(snapshot.days)]);
  const results = [];
  const matches = value => terms.every(term => value.toLocaleLowerCase('ko-KR').includes(term));
  for (const key of keys) {
    if ((from && key < from) || (to && key > to) || !browseDate(key)) continue;
    const note = noteFor(snapshot, key);
    if (note?.text && matches(key + ' ' + note.text))
      results.push({ key, title: '메모', detail: note.text });
    for (const item of itemsFor(snapshot, key)) {
      if (matches([key, item.label, item.details, item.school, ...item.subjects].join(' '))) {
        const school = item.label.includes(item.school) ? '' : item.school;
        results.push({ key, title: item.label, detail: [school, item.details].filter(Boolean).join(' · ') });
      }
    }
  }
  return results.sort((a, b) => (pastFirst ? -1 : 1) * (Number(b.key >= today) - Number(a.key >= today)) ||
    (a.key >= today ? a.key.localeCompare(b.key) : b.key.localeCompare(a.key)));
}

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const string = value => typeof value === 'string';
const boolean = value => typeof value === 'boolean';
const integer = Number.isInteger;
const color = value => string(value) && /^#[\da-f]{6}$/i.test(value);
const nullableColor = value => value === null || color(value);
const utc = value => string(value) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
  && Boolean(parseDate(value.slice(0, 10))) && Number.isFinite(Date.parse(value));
const nullableUtc = value => value === null || utc(value);
const has = (value, keys, predicate) => keys.every(key => Object.hasOwn(value, key) && predicate(value[key]));
const calendarMap = (value, check) => object(value) && Object.entries(value).every(([key, entry]) => parseDate(key) && check(entry));
const range = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;

function viewValid(view) {
  return object(view) && has(view, ['mondayFirst', 'continuous', 'fixedSixRows', 'showWeekNumbers', 'showLunar', 'hideCompleted'], boolean)
    && has(view, ['rows', 'pastWeeks', 'dateFormat', 'textSize', 'eventBarHeight', 'eventBarGap'], integer)
    && range(view.rows, 1, 8) && range(view.pastWeeks, 0, view.rows - 1)
    && has(view, ['background', 'cellColor', 'weekendColor', 'todayColor', 'textColor'], color)
    && string(view.fontName);
}

function runValid(run) {
  return object(run) && has(run, ['text', 'font'], string)
    && has(run, ['bold', 'italic', 'underline', 'strike'], boolean)
    && Number.isFinite(run.size) && color(run.color) && nullableColor(run.background);
}

function noteValid(note) {
  return object(note) && string(note.text) && boolean(note.completed)
    && nullableColor(note.background) && nullableUtc(note.updatedUtc) && Array.isArray(note.runs)
    && note.runs.every(runValid) && note.runs.map(run => run.text).join('') === note.text;
}

function itemValid(item) {
  return object(item) && has(item, ['key', 'label', 'details'], string)
    && has(item, ['school'], value => value === null || string(value))
    && string(item.kind) && Object.hasOwn(kinds, item.kind) && color(item.color) && color(item.ink)
    && has(item, ['allDay', 'completed'], boolean) && Array.isArray(item.subjects) && item.subjects.every(string);
}

export function validSnapshot(value) {
  return object(value) && value.format === 'DesktopAgenda.TabletSnapshot' && value.version === 1
    && string(value.generation) && /^(?:[\da-f]{32}|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/i.test(value.generation)
    && utc(value.createdUtc) && nullableUtc(value.googleUpdatedUtc)
    && ((!Object.hasOwn(value, 'googleDateFrom') && !Object.hasOwn(value, 'googleDateTo'))
      || (value.googleDateFrom === null && value.googleDateTo === null)
      || (Boolean(parseDate(value.googleDateFrom)) && Boolean(parseDate(value.googleDateTo))
        && value.googleDateFrom <= value.googleDateTo))
    && Boolean(parseDate(value.dateFrom)) && Boolean(parseDate(value.dateTo)) && value.dateFrom <= value.dateTo
    && viewValid(value.view) && calendarMap(value.notes, noteValid)
    && calendarMap(value.days, day => object(day) && string(day.lunar) && Array.isArray(day.items) && day.items.every(itemValid))
    && Array.isArray(value.stickies) && value.stickies.every(item => object(item)
      && has(item, ['id', 'title', 'text'], string) && color(item.color))
    && Array.isArray(value.history) && value.history.every(item => object(item) && Boolean(parseDate(item.date))
      && has(item, ['action', 'beforeText', 'afterText'], string) && utc(item.savedUtc));
}
