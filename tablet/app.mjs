import {
  arrangeExams, browseDate, calendarWeeks, createWeekWindow, dateHeading, dateLabel, defaultView, findEntries,
  formatTimestamp, googleAge, googleCoverage, googleCovered, itemsFor, kinds, moveDate, noteFor, offsetDate, parseDate, shiftWeekWindow, todayKey,
  weekdayLabels, windowWeeks,
} from './calendar.mjs';
import { createReaderSession, createSnapshotCache, driveScope, validClientId } from './drive.mjs';

const byId = id => document.getElementById(id);
const grid = byId('calendar-grid');
const heading = document.querySelector('.calendar-heading');
const configInput = byId('client-id');
const connectionError = byId('connection-error');
const configurationKey = 'DesktopAgendaTablet.webClientId';
const viewKey = 'DesktopAgendaTablet.view';
const privateDialogs = ['day-dialog', 'search-dialog', 'stickies-dialog', 'history-dialog'];
const weekButtons = [...document.querySelectorAll('[data-weeks]')];
let snapshot = null;
let coverage = null;
let focusDate = todayKey();
let keyboardDate = focusDate;
let openedDate = focusDate;
let zoom = 100;
let rows = null;
let continuous = null;
let fitWeek = true;
try {
  const saved = JSON.parse(localStorage.getItem(viewKey));
  if (Number.isInteger(saved?.zoom) && saved.zoom >= 80 && saved.zoom <= 150 && saved.zoom % 10 === 0) zoom = saved.zoom;
  if (weekButtons.some(button => Number(button.dataset.weeks) === saved?.rows)) rows = saved.rows;
  if (typeof saved?.continuous === 'boolean') continuous = saved.continuous;
  if (typeof saved?.fitWeek === 'boolean') fitWeek = saved.fitWeek;
} catch { /* 기기 저장이 차단됐으면 기본 보기로 시작한다. */ }

function rememberView() {
  try { localStorage.setItem(viewKey, JSON.stringify({ rows, continuous, zoom, fitWeek })); }
  catch { /* 현재 탭에서는 계속 사용할 수 있다. */ }
}
let lastDay = todayKey();
let resizeFrame;
let scrollFrame;
let lastScrollY = window.scrollY;
let weekWindow;
let viewSignature;
let weekLayout;

function el(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function fontList(font) {
  return /^[\p{L}\p{N}()._ -]{1,75}$/u.test(font.trim()) ? '"' + font.trim() + '", system-ui, sans-serif' : 'system-ui, sans-serif';
}

function luminance(color) {
  const rgb = [1, 3, 5].map(start => parseInt(color.slice(start, start + 2), 16) / 255);
  const linear = rgb.map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4);
  return .2126 * linear[0] + .7152 * linear[1] + .0722 * linear[2];
}

function inkFor(color) {
  return luminance(color) > .18 ? '#19232c' : '#f1f5f8';
}

function view() {
  const saved = snapshot?.view ?? defaultView;
  return { ...saved, rows: rows ?? saved.rows, continuous: continuous ?? saved.continuous };
}

function visibleWeek() {
  const top = Math.max(0, heading.getBoundingClientRect().bottom);
  const rows = [...grid.querySelectorAll('.week-row')];
  // A few remaining pixels of the previous week should not drive navigation.
  return rows.find(row => {
    const rect = row.querySelector('.day-cell').getBoundingClientRect();
    return rect.bottom > top + Math.min(rect.height / 2, (window.innerHeight - top) / 2);
  }) ?? rows.at(-1);
}

function scrollAnchor() {
  const row = visibleWeek();
  return row && { key: row.dataset.firstDate, top: row.getBoundingClientRect().top };
}

function restoreAnchor(anchor) {
  const row = anchor && dayButton(anchor.key)?.closest('.week-row');
  if (row) {
    const delta = row.getBoundingClientRect().top - anchor.top;
    if (Math.abs(delta) > 1) window.scrollBy(0, delta);
  }
  lastScrollY = window.scrollY;
}

function navigationDate() {
  if (weekWindow && grid.getBoundingClientRect().top < heading.getBoundingClientRect().bottom) {
    return visibleWeek()?.dataset.firstDate || focusDate;
  }
  return focusDate;
}

function calendarLabel(key = focusDate) {
  const [year, month] = key.split('-').map(Number);
  return year + '년 ' + month + '월';
}

function updateCalendarRange() {
  const first = grid.querySelector('.week-row');
  const last = grid.lastElementChild;
  byId('calendar-range').textContent = first.dataset.firstDate + ' ~ ' + last.dataset.lastDate;
}

function revealDate(key) {
  const cell = dayButton(key);
  if (!cell) return;
  const rect = cell.getBoundingClientRect();
  const bounds = byId('calendar-scroll').getBoundingClientRect();
  const top = Math.max(0, heading.getBoundingClientRect().bottom);
  if (rect.bottom > window.innerHeight || rect.top < top || rect.left < bounds.left || rect.right > bounds.right) {
    cell.scrollIntoView({ block: 'center', inline: 'nearest' });
  }
  lastScrollY = window.scrollY;
}

function coverageLabel() {
  return coverage ? 'Google 일정' + (coverage.estimated ? ' (추정)' : '') + ' ' + coverage.from + ' ~ ' + coverage.to
    : 'Google 미조회 · 확인 가능한 수신 기간 없음';
}

function renderCalendar(reset = false, startAtFirstWeek = false) {
  const wasScrolling = grid.getBoundingClientRect().top < heading.getBoundingClientRect().bottom &&
    Boolean(grid.querySelector('.week-row'));
  const anchor = reset || !wasScrolling ? null : scrollAnchor();
  const focusedKey = grid.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  const settings = view();
  const signature = [settings.mondayFirst, settings.rows, settings.pastWeeks].join('/');
  if (!settings.continuous) weekWindow = null;
  else if (reset || !weekWindow || signature !== viewSignature) {
    weekWindow = createWeekWindow(anchor?.key ?? focusDate, settings, startAtFirstWeek);
  }
  viewSignature = signature;
  const weeks = weekWindow ? windowWeeks(weekWindow) : calendarWeeks(focusDate, settings);
  const shownDates = weeks.flatMap(week => week.days).filter(day => day.supported);
  const shownKeys = new Set(shownDates.map(day => day.key));
  if (!shownKeys.has(keyboardDate)) keyboardDate = shownKeys.has(focusDate) ? focusDate : shownDates[0].key;
  byId('calendar-title').textContent = calendarLabel(weekWindow && anchor ? anchor.key : focusDate);
  heading.classList.toggle('continuous-heading', settings.continuous);
  byId('continuous').setAttribute('aria-pressed', String(settings.continuous));
  byId('month').setAttribute('aria-pressed', String(!settings.continuous));
  byId('previous').textContent = settings.continuous ? '이전 주' : '이전 달';
  byId('next').textContent = settings.continuous ? '다음 주' : '다음 달';
  for (const button of weekButtons) {
    button.setAttribute('aria-pressed', String(settings.continuous && Number(button.dataset.weeks) === settings.rows));
  }
  byId('zoom-level').textContent = zoom + '%';
  byId('zoom-out').disabled = zoom <= 80;
  byId('zoom-in').disabled = zoom >= 150;
  byId('fit-week').setAttribute('aria-pressed', String(fitWeek));

  grid.classList.toggle('week-numbers', settings.showWeekNumbers);
  grid.classList.toggle('fit-week', fitWeek);
  const scale = zoom / 100;
  const base = Math.max(14, Math.min(22, settings.textSize * 1.25));
  const preferredRows = weekWindow ? settings.rows : weeks.length;
  const rowHeight = Math.round(Math.min(215 * scale, Math.max(134 * scale, (window.innerHeight - 245) / preferredRows)));
  const barHeight = Math.round(Math.max(base + 5, Math.min(44, settings.eventBarHeight)) * scale);
  const gap = Math.min(10, Math.max(1, settings.eventBarGap));
  const dayHead = Math.round(36 * scale);
  const moreHeight = Math.round(24 * scale);
  const capacity = Math.max(0, Math.floor((rowHeight - dayHead - moreHeight - 2) / (barHeight + gap)));
  const isLight = luminance(settings.background) > .24;
  const styles = {
    '--grid-background': settings.background,
    '--grid-cell': settings.cellColor,
    '--grid-weekend': settings.weekendColor,
    '--grid-today': settings.todayColor,
    '--grid-ink': settings.textColor,
    '--today': isLight ? '#216f54' : '#9eeace',
    '--first-ink': isLight ? '#165841' : '#a9efd9',
    '--first-background': isLight ? '#ccebdd' : '#295852',
    '--calendar-font': fontList(settings.fontName),
    '--grid-size': base * scale / 16 + 'rem',
    '--day-size': Math.max(15, base) * scale / 16 + 'rem',
    '--cell-min': 6.6 * scale + 'rem',
    '--cell-height': rowHeight + 'px',
    '--day-head': dayHead + 'px',
    '--more-height': moreHeight + 'px',
    '--bar-height': barHeight + 'px',
    '--bar-gap': gap + 'px',
  };
  for (const [key, value] of Object.entries(styles)) grid.style.setProperty(key, value);

  const cells = document.createDocumentFragment();
  if (settings.showWeekNumbers) cells.append(el('span', 'weekday', '주'));
  for (const title of weekdayLabels(settings.mondayFirst)) {
    cells.append(el('span', 'weekday', fitWeek && window.innerWidth < 720 ? title[0] : title));
  }
  weekLayout = { settings, current: todayKey(), capacity, scale };
  const rows = renderWeekRows(weeks);
  cells.append(rows.fragment);
  grid.replaceChildren(cells);
  updateCalendarRange();
  checkMemoPreviews(rows.previews);
  if (focusedKey) dayButton(shownKeys.has(focusedKey) ? focusedKey : keyboardDate)?.focus({ preventScroll: true });
  byId('coverage').hidden = !snapshot;
  if (snapshot) {
    byId('coverage').textContent = coverageLabel() + ' · PC 활동 ' + snapshot.dateFrom + ' ~ ' + snapshot.dateTo + ' · 메모는 다른 날짜도 조회할 수 있습니다.';
  }
  if (reset && wasScrolling) window.scrollTo(0, 0);
  restoreAnchor(anchor);
  queueCalendarScroll();
}

function renderWeekRows(weeks) {
  const fragment = document.createDocumentFragment();
  const previews = [];
  const { settings, current, capacity, scale } = weekLayout;
  for (const week of weeks) {
    const row = el('div', 'week-row');
    const dates = week.days.filter(day => day.supported);
    row.dataset.firstDate = dates[0]?.key ?? '';
    row.dataset.lastDate = dates.at(-1)?.key ?? '';
    if (week.index !== undefined) row.dataset.weekIndex = String(week.index);
    if (settings.showWeekNumbers) row.append(el('span', 'week-number', String(week.number)));
    const schedule = week.days.map(day => day.supported ? itemsFor(snapshot, day.key) : []);
    const { spans, lanes } = arrangeExams(schedule);
    const firstColumn = settings.showWeekNumbers ? 2 : 1;
    for (const [column, day] of week.days.entries()) {
      const examRows = Math.min(lanes[column], capacity);
      const hiddenExams = spans.filter(span => span.lane >= capacity && span.first <= column && span.last >= column).length;
      const layout = { examRows, hiddenExams, capacity, scale, previews };
      const cell = renderCell(day, settings, current, schedule[column], layout);
      cell.style.gridColumn = String(firstColumn + column);
      row.append(cell);
    }
    for (const span of spans.filter(item => item.lane < capacity)) {
      const bar = el('span', 'day-event exam-span', span.item.label);
      bar.setAttribute('aria-hidden', 'true');
      bar.style.gridColumn = (firstColumn + span.first) + ' / span ' + (span.last - span.first + 1);
      bar.style.setProperty('--exam-lane', String(span.lane));
      bar.style.backgroundColor = span.item.color;
      bar.style.color = span.item.ink;
      if (span.item.completed) bar.classList.add('completed');
      row.append(bar);
    }
    const newMonth = settings.continuous && dates.find(day => day.date.getUTCDate() === 1);
    const outside = snapshot && dates.filter(day => !googleCovered(coverage, day.key));
    if (newMonth || outside?.length) {
      const note = el('div', 'week-caption');
      if (newMonth) note.append(el('strong', '', calendarLabel(newMonth.key)));
      if (outside?.length) {
        const days = outside.length === dates.length ? '이번 주' : outside.map(day => day.key.slice(5)).join(', ');
        note.append(el('span', 'week-coverage', 'Google 미조회 · ' + days));
      }
      row.append(note);
    }
    fragment.append(row);
  }
  return { fragment, previews };
}

function checkMemoPreviews(previews) {
  for (const { cell, memo, hidden, more } of previews) {
    const clipped = memo.scrollHeight > memo.clientHeight + 1;
    if (clipped && !hidden) {
      more.textContent = '메모 더보기';
      more.hidden = false;
      cell.setAttribute('aria-label', cell.getAttribute('aria-label') + ', 더 보기');
    }
  }
}

function extendCalendar(direction) {
  const next = shiftWeekWindow(weekWindow, direction);
  if (next === weekWindow) return;
  const anchor = scrollAnchor();
  const selected = grid.contains(document.activeElement);
  const extending = direction > 0
    ? windowWeeks(next, weekWindow.end, next.end)
    : windowWeeks(next, next.first, weekWindow.first);
  const rows = renderWeekRows(extending);
  if (direction > 0) grid.append(rows.fragment);
  else grid.querySelector('.week-row').before(rows.fragment);
  for (const row of grid.querySelectorAll('[data-week-index]')) {
    const index = Number(row.dataset.weekIndex);
    if (index < next.first || index >= next.end) row.remove();
  }
  weekWindow = next;
  updateCalendarRange();
  checkMemoPreviews(rows.previews);
  restoreAnchor(anchor);
  if (!dayButton(keyboardDate)) {
    keyboardDate = (visibleWeek() ?? grid.querySelector('.week-row')).dataset.firstDate;
    const cell = dayButton(keyboardDate);
    cell.tabIndex = 0;
    if (selected) cell.focus({ preventScroll: true });
  }
}

function queueCalendarScroll() {
  if (scrollFrame) return;
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = null;
    const direction = Math.sign(window.scrollY - lastScrollY);
    lastScrollY = window.scrollY;
    if (!weekWindow || document.querySelector('dialog[open]')) return;
    const rect = grid.getBoundingClientRect();
    const threshold = Math.min(240, window.innerHeight / 3);
    if (direction < 0 && rect.top >= -threshold && weekWindow.first > weekWindow.origin) extendCalendar(-1);
    else if (direction >= 0 && rect.bottom <= window.innerHeight + threshold && rect.bottom >= 0) extendCalendar(1);
    if (grid.getBoundingClientRect().top < heading.getBoundingClientRect().bottom) {
      const row = visibleWeek();
      if (row) {
        const first = row.dataset.firstDate;
        const key = first <= focusDate && focusDate <= row.dataset.lastDate ? focusDate : offsetDate(first, 3);
        byId('calendar-title').textContent = calendarLabel(key || first);
        if (!grid.contains(document.activeElement) && dayButton(keyboardDate)?.closest('.week-row') !== row) {
          const previous = dayButton(keyboardDate);
          if (previous) previous.tabIndex = -1;
          keyboardDate = row.dataset.firstDate;
          dayButton(keyboardDate).tabIndex = 0;
        }
      }
    } else {
      byId('calendar-title').textContent = calendarLabel();
    }
  });
}

function renderCell({ date, key, outside, supported }, settings, current, items, layout) {
  const cell = el('button', 'day-cell');
  cell.type = 'button';
  cell.tabIndex = -1;
  if (!supported) {
    cell.disabled = true;
    cell.setAttribute('aria-hidden', 'true');
    return cell;
  }

  const note = noteFor(snapshot, key);
  const isToday = key === current;
  const weekday = date.getUTCDay();
  cell.dataset.key = key;
  cell.tabIndex = key === keyboardDate ? 0 : -1;
  cell.classList.toggle('weekend', weekday === 0 || weekday === 6);
  cell.classList.toggle('is-today', isToday);
  cell.classList.toggle('outside', outside);
  if (isToday) cell.setAttribute('aria-current', 'date');
  if (note?.background) {
    cell.style.setProperty('--day-background', note.background);
    cell.style.setProperty('--day-ink', inkFor(note.background));
  }
  const labels = [dateHeading(key)];
  if (note?.text) labels.push('메모 있음');
  if (items.length) labels.push('일정 ' + items.length + '개');
  cell.setAttribute('aria-label', labels.join(', '));
  const dayTop = el('span', 'day-top');
  const compact = fitWeek && window.innerWidth < 720;
  const dateText = compact ? dateLabel(date, date.getUTCDate() === 1 ? 1 : 0)
    : date.getUTCDate() === 1 && settings.dateFormat === 0
      ? (date.getUTCMonth() + 1) + '월 1일' : dateLabel(date, settings.dateFormat);
  const number = el('span', 'day-number', dateText);
  if (date.getUTCDate() === 1) number.classList.add('first-of-month');
  dayTop.append(number);
  const lunar = snapshot?.days[key]?.lunar;
  if (settings.showLunar && lunar) dayTop.append(el('span', 'lunar', lunar.replace(/^\s*·\s*/, '')));
  cell.append(dayTop);
  const localItems = items.filter(item => item.kind !== 'exam').flatMap(item => {
    if (item.kind !== 'math' || !item.subjects.length || (item.subjects.length === 1 && item.label.includes(item.subjects[0]))) {
      return [{ item, label: item.label }];
    }
    return item.subjects.map(subject => ({ item, label: [item.school, subject].filter(Boolean).join(' ') }));
  }).sort((a, b) => {
    const order = { math: 0, preparation: 0, remark: 1, activity: 1 };
    return order[a.item.kind] - order[b.item.kind] || a.item.school.localeCompare(b.item.school, 'ko-KR');
  });
  const available = layout.capacity - layout.examRows;
  const remarks = localItems.slice(0, available);
  const body = el('span', 'day-content');
  body.style.setProperty('--exam-rows', String(layout.examRows));
  for (const { item, label } of remarks) {
    const prefix = item.kind === 'activity' && item.completed ? '✓ ' : '• ';
    const isText = item.kind === 'remark' || item.kind === 'activity';
    const line = el('span', 'day-event event-' + item.kind, isText ? prefix + label : label);
    if (item.kind === 'preparation') {
      line.style.backgroundColor = item.color;
      line.style.color = item.ink;
    }
    if (item.completed) line.classList.add('completed');
    body.append(line);
  }
  const showMemo = Boolean(note?.text) && remarks.length < available;
  const hidden = layout.hiddenExams + localItems.length - remarks.length + Number(Boolean(note?.text) && !showMemo);
  const more = el('span', 'more-items', hidden ? '+ ' + hidden + '개' : '');
  more.hidden = !hidden;
  if (hidden) cell.setAttribute('aria-label', labels.join(', ') + ', 더 보기');
  if (showMemo) {
    const memo = el('span', 'day-note');
    if (note.completed) memo.classList.add('completed');
    appendMemoRuns(memo, note, layout.scale);
    body.append(memo);
    layout.previews.push({ cell, memo, hidden, more });
  }
  cell.append(body, more);
  return cell;
}

function appendMemoRuns(parent, note, scale = 1) {
  for (const run of note.runs) {
    const span = el('span', '', run.text);
    span.style.color = run.color;
    span.style.fontFamily = fontList(run.font);
    span.style.fontSize = Math.max(14, Math.min(40, run.size * 4 / 3)) * scale / 16 + 'rem';
    if (run.background) span.style.backgroundColor = run.background;
    if (run.bold) span.style.fontWeight = '700';
    if (run.italic) span.style.fontStyle = 'italic';
    span.style.textDecoration = [run.underline && 'underline', run.strike && 'line-through'].filter(Boolean).join(' ');
    parent.append(span);
  }
}

function dayButton(key) {
  return grid.querySelector('[data-key="' + key + '"]');
}

function focusDay(key) {
  if (byId('jump-dialog').open) byId('jump-dialog').close();
  if (!browseDate(key)) return;
  focusDate = key;
  keyboardDate = key;
  renderCalendar(true);
  dayButton(key)?.focus({ preventScroll: true });
  revealDate(key);
}

function renderDay(key) {
  byId('day-title').textContent = dateHeading(key);
  const content = byId('day-content');
  content.replaceChildren();
  const note = noteFor(snapshot, key);
  const items = itemsFor(snapshot, key);
  const outside = snapshot && !googleCovered(coverage, key);
  if (outside) content.append(el('p', 'day-coverage', 'Google 미조회 · 이 날짜의 Google 일정은 확인할 수 없습니다.'));
  else if (coverage?.estimated) content.append(el('p', 'day-coverage', '이전 PC 사본입니다. Google 조회 기간은 수신 시각을 기준으로 추정했습니다.'));
  if (note?.text) {
    const section = el('section', 'day-section');
    const heading = el('h3', '', note.completed ? '메모 · 완료' : '메모');
    const body = el('div', 'memo-content');
    const weekday = parseDate(key).getUTCDay();
    body.style.backgroundColor = note.background ?? (key === todayKey() ? snapshot.view.todayColor
      : weekday === 0 || weekday === 6 ? snapshot.view.weekendColor : snapshot.view.cellColor);
    if (note.completed) body.classList.add('completed');
    appendMemoRuns(body, note);
    section.append(heading, body);
    if (note.updatedUtc) section.append(el('p', 'subtle', 'PC 마지막 수정 ' + formatTimestamp(note.updatedUtc)));
    content.append(section);
  }
  if (items.length) {
    const section = el('section', 'day-section');
    const list = el('ul', 'detail-list');
    for (const item of items) {
      const row = el('li', 'event-detail');
      const label = el('strong', 'event-label', item.label);
      label.style.backgroundColor = item.color;
      label.style.color = item.ink;
      row.style.setProperty('--event-color', item.color);
      if (item.completed) label.classList.add('completed');
      const detail = [kinds[item.kind], !item.label.includes(item.school) && item.school, item.allDay && '종일', item.completed && '완료'].filter(Boolean).join(' · ');
      row.append(label, el('p', 'item-detail', detail));
      if (item.details) row.append(el('p', 'item-detail', item.details));
      const subjects = item.subjects.filter(subject => !item.label.includes(subject) && !item.details.includes(subject));
      if (subjects.length) row.append(el('p', 'item-detail', subjects.join(', ')));
      list.append(row);
    }
    section.append(el('h3', '', '일정'), list);
    content.append(section);
  }
  if (!note?.text && !items.length) {
    const message = !snapshot ? '가져온 PC 사본이 없습니다.'
      : outside ? '이 날짜에 남긴 PC 메모가 없습니다.' : '이 날짜에 표시할 메모와 일정이 없습니다.';
    content.append(el('p', 'empty-content', message));
  }
}

function openDay(key) {
  openedDate = key;
  renderDay(key);
  byId('day-dialog').showModal();
}

function renderSearch() {
  const container = byId('search-results');
  const query = byId('search-query').value.trim();
  container.replaceChildren();
  byId('search-coverage').textContent = coverageLabel() + ' · 메모는 전체 날짜에서 찾습니다.';
  if (!query) return;
  const from = byId('search-from').value;
  const to = byId('search-to').value;
  if (from && to && from > to) {
    container.append(el('p', 'form-error', '종료일은 시작일과 같거나 나중이어야 합니다.'));
    return;
  }
  const results = findEntries(snapshot, query, { from, to, pastFirst: byId('past-first').checked });
  if (!results.length) {
    container.append(el('p', 'empty-content', '검색 결과가 없습니다.'));
    return;
  }
  const list = el('ul', 'result-list');
  const count = el('p', 'subtle');
  const more = el('button', '');
  more.id = 'search-more';
  more.type = 'button';
  function appendPage() {
    const start = list.childElementCount;
    for (const result of results.slice(start, start + 50)) {
      const row = el('li');
      const button = el('button', '');
      button.type = 'button';
      button.dataset.resultDate = result.key;
      button.append(el('strong', '', result.title), el('small', '', dateHeading(result.key)));
      if (result.detail) button.append(el('span', 'one-line', result.detail));
      row.append(button);
      list.append(row);
    }
    const remaining = results.length - list.childElementCount;
    count.textContent = '검색 결과 ' + results.length + '개' + (remaining ? ' 중 ' + list.childElementCount + '개 표시' : '');
    more.hidden = !remaining;
    more.textContent = '다음 ' + Math.min(remaining, 50) + '개 더보기';
    if (start) list.children[start].firstElementChild.focus({ preventScroll: true });
  }
  more.addEventListener('click', appendPage);
  appendPage();
  container.append(count, list, more);
}

function renderStickies() {
  const content = byId('stickies-content');
  content.replaceChildren();
  if (!snapshot?.stickies.length) {
    content.append(el('p', 'empty-content', '스티커가 없습니다.'));
    return;
  }
  const list = el('ul', 'detail-list');
  for (const sticky of snapshot.stickies) {
    const row = el('li', 'sticky-content');
    row.style.backgroundColor = sticky.color;
    row.style.color = inkFor(sticky.color);
    row.append(el('h3', '', sticky.title || '스티커'), el('p', '', sticky.text));
    list.append(row);
  }
  content.append(list);
}

function renderHistory() {
  const content = byId('history-content');
  content.replaceChildren();
  if (!snapshot?.history.length) {
    content.append(el('p', 'empty-content', '저장된 메모 이력이 없습니다.'));
    return;
  }
  const list = el('ul', 'detail-list');
  const actions = { save: '저장', delete: '삭제', restore: '복원' };
  const revisions = [...snapshot.history].sort((a, b) => Date.parse(b.savedUtc) - Date.parse(a.savedUtc));
  for (const entry of revisions) {
    const row = el('li');
    const details = el('details');
    const actionKey = entry.action.toLowerCase();
    const action = Object.hasOwn(actions, actionKey) ? actions[actionKey] : entry.action;
    const summary = el('summary', '', dateHeading(entry.date) + (action ? ' · ' + action : ''));
    const diff = el('dl', 'history-diff');
    diff.append(el('dt', '', '변경 전'), el('dd', 'history-text', entry.beforeText || '내용 없음'),
      el('dt', '', '변경 후'), el('dd', 'history-text', entry.afterText || '내용 없음'));
    details.append(summary, el('small', 'history-meta', formatTimestamp(entry.savedUtc)), diff);
    row.append(details);
    list.append(row);
  }
  content.append(list);
}

const phaseLabels = {
  disconnected: 'Google 미연결', connecting: 'Google 계정 확인 중', cached: '이 기기에 보관된 사본',
  loading: 'PC 사본 확인 중', ready: 'PC 사본 가져옴', stale: '이전 PC 사본 표시 중',
  empty: 'PC 사본 없음', expired: 'Google 다시 연결 필요', error: 'PC 사본 확인 실패',
};

const session = createReaderSession({ cache: createSnapshotCache(), onChange: updateSession });

function updateSession(state) {
  const previous = snapshot;
  const anchor = grid.getBoundingClientRect().top < heading.getBoundingClientRect().bottom ? scrollAnchor() : null;
  snapshot = state.snapshot;
  if (previous !== snapshot) {
    coverage = googleCoverage(snapshot);
    if (!snapshot) {
      for (const id of privateDialogs) if (byId(id).open) byId(id).close();
      for (const id of ['day-content', 'search-results', 'stickies-content', 'history-content']) byId(id).replaceChildren();
      byId('search-form').reset();
      byId('search-coverage').textContent = '';
      byId('coverage').textContent = '';
      byId('day-title').textContent = '';
    }
    renderCalendar();
    if (byId('day-dialog').open) renderDay(openedDate);
    if (byId('search-dialog').open) renderSearch();
    if (byId('stickies-dialog').open) renderStickies();
    if (byId('history-dialog').open) renderHistory();
  }
  renderStatus(state);
  if (anchor) restoreAnchor(anchor);
  else if (!previous && snapshot && !document.querySelector('dialog[open]')) revealDate(focusDate);
}

function renderStatus(state) {
  const label = !navigator.onLine && state.snapshot ? '오프라인 · 보관된 사본' : phaseLabels[state.phase];
  byId('status-label').textContent = label;
  byId('status-icon').dataset.phase = state.phase;
  const messages = [];
  if (state.message) messages.push(state.message);
  if (state.snapshot) messages.push('PC에서 올린 시각 ' + formatTimestamp(state.snapshot.createdUtc));
  const age = byId('google-age');
  age.hidden = !state.snapshot;
  age.textContent = '';
  if (state.snapshot) {
    const { label, stale } = googleAge(state.snapshot.googleUpdatedUtc);
    age.classList.toggle('stale', stale);
    const action = session.connected ? '새로 고침' : 'Google 다시 연결';
    age.textContent = label + (stale ? ' · PC에서 Google 일정을 동기화하고 사본을 올린 뒤 여기서 ‘' + action + '’을 누르세요.' : '');
  }
  if (!navigator.onLine && !state.snapshot) messages.push('온라인에서 Google을 연결해 PC 사본을 가져오세요.');
  byId('status-message').textContent = messages.join(' · ');
  byId('connection-open').textContent = state.account ? 'Google 연결 관리' : 'Google 연결';
  if (state.phase === 'expired' || state.phase === 'cached') byId('connection-open').textContent = 'Google 다시 연결';
  byId('authorize').disabled = state.phase === 'connecting';
  byId('authorize').textContent = state.phase === 'connecting' ? '계정 확인 중'
    : state.account ? 'Google 계정 다시 연결' : 'Google 계정 연결';
  byId('refresh').hidden = !session.connected;
  byId('refresh').disabled = state.phase === 'loading' || !navigator.onLine;
  byId('calendar-empty').hidden = Boolean(state.snapshot);
  const accountLabel = byId('connected-account');
  accountLabel.hidden = !state.account;
  accountLabel.textContent = state.account ? [state.account.name, state.account.email].filter(Boolean).join(' · ') : '';
  byId('disconnect').hidden = !state.account && state.phase !== 'connecting' && state.phase !== 'error';
  for (const id of ['search-open', 'stickies-open', 'history-open']) byId(id).disabled = !state.snapshot;
}

function formError(message) {
  connectionError.textContent = message;
  connectionError.hidden = !message;
}

function startGoogle() {
  const clientId = configInput.value.trim();
  formError('');
  if (!validClientId(clientId)) {
    byId('client-settings').open = true;
    formError('올바른 Google 웹 OAuth 클라이언트 ID를 입력하세요.');
    configInput.focus();
    return;
  }
  if (!navigator.onLine || !globalThis.google?.accounts?.oauth2) {
    formError('Google 연결을 열 수 없습니다. 인터넷 연결을 확인한 뒤 페이지를 다시 열어 주세요.');
    return;
  }
  const request = session.start();
  try {
    try { localStorage.setItem(configurationKey, clientId); } catch { /* 기기 설정을 저장할 수 없으면 현재 탭에서만 사용한다. */ }
    const user = google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: driveScope,
      include_granted_scopes: false,
      callback(response) {
        if (!session.isConnecting(request)) return;
        if (response.error || !response.access_token || !response.scope?.split(/\s+/).includes(driveScope)) {
          if (session.failConnection(request, 'Google Drive 승인이 완료되지 않았습니다.')) formError(session.state.message);
          return;
        }
        byId('connection-dialog').close();
        void session.authorize(request, clientId, response.access_token, response.expires_in);
      },
      error_callback() {
        if (session.failConnection(request, 'Google 연결 창이 열리지 않았거나 닫혔습니다.')) formError(session.state.message);
      },
    });
    user.requestAccessToken({ prompt: 'select_account' });
  } catch {
    session.failConnection(request, 'Google 연결을 시작하지 못했습니다.');
    formError(session.state.message);
  }
}

async function configure() {
  let clientId = '';
  try { clientId = localStorage.getItem(configurationKey) ?? ''; } catch { /* 비공개 모드에서도 연결은 가능하다. */ }
  if (!validClientId(clientId)) {
    try {
      const response = await fetch('./config.json', { cache: 'no-store' });
      const config = response.ok ? await response.json() : null;
      if (validClientId(config?.webClientId)) clientId = config.webClientId;
    } catch { /* 배포 설정이 없으면 사용자가 입력한다. */ }
  }
  if (!configInput.value) configInput.value = validClientId(clientId) ? clientId : '';
  await session.restore(clientId);
}

function connectedRefresh() {
  renderStatus(session.state);
  const current = todayKey();
  if (lastDay !== current) {
    lastDay = current;
    renderCalendar();
  }
  if (navigator.onLine && document.visibilityState === 'visible') void session.refresh();
  else void session.checkAccount();
}

function scrollAncestor(target, axis, amount) {
  if (!amount) return;
  const scroll = axis === 'y' ? 'scrollTop' : 'scrollLeft';
  const size = axis === 'y' ? 'clientHeight' : 'clientWidth';
  const overflow = axis === 'y' ? 'overflowY' : 'overflowX';
  const page = document.scrollingElement;
  for (let ancestor = target.parentElement; ancestor; ancestor = ancestor.parentElement) {
    if (ancestor !== page && !/^(auto|scroll|overlay)$/.test(getComputedStyle(ancestor)[overflow])) continue;
    const before = ancestor[scroll];
    ancestor[scroll] += amount;
    const moved = ancestor[scroll] - before;
    amount -= moved;
    if (Math.abs(amount) < 1 || !ancestor[size]) return;
  }
}

document.addEventListener('wheel', event => {
  const controls = 'input:is([type=number], [type=range], [type=date], [type=datetime-local], [type=month], [type=week], [type=time]), select';
  const hovered = event.target.closest?.(controls);
  const focused = document.activeElement?.matches(controls) ? document.activeElement : null;
  if ((!hovered && !focused) || !event.cancelable || event.ctrlKey) return;
  event.preventDefault();
  const target = event.target instanceof Element ? event.target : hovered ?? focused;
  const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1;
  scrollAncestor(target, 'x', event.deltaX * scale);
  scrollAncestor(target, 'y', event.deltaY * scale);
}, { passive: false, capture: true });

byId('connection-open').addEventListener('click', () => {
  formError('');
  byId('client-settings').open = !validClientId(configInput.value.trim());
  byId('connection-dialog').showModal();
});
byId('connection-form').addEventListener('submit', event => {
  event.preventDefault();
  startGoogle();
});
byId('disconnect').addEventListener('click', async () => {
  await session.disconnect();
  byId('connection-dialog').close();
});
byId('refresh').addEventListener('click', connectedRefresh);
for (const [id, direction] of [['previous', -1], ['next', 1]]) {
  byId(id).addEventListener('click', () => {
    const rolling = view().continuous;
    const scrolled = rolling && grid.getBoundingClientRect().top < heading.getBoundingClientRect().bottom;
    const first = rolling && visibleWeek()?.dataset.firstDate;
    focusDate = moveDate(first || navigationDate(), direction, rolling);
    keyboardDate = focusDate;
    renderCalendar(true, rolling);
    if (scrolled) {
      const firstCell = grid.querySelector('.day-cell');
      if (firstCell) window.scrollBy(0, firstCell.getBoundingClientRect().top - heading.getBoundingClientRect().height - 8);
    }
    revealDate(focusDate);
  });
}
byId('today').addEventListener('click', () => {
  focusDate = todayKey();
  keyboardDate = focusDate;
  renderCalendar(true);
  revealDate(focusDate);
});
for (const [id, mode] of [['continuous', true], ['month', false]]) {
  byId(id).addEventListener('click', () => {
    focusDate = navigationDate();
    continuous = mode;
    rememberView();
    renderCalendar();
  });
}
for (const button of weekButtons) {
  button.addEventListener('click', () => {
    focusDate = navigationDate();
    rows = Number(button.dataset.weeks);
    continuous = true;
    rememberView();
    renderCalendar();
  });
}
for (const [id, step] of [['zoom-out', -10], ['zoom-in', 10]]) {
  byId(id).addEventListener('click', () => {
    zoom = Math.min(150, Math.max(80, zoom + step));
    rememberView();
    renderCalendar();
  });
}
byId('fit-week').addEventListener('click', () => {
  fitWeek = !fitWeek;
  rememberView();
  renderCalendar();
});
byId('reset-view').addEventListener('click', () => {
  rows = continuous = null;
  zoom = 100;
  fitWeek = true;
  try { localStorage.removeItem(viewKey); } catch { /* 현재 탭에서 초기화한다. */ }
  renderCalendar();
});
byId('jump-open').addEventListener('click', () => {
  byId('jump-value').value = navigationDate();
  byId('jump-error').hidden = true;
  byId('jump-format').textContent = '1900-01-01부터 9999-12-31까지 연도-월-일 형식으로 입력하세요.';
  byId('jump-dialog').showModal();
  byId('jump-value').select();
});
byId('jump-form').addEventListener('submit', event => {
  event.preventDefault();
  const value = byId('jump-value').value.trim();
  if (browseDate(value)) {
    focusDay(value);
  } else {
    byId('jump-error').hidden = false;
    byId('jump-value').focus();
  }
});
grid.addEventListener('click', event => {
  const cell = event.target.closest('[data-key]');
  if (cell) openDay(cell.dataset.key);
});
grid.addEventListener('focusin', event => {
  if (!event.target.dataset.key) return;
  const previous = dayButton(keyboardDate);
  if (previous) previous.tabIndex = -1;
  keyboardDate = event.target.dataset.key;
  event.target.tabIndex = 0;
});
grid.addEventListener('keydown', event => {
  const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
  if (!Object.hasOwn(offsets, event.key) || !event.target.dataset.key) return;
  event.preventDefault();
  const key = offsetDate(event.target.dataset.key, offsets[event.key]);
  if (!key) return;
  if (weekWindow && !dayButton(key)) extendCalendar(Math.sign(offsets[event.key]));
  dayButton(key)?.focus();
});
byId('search-open').addEventListener('click', () => {
  renderSearch();
  byId('search-dialog').showModal();
});
byId('search-form').addEventListener('submit', event => { event.preventDefault(); renderSearch(); });
for (const id of ['search-from', 'search-to', 'past-first']) byId(id).addEventListener('change', renderSearch);
byId('search-results').addEventListener('click', event => {
  const key = event.target.closest('[data-result-date]')?.dataset.resultDate;
  if (!key) return;
  byId('search-dialog').close();
  focusDay(key);
  openDay(key);
});
byId('stickies-open').addEventListener('click', () => {
  renderStickies();
  byId('stickies-dialog').showModal();
});
byId('history-open').addEventListener('click', () => {
  renderHistory();
  byId('history-dialog').showModal();
});

window.addEventListener('online', connectedRefresh);
window.addEventListener('offline', () => renderStatus(session.state));
window.addEventListener('pageshow', connectedRefresh);
window.addEventListener('scroll', queueCalendarScroll, { passive: true });
window.addEventListener('resize', () => {
  cancelAnimationFrame(resizeFrame);
  resizeFrame = requestAnimationFrame(() => renderCalendar());
});
document.addEventListener('visibilitychange', connectedRefresh);
setInterval(connectedRefresh, 60_000);
if ('serviceWorker' in navigator) {
  let controlled = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (controlled) {
      location.reload();
    } else {
      controlled = true;
    }
  });
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => {});
}
renderCalendar();
renderStatus(session.state);
void configure();
