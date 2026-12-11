// The "Sync" tab: make time-synced lyrics for a track with local neural models.
// Bundled to dist/renderer/page/lyricsync.js and injected into the SoundCloud page;
// fills the overlay panel [data-overlay="lyricsync"]. All heavy work runs in the main
// process (src/main/lyricsync/service.ts); this file is UI only.

import { modelsForLyrics, type LyricsLanguage, type ModelLanguage } from '../../shared/lyricsync/text';
import { MAX_SYNC_SECONDS, readSyncSegment, type SyncSegment } from '../../shared/lyricsync/timing';

declare global {
  interface Window {
    sixteenCloud?: any;
    __scLsync?: boolean;
    __scAudioElement?: HTMLAudioElement;
    __scLyricsRefresh?: () => void;
    __scToast?: (msg: string) => void;
  }
}

type PackId = 'engine' | ModelLanguage;
interface PackInfo { id: PackId; installed: boolean; size: number; downloadSize: number; onDisk: number; installing: boolean }
interface JobInfo { id: string; stage: string; overall: number; elapsed: number; note?: string }
interface Status {
  packs: PackInfo[];
  install: { packs: PackId[]; done: number; total: number; speed: number } | null;
  job: JobInfo | null;
  last: SyncResult | null;
  disk: { used: number; free: number | null; dir: string };
  hw: { cores: number; threads: number; ramGb: number; freeRamGb: number; backend: string; platform: string };
}
interface ResultLine { i: number; text: string; start: number; end: number; match: number; guessed: boolean }
interface JobResult {
  lines: ResultLine[]; gaps: Array<[number, number]>; recognition: { score: number; heard_pct: number; level: 'good' | 'partial' | 'poor' };
  missing: Array<{ i: number; text: string }>; repeats: number[]; duration: number;
}
interface SyncResult { id: string; res: JobResult; lrc: string; lang: string; title: string; artist: string; key: string; url?: string; took: number; saved: boolean; timings?: Record<string, number>; segment?: SyncSegment }
interface Track { kind: 'sc'; url: string; title: string; artist: string; key: string }
interface FileTrack { kind: 'file'; path: string; name: string; title: string; artist: string; key: string }

const STR: Record<'ru' | 'en', Record<string, string>> = {
  ru: {
    segment: 'Отрезок для анализа · до 15 мин', segment_start: 'Начало, с', segment_duration: 'Длина, с',
    segment_limit: 'Тайминги сохраняют позицию в исходном треке.',
    segment_invalid: 'Укажите начало в пределах суток и длину от 5 до 900 секунд.',
    acoustics_cached: 'Анализ аудио взят из кеша',
    timing_edit: 'Тайминги', timing_export: 'Сохранить .lrc', timing_exported: 'Файл LRC сохранён',
    timing_line: 'Строка', timing_seconds: 'Начало, с', timing_preview: 'Прослушать',
    timing_file: 'Выбрать аудио', timing_save: 'Сохранить тайминги', timing_close: 'Закрыть',
    timing_invalid: 'Введите время от {min} до {max} с.',
    timing_play_track: 'Включите этот трек в плеере SoundCloud или выберите аудиофайл.',
    timing_saved: 'Тайминги сохранены', timing_metrics: 'Время этапов и память',
    title: 'Синхро',
    models: 'Модели', models_missing: 'Один раз скачайте модели. Они хранятся только на этом компьютере, удалить их можно здесь же.',
    get_ru: 'Скачать русский', get_en: 'Скачать английский', engine: 'Движок', lang_ru: 'Русский', lang_en: 'Английский',
    ready: 'Модели готовы', manage: 'Управлять', hide: 'Скрыть', remove: 'Удалить', download: 'Скачать', cancel: 'Отменить', retry: 'Повторить',
    downloading: 'Скачано {done} из {total}', speed: '{speed}/с', left: 'осталось ~{t}',
    disk: 'Занято {used} · свободно {free}', folder: 'Папка', hw: 'Процессор: {cores} потоков (используется {threads}) · память {ram} ГБ · {backend}',
    low_ram: 'На компьютере {ram} ГБ памяти. Анализ занимает около 2 ГБ: закройте тяжёлые программы, иначе он может не пройти.',
    err_disk: 'Не хватает места на диске: нужно {need}, свободно {free}.', err_network: 'Нет соединения или сервер не ответил. Проверьте интернет и нажмите «Повторить».',
    err_hash: 'Файл скачался повреждённым. Нажмите «Повторить».', err_http: 'Сервер с моделями вернул ошибку: {msg}', err_cancelled: 'Загрузка отменена.',
    err_extract: 'Не удалось распаковать движок: {msg}',
    track: 'Трек', now: 'Сейчас играет', none_playing: 'Ничего не играет. Включите трек или выберите файл.',
    use_current: 'Текущий трек', pick_file: 'Файл с компьютера…', file: 'Файл',
    text: 'Текст', find_text: 'Найти текст', searching: 'Ищу тексты…', no_texts: 'Ничего не нашлось. Вставьте текст вручную или поищите по другому запросу.',
    query: 'Исполнитель и название', search: 'Искать', take: 'Взять', synced_src: 'с таймингом', plain_src: 'без тайминга',
    paste: 'Вставьте текст песни: только то, что поётся, строка за строкой.',
    check_lines: '{n} {lines} · {lang}', lang_name_ru: 'русский', lang_name_en: 'английский', lang_name_uk: 'украинский (пока как русский)',
    lang_name_mixed: 'русский и английский',
    suspicious: 'Похоже на служебную строку, лучше убрать: «{s}»',
    tips: 'Как подготовить текст — прочитайте перед вставкой',
    perf: 'Во время анализа нагрузка на процессор и расход памяти могут вырасти.',
    tip1: 'Только то, что реально поётся, и в том же порядке. Чем точнее текст, тем точнее тайминг.',
    tip2: 'Служебное убирайте: авторов, ссылки, «Текст песни…». Метки вроде [Припев] и @ник можно оставить, они пропускаются.',
    tip3: 'Повтор пишите целиком или пометкой (x2) в конце строки. На последней строке строфы (x2) повторит всю строфу.',
    tip4: 'Одна строка текста = одна строка на экране. Очень длинные строки лучше разбить.',
    tip5: 'Выкрики и подпевки в скобках, например (Ву), можно оставить. Английские слова в русском треке пишите латиницей.',
    run: 'Синхронизировать', running: 'Идёт анализ', checking_models: 'Проверяю модели…', why_track: 'Выберите трек', why_text: 'Добавьте текст (хотя бы две строки)',
    missing_models: 'Нужно скачать: {packs}', mixed_one_model: 'Доступна одна модель. Для более точных таймингов на обоих языках можно скачать вторую.',
    st_fetch: 'Загрузка трека', st_decode: 'Подготовка звука', st_runtime: 'Запуск движка', st_separate: 'Выделение вокала', st_emissions: 'Анализ вокала', st_align: 'Выравнивание',
    elapsed: 'прошло {t}', bg_hint: 'Можно закрыть вкладку и слушать музыку: анализ идёт в фоне.', wasm_note: 'Нативный движок не запустился, переключаюсь на запасной (медленнее).',
    job_err: 'Не получилось', err_job_fetch: 'Не удалось загрузить трек: {msg}', err_job_decode: 'Не удалось прочитать звук: {msg}',
    err_job_memory: 'Не хватило памяти. Закройте тяжёлые программы и попробуйте снова.', err_job_stalled: 'Анализ перестал отвечать и был остановлен. Попробуйте ещё раз.',
    err_job_crashed: 'Процесс анализа завершился с ошибкой: {msg}', err_job_align: 'Текст не удалось уложить в трек. Проверьте, что это текст этой песни: {msg}',
    err_job_text: 'Текст пустой или слишком длинный.', err_job_packs: 'Сначала скачайте модели.', err_job_busy: 'Уже идёт другой анализ.',
    err_job_cancelled: 'Анализ отменён.', err_job_runtime: 'Движок не запустился: {msg}', err_job_model: 'Ошибка модели: {msg}', err_job_internal: 'Внутренняя ошибка: {msg}',
    result: 'Результат', rec_good: 'Модель хорошо слышит вокал. Тайминги надёжные.',
    rec_partial: 'Вокал слышно частично. Строки, которые модель не разобрала, расставлены по соседям (отмечены ⚠).',
    rec_poor: 'Вокал почти не слышен (эффекты, перегруз). Тайминги примерные, проверьте на слух.',
    unheard: 'Неразборчивых строк: {n}', missing: 'В записи нет последних строк, они убраны: {s}',
    took: 'Готово за {t}', save: 'Сохранить', saved: 'Сохранено. Текст уже во вкладке «Тексты песен» и в полноэкранном режиме.',
    open_lyrics: 'Открыть тексты', copy_lrc: 'Копировать LRC', copied: 'LRC скопирован',
    seek_hint: 'Нажмите на строку, чтобы перемотать к ней (если трек сейчас играет).',
    library: 'Мои тексты', lib_empty: 'Здесь появляются сохранённые тексты.', show: 'Показать', applied: 'Выбрано для текстов этого трека',
    confirm_del: 'Удалить сохранённый текст «{t}»?', confirm_remove: 'Удалить модели «{p}»? Их можно будет скачать снова.',
    lvl_good: 'хорошо', lvl_partial: 'частично', lvl_poor: 'плохо слышно',
  },
  en: {
    segment: 'Audio segment · up to 15 min', segment_start: 'Start, s', segment_duration: 'Duration, s',
    segment_limit: 'Timings are relative to the original track.',
    segment_invalid: 'Choose a start within 24 hours and a duration from 5 to 900 seconds.',
    acoustics_cached: 'Reused the audio analysis',
    timing_edit: 'Edit timings', timing_export: 'Save .lrc', timing_exported: 'LRC file saved',
    timing_line: 'Line', timing_seconds: 'Start, s', timing_preview: 'Preview line',
    timing_file: 'Choose audio', timing_save: 'Save timings', timing_close: 'Close',
    timing_invalid: 'Enter a time from {min} to {max} s.',
    timing_play_track: 'Play this track in SoundCloud or choose an audio file.',
    timing_saved: 'Timings saved', timing_metrics: 'Stage timings and memory',
    title: 'Sync',
    models: 'Models', models_missing: 'Download the models once. They stay on this computer only, and you can delete them here.',
    get_ru: 'Download Russian', get_en: 'Download English', engine: 'Engine', lang_ru: 'Russian', lang_en: 'English',
    ready: 'Models ready', manage: 'Manage', hide: 'Hide', remove: 'Delete', download: 'Download', cancel: 'Cancel', retry: 'Retry',
    downloading: '{done} of {total}', speed: '{speed}/s', left: '~{t} left',
    disk: 'Used {used} · free {free}', folder: 'Folder', hw: 'CPU: {cores} threads ({threads} used) · RAM {ram} GB · {backend}',
    low_ram: 'This computer has {ram} GB of RAM. Analysis takes about 2 GB: close heavy apps or it may fail.',
    err_disk: 'Not enough disk space: {need} needed, {free} free.', err_network: 'No connection or the server did not answer. Check the internet and press Retry.',
    err_hash: 'The file arrived damaged. Press Retry.', err_http: 'The model server returned an error: {msg}', err_cancelled: 'Download cancelled.',
    err_extract: 'Could not unpack the engine: {msg}',
    track: 'Track', now: 'Now playing', none_playing: 'Nothing is playing. Play a track or pick a file.',
    use_current: 'Current track', pick_file: 'File from computer…', file: 'File',
    text: 'Lyrics', find_text: 'Find lyrics', searching: 'Searching…', no_texts: 'Nothing found. Paste the lyrics or try another query.',
    query: 'Artist and title', search: 'Search', take: 'Use', synced_src: 'synced', plain_src: 'plain',
    paste: 'Paste the lyrics: only what is sung, line by line.',
    check_lines: '{n} {lines} · {lang}', lang_name_ru: 'Russian', lang_name_en: 'English', lang_name_uk: 'Ukrainian (treated as Russian for now)',
    lang_name_mixed: 'Russian and English',
    suspicious: 'Looks like a service line, better remove it: “{s}”',
    tips: 'How to prepare the lyrics — read before pasting',
    perf: 'Analysis can temporarily increase CPU and memory usage.',
    tip1: 'Only what is actually sung, in the same order. The closer the text, the better the timing.',
    tip2: 'Remove credits, links and headers. Labels like [Chorus] and @nick may stay, they are skipped.',
    tip3: 'Write repeats in full or mark them with (x2) at the end of a line. On the last line of a stanza (x2) repeats the whole stanza.',
    tip4: 'One line of text = one line on screen. Split very long lines.',
    tip5: 'Ad-libs in brackets like (Woo) may stay.',
    run: 'Sync', running: 'Analysing', checking_models: 'Checking models…', why_track: 'Choose a track', why_text: 'Add the lyrics (two lines at least)',
    missing_models: 'Needed: {packs}', mixed_one_model: 'One model is available. Download the second model for more accurate timing in both languages.',
    st_fetch: 'Fetching the track', st_decode: 'Preparing audio', st_runtime: 'Starting the engine', st_separate: 'Isolating vocals', st_emissions: 'Analysing vocals', st_align: 'Alignment',
    elapsed: '{t} elapsed', bg_hint: 'You can leave this tab and keep listening: it runs in the background.', wasm_note: 'The native engine did not start, using the fallback one (slower).',
    job_err: 'Failed', err_job_fetch: 'Could not fetch the track: {msg}', err_job_decode: 'Could not read the audio: {msg}',
    err_job_memory: 'Out of memory. Close heavy apps and try again.', err_job_stalled: 'The analysis stopped responding and was stopped. Try again.',
    err_job_crashed: 'The analysis process failed: {msg}', err_job_align: 'The lyrics do not fit the track. Make sure they belong to this song: {msg}',
    err_job_text: 'The lyrics are empty or too long.', err_job_packs: 'Download the models first.', err_job_busy: 'Another analysis is running.',
    err_job_cancelled: 'Analysis cancelled.', err_job_runtime: 'The engine did not start: {msg}', err_job_model: 'Model error: {msg}', err_job_internal: 'Internal error: {msg}',
    result: 'Result', rec_good: 'The model hears the vocals well. Timings are reliable.',
    rec_partial: 'The vocals are partly audible. Lines the model could not make out were placed between their neighbours (marked ⚠).',
    rec_poor: 'The vocals are barely audible (effects, distortion). Timings are approximate, check by ear.',
    unheard: 'Unclear lines: {n}', missing: 'The last lines are not in the recording and were removed: {s}',
    took: 'Done in {t}', save: 'Save', saved: 'Saved. It is already in the Lyrics tab and the full-screen view.',
    open_lyrics: 'Open lyrics', copy_lrc: 'Copy LRC', copied: 'LRC copied',
    seek_hint: 'Click a line to jump to it (when the track is playing).',
    library: 'My lyrics', lib_empty: 'Saved lyrics appear here.', show: 'Show', applied: 'Chosen for this track’s lyrics',
    confirm_del: 'Delete the saved lyrics for “{t}”?', confirm_remove: 'Delete the “{p}” models? You can download them again.',
    lvl_good: 'good', lvl_partial: 'partial', lvl_poor: 'barely audible',
  },
};

let L: Record<string, string> = STR.en;
function tr(k: string, p?: Record<string, string | number>): string {
  let s = L[k] ?? STR.en[k] ?? k;
  if (p) for (const x of Object.keys(p)) s = s.split(`{${x}}`).join(String(p[x]));
  return s;
}
function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function mb(n: number | null | undefined): string {
  if (n === null || n === undefined) return '?';
  return n >= 1e9 ? `${(n / 1e9).toFixed(1)} ГБ`.replace('ГБ', L === STR.ru ? 'ГБ' : 'GB') : `${Math.round(n / 1e6)} ${L === STR.ru ? 'МБ' : 'MB'}`;
}
function linesWord(n: number): string {
  if (L !== STR.ru) return n === 1 ? 'line' : 'lines';
  const d = n % 10, h = n % 100;
  return d === 1 && h !== 11 ? 'строка' : d >= 2 && d <= 4 && (h < 12 || h > 14) ? 'строки' : 'строк';
}
function clock(s: number): string {
  s = Math.max(0, Math.round(s));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
function ts(s: number): string {
  const centiseconds = Math.round(s * 100);
  return `${Math.floor(centiseconds / 6000)}:${((centiseconds % 6000) / 100).toFixed(2).padStart(5, '0')}`;
}


// Akar-style stroke icons (same set and weight as the rest of the app)
const ICON: Record<string, string> = {
  info: '<circle cx="12" cy="12" r="9.5"/><path d="M12 11v5.5M12 7.6v.01"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  warn: '<path d="M12 4 2.8 19.5h18.4L12 4Z"/><path d="M12 10v4.2M12 16.9v.01"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
};
function icon(name: string, cls = ''): string {
  return `<svg class="sc-akar-icon ${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICON[name]}</svg>`;
}

const CSS = `
.lsx{display:flex;flex-direction:column;gap:14px}
.lsx-card{display:flex;flex-direction:column;gap:8px;padding:0}
.lsx-card+.lsx-card{border-top:1px solid var(--sc-border);padding-top:14px}
.lsx-card[hidden]{display:none}
.lsx-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.lsx-row>.grow,.lsx-libitem>.grow{flex:1;min-width:0}
.lsx-muted{color:var(--sc-text-muted);font-size:12px}
.lsx-subtle{color:var(--sc-text-subtle);font-size:11px}
.lsx-ok{color:var(--sc-success)}.lsx-warn{color:var(--sc-warning)}.lsx-err{color:var(--sc-danger)}
.lsx-dot{width:8px;height:8px;border-radius:50%;display:inline-block;flex:0 0 8px}
.lsx-dot.good{background:var(--sc-success)}.lsx-dot.partial{background:var(--sc-warning)}.lsx-dot.poor{background:var(--sc-danger)}.lsx-dot.idle{background:var(--sc-text-subtle)}
.lsx-ellipsis{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.lsx textarea{width:100%;height:220px;resize:none;box-sizing:border-box;font:inherit;font-size:13px;line-height:1.45;padding:10px;border-radius:8px;background:var(--sc-bg);color:var(--sc-text);border:1px solid var(--sc-border)}
.lsx textarea:focus{outline:none;border-color:var(--sc-accent)}
.lsx textarea::-webkit-scrollbar{width:8px}
.lsx textarea::-webkit-scrollbar-thumb{background:rgba(255,255,255,.14);border-radius:4px}
.lsx textarea::-webkit-scrollbar-track,.lsx textarea::-webkit-scrollbar-corner{background:transparent}
.lsx-cands{display:flex;flex-direction:column;max-height:220px;overflow:auto}
.lsx-cand{display:flex;gap:10px;align-items:center;padding:8px 0;border-bottom:1px solid var(--sc-border)}
.lsx-cand:last-child{border-bottom:none}
.lsx-tips{font-size:12px;color:var(--sc-text-muted);border:1px solid rgba(var(--sc-accent-rgb),.35);border-radius:8px;background:rgba(var(--sc-accent-rgb),.06)}
.lsx-tips summary{list-style:none;display:flex;align-items:center;gap:8px;padding:9px 12px;cursor:pointer;color:var(--sc-text);font-size:13px;font-weight:600}
.lsx-tips summary::-webkit-details-marker{display:none}
.lsx-tips-i{flex:0 0 auto;width:17px;height:17px;color:var(--sc-accent)}
.lsx-tips-chev{flex:0 0 auto;width:15px;height:15px;margin-left:auto;color:var(--sc-text-muted);transition:transform .2s}
.lsx-tips[open] .lsx-tips-chev{transform:rotate(180deg)}
.lsx-ico{width:14px;height:14px;flex:0 0 auto}
.lsx-alert{display:flex;gap:8px;align-items:flex-start}
.lsx-alert .lsx-ico{margin-top:1px}
.lsx-stage{display:inline-flex;align-items:center;gap:4px}
.lsx-stage .lsx-ico{width:12px;height:12px}
.lsx-line .m{display:inline-flex;align-items:center}
.lsx-tips ul{margin:0;padding:0 14px 12px 32px;display:flex;flex-direction:column;gap:5px}
.lsx-alert{font-size:12px;line-height:1.45;padding:8px 10px;border-radius:8px;color:var(--sc-danger);background:var(--sc-danger-soft);border:1px solid rgba(231,76,60,.35)}
.lsx-stages{display:flex;gap:6px;flex-wrap:wrap}
.lsx-stage{font-size:11px;padding:3px 8px;border-radius:999px;border:1px solid var(--sc-border);color:var(--sc-text-subtle)}
.lsx-stage.done{color:var(--sc-text-muted)}
.lsx-stage.cur{color:var(--sc-text);border-color:var(--sc-accent)}
.lsx-lines{max-height:320px;overflow:auto;font-size:13px;border-top:1px solid var(--sc-border)}
.lsx-line{display:flex;gap:10px;padding:5px 2px;cursor:pointer;border-radius:6px}
.lsx-line:hover{background:var(--sc-surface-raised)}
.lsx-line .t{flex:0 0 46px;color:var(--sc-text-subtle);font-variant-numeric:tabular-nums}
.lsx-line .m{flex:0 0 14px;color:var(--sc-warning);padding-top:2px}
.lsx-line.active{background:rgba(var(--sc-accent-rgb),.14)}
.lsx-editor .lsx-row{flex-wrap:wrap}
.lsx-editor label{display:grid;gap:5px;min-width:0}
.lsx-editor select{width:100%;min-width:0}
.lsx-editor input{width:8em;font-variant-numeric:tabular-nums}
.lsx-editor [aria-invalid="true"]{border-color:var(--sc-danger)}
.lsx-editor-status:empty{display:none}
.lsx-segment label{display:grid;gap:4px;min-width:0}
.lsx-segment input{width:9em;max-width:100%}
.lsx-metrics{font-size:12px;color:var(--sc-text-muted)}
.lsx-lib{display:flex;flex-direction:column}
.lsx-libitem{display:flex;gap:10px;align-items:center;padding:8px 0;border-bottom:1px solid var(--sc-border)}
.lsx-libitem:last-child{border-bottom:none}
.lsx .sc-overlay-progress{margin:2px 0}
`;

function install(): void {
  if (window.__scLsync) return;
  const panel = document.querySelector<HTMLElement>('[data-overlay="lyricsync"]');
  const api = window.sixteenCloud;
  if (!panel || !api || typeof api.lsyncStatus !== 'function') { setTimeout(install, 700); return; }
  const root = panel;
  window.__scLsync = true;

  const st = document.createElement('style');
  st.id = 'sc-lsync-style';
  st.textContent = CSS;
  document.head.appendChild(st);

  // ---- state ----
  let status: Status | null = null;
  let track: Track | FileTrack | null = null;
  let trackHtml = '';
  let followPlayer = true;
  let installErr: { code: string; message: string; need?: number; free?: number } | null = null;
  let installPacks: PackId[] = [];
  let showManage = false;
  let job: JobInfo | null = null;
  let jobErr: { code: string; message: string } | null = null;
  let result: SyncResult | null = null;
  let starting = false;
  let jobRevision = 0;
  let library: any[] = [];
  let checkInfo: { lines: number; lang: LyricsLanguage | null; suspicious: string[] } | null = null;
  let installSpeed = 0;
  interface TimingEditor {
    id: string; saved: boolean; title: string; key: string;
    lines: Array<{ text: string; t: number }>; duration: number; index: number; file?: string;
  }
  let editor: TimingEditor | null = null;
  let previewContext: AudioContext | undefined;
  let previewAudio: AudioBufferSourceNode | null = null;
  let stopTrackPreview: (() => void) | undefined;
  let previewRevision = 0;

  root.innerHTML = `
    <div class="sc-overlay-header"><h2 id="lsx-title"></h2></div>
    <div class="sc-overlay-body lsx">
      <div class="lsx-card" id="lsx-models"></div>
      <div class="lsx-card" id="lsx-track"></div>
      <details class="lsx-card lsx-segment">
        <summary id="lsx-segment-title"></summary>
        <p class="lsx-muted" id="lsx-segment-limit"></p>
        <div class="lsx-row" style="flex-wrap:wrap">
          <label><span id="lsx-segment-start-label"></span><input class="sc-overlay-input" id="lsx-segment-start" type="number" min="0" max="86399" step="0.01" value="0"></label>
          <label><span id="lsx-segment-duration-label"></span><input class="sc-overlay-input" id="lsx-segment-duration" type="number" min="5" max="${MAX_SYNC_SECONDS}" step="0.01" value="${MAX_SYNC_SECONDS}"></label>
        </div>
      </details>
      <div class="lsx-card" id="lsx-text">
        <div class="lsx-row"><span class="sc-overlay-section-title grow" id="lsx-text-h"></span>
          <button class="sc-overlay-btn sc-overlay-btn-secondary" id="lsx-find"></button></div>
        <div class="lsx-row" id="lsx-q-row" style="display:none">
          <input class="sc-overlay-input grow" id="lsx-q"><button class="sc-overlay-btn sc-overlay-btn-secondary" id="lsx-q-go"></button></div>
        <div class="lsx-cands" id="lsx-cands"></div>
        <details class="lsx-tips"><summary>${icon('info', 'lsx-tips-i')}<span id="lsx-tips-h"></span>${icon('down', 'lsx-tips-chev')}</summary><ul id="lsx-tips"></ul></details>
        <textarea id="lsx-ta" spellcheck="false"></textarea>
        <div class="lsx-muted" id="lsx-check"></div>
      </div>
      <div class="lsx-card" id="lsx-run"></div>
      <div class="lsx-card" id="lsx-result" style="display:none"></div>
      <div class="lsx-card lsx-editor" id="lsx-editor" style="display:none"></div>
      <div class="lsx-card" id="lsx-libcard"></div>
    </div>`;
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => root.querySelector('#' + id) as T;
  const ta = $<HTMLTextAreaElement>('lsx-ta');

  function staticTexts(): void {
    $('lsx-segment-title').textContent = tr('segment');
    $('lsx-segment-limit').textContent = tr('segment_limit');
    $('lsx-segment-start-label').textContent = tr('segment_start');
    $('lsx-segment-duration-label').textContent = tr('segment_duration');
    $('lsx-title').textContent = tr('title');
    $('lsx-text-h').textContent = tr('text');
    $('lsx-find').textContent = tr('find_text');
    $<HTMLInputElement>('lsx-q').placeholder = tr('query');
    $('lsx-q-go').textContent = tr('search');
    ta.placeholder = tr('paste');
    $('lsx-tips-h').textContent = tr('tips');
    $('lsx-tips').innerHTML = ['tip1', 'tip2', 'tip3', 'tip4', 'tip5'].map((k) => `<li>${esc(tr(k))}</li>`).join('');
  }

  // ---- now playing (same source as the Lyrics panel, so keys match) ----
  function badgeText(el: Element | null): string {
    if (!el) return '';
    const a = el.getAttribute('title');
    if (a) return a.trim();
    const v = el.querySelector('span[aria-hidden="true"]');
    if (v && v.textContent && v.textContent.trim()) return v.textContent.trim();
    return (el.textContent || '').replace(/^Current track:\s*/, '').trim();
  }
  function nowPlaying(): Track | null {
    const t = document.querySelector('.playbackSoundBadge__titleLink') as HTMLAnchorElement | null;
    if (!t) return null;
    const title = badgeText(t);
    const artist = badgeText(document.querySelector('.playbackSoundBadge__lightLink')).replace(/\s*\(@[^)]*\)\s*$/, '').trim();
    let url = '';
    try { const u = new URL(t.href, location.origin); u.search = ''; u.hash = ''; url = u.href; } catch { /* no link */ }
    if (!title || !url) return null;
    return { kind: 'sc', url, title, artist, key: `${artist}|${title}`.toLowerCase() };
  }

  // ---- models card ----
  const packName = (id: PackId) => tr(id === 'ru' || id === 'en' ? 'lang_' + id : id);
  function renderModels(): void {
    const el = $('lsx-models');
    if (!status) { el.innerHTML = `<div class="lsx-muted">…</div>`; return; }
    const by = Object.fromEntries(status.packs.map((p) => [p.id, p])) as Record<PackId, PackInfo | undefined>;
    const related = status.packs.filter((p) => p.id !== 'engine');
    const ready = by.engine?.installed && related.some((p) => p.installed);
    let h = `<div class="lsx-row"><span class="sc-overlay-section-title grow">${esc(tr('models'))}</span>`;
    if (!status.install && status.packs.some((p) => p.onDisk > 0)) h += `<button class="sc-overlay-btn sc-overlay-btn-secondary" data-a="manage" aria-expanded="${showManage}">${esc(showManage ? tr('hide') : tr('manage'))}</button>`;
    h += `</div>`;
    if (status.install) {
      const i = status.install;
      const pct = i.total ? (100 * i.done) / i.total : 0;
      const left = installSpeed > 0 ? tr('left', { t: clock((i.total - i.done) / installSpeed) }) : '';
      h += `<div class="lsx-muted">${esc(i.packs.map(packName).join(' + '))}</div>
        <div class="sc-overlay-progress" role="progressbar" aria-label="${esc(tr('models'))}" aria-valuenow="${Math.round(pct)}"><div class="sc-overlay-progress-bar" style="width:${pct.toFixed(1)}%"></div></div>
        <div class="lsx-row"><span class="lsx-muted grow">${esc(tr('downloading', { done: mb(i.done), total: mb(i.total) }))}${installSpeed ? ' · ' + esc(tr('speed', { speed: mb(installSpeed) })) : ''}${left ? ' · ' + esc(left) : ''}</span>
        <button class="sc-overlay-btn sc-overlay-btn-secondary" data-a="cancel-install">${esc(tr('cancel'))}</button></div>`;
    } else if (!ready) {
      const engineSize = by.engine?.downloadSize ?? 0;
      // The model for the interface language comes first and is the main action.
      const preferred = L === STR.ru ? 'ru' : 'en';
      const ordered = related.slice().sort((a, b) => Number(b.id === preferred) - Number(a.id === preferred));
      h += `<div class="lsx-muted">${esc(tr('models_missing'))}</div><div class="lsx-row">` + ordered.map((p, i) => {
        const size = mb(engineSize + p.downloadSize);
        const label = `${tr('get_' + p.id)} · ${size}`;
        return `<button class="sc-overlay-btn sc-overlay-btn-${i === 0 ? 'primary' : 'secondary'}" data-a="get" data-p="${p.id}">${esc(label)}</button>`;
      }).join('') + '</div>';
    } else {
      const langs = related.filter((pack) => pack.installed).map((pack) => packName(pack.id)).join(', ');
      h += `<div class="lsx-row"><span class="lsx-dot good"></span><span class="grow">${esc(tr('ready'))}: ${esc(langs)}</span></div>`;
    }
    if (installErr) {
      const k = 'err_' + installErr.code;
      const msg = STR.en[k] ? tr(k, { need: mb(installErr.need), free: mb(installErr.free), msg: installErr.message }) : installErr.message;
      h += `<div class="lsx-row"><span class="lsx-err grow">${esc(msg)}</span>${installErr.code !== 'cancelled' ? `<button class="sc-overlay-btn sc-overlay-btn-secondary" data-a="retry">${esc(tr('retry'))}</button>` : ''}</div>`;
    }
    if (status.hw.ramGb && status.hw.ramGb < 6) h += `<div class="lsx-warn" style="font-size:12px">${esc(tr('low_ram', { ram: status.hw.ramGb }))}</div>`;
    if (showManage && !status.install) {
      h += `<div class="lsx-lib">` + status.packs.map((p) => {
        const id = p.id;
        return `<div class="lsx-libitem"><span class="lsx-dot ${p.installed ? 'good' : 'idle'}"></span>
          <span class="grow">${esc(packName(id))} <span class="lsx-subtle">${esc(mb(p.installed ? p.onDisk : p.size))}</span></span>
          ${p.installed
            ? `<button class="sc-overlay-btn sc-overlay-btn-secondary" data-a="remove" data-p="${id}" ${job ? 'disabled' : ''}>${esc(tr('remove'))}</button>`
            : (id !== 'engine' ? `<button class="sc-overlay-btn sc-overlay-btn-secondary" data-a="get" data-p="${id}">${esc(tr('download'))}</button>` : '')}
        </div>`;
      }).join('') + `</div>
        <div class="lsx-subtle">${esc(tr('disk', { used: mb(status.disk.used), free: mb(status.disk.free) }))}</div>
        <div class="lsx-subtle lsx-ellipsis" title="${esc(status.disk.dir)}">${esc(tr('folder'))}: ${esc(status.disk.dir)}</div>
        <div class="lsx-subtle">${esc(tr('hw', { cores: status.hw.cores, threads: status.hw.threads, ram: status.hw.ramGb, backend: status.hw.backend === 'wasm' ? 'WebAssembly' : 'ONNX Runtime' }))}</div>`;
    }
    el.innerHTML = h;
  }

  // ---- track card ----
  function renderTrack(): void {
    if (followPlayer && !job && !starting) {
      const np = nowPlaying();
      if (np && (!track || track.kind !== 'sc' || track.url !== np.url)) {
        const changed = !!track;
        track = np;
        if (changed) { $('lsx-cands').innerHTML = ''; }
      }
    }
    const el = $('lsx-track');
    // Segment settings only mean something once there is a track to cut.
    const segment = root.querySelector<HTMLElement>('.lsx-segment');
    if (segment) segment.hidden = !track;
    let line: string;
    if (!track) line = `<span class="lsx-muted">${esc(tr('none_playing'))}</span>`;
    else if (track.kind === 'sc') line = `<span class="lsx-muted">${esc(tr('now'))}:</span> <b>${esc(track.title)}</b> <span class="lsx-muted">— ${esc(track.artist)}</span>`;
    else line = `<span class="lsx-muted">${esc(tr('file'))}:</span> <b>${esc(track.name)}</b>`;
    const busy = !!job || starting;
    const html = `<div class="sc-overlay-section-title">${esc(tr('track'))}</div>
      <div class="lsx-ellipsis">${line}</div>
      <div class="lsx-row">
        <button class="sc-overlay-btn sc-overlay-btn-secondary" data-a="current" ${busy ? 'disabled' : ''}>${esc(tr('use_current'))}</button>
        <button class="sc-overlay-btn sc-overlay-btn-secondary" data-a="file" ${busy ? 'disabled' : ''}>${esc(tr('pick_file'))}</button>
      </div>`;
    if (trackHtml !== html) {
      trackHtml = html;
      el.innerHTML = html;
    }
  }

  // ---- text ----
  let checkTimer: number | undefined;
  function scheduleCheck(): void {
    window.clearTimeout(checkTimer);
    const text = ta.value;
    checkInfo = null;
    renderCheck(); renderRun();
    checkTimer = window.setTimeout(async () => {
      const checked = await api.lsyncCheckText(text).catch(() => null);
      if (ta.value !== text) return;
      checkInfo = checked;
      renderCheck(); renderRun();
    }, 250);
  }
  function renderCheck(): void {
    const el = $('lsx-check');
    if (!checkInfo || !ta.value.trim()) { el.innerHTML = ''; return; }
    const lang = checkInfo.lang ? tr('lang_name_' + checkInfo.lang) : '';
    el.innerHTML = esc(tr('check_lines', { n: checkInfo.lines, lines: linesWord(checkInfo.lines), lang })) +
      checkInfo.suspicious.map((s) => `<div class="lsx-warn">${esc(tr('suspicious', { s }))}</div>`).join('');
  }
  async function findTexts(query?: string): Promise<void> {
    const list = $('lsx-cands');
    $('lsx-q-row').style.display = '';
    if (!track) return;
    list.innerHTML = `<div class="lsx-muted">${esc(tr('searching'))}</div>`;
    const forTrack = track;
    let items: any[] = [];
    try {
      const au = window.__scAudioElement;
      const dur = au && isFinite(au.duration) && au.duration > 1 && track.kind === 'sc' ? au.duration : undefined;
      items = await api.lyricsCandidates(track.artist, track.title, dur, query || undefined) || [];
    } catch { items = []; }
    if (track !== forTrack) return;
    items = items.filter((c) => c && c.lyrics && c.source !== 'sixteen');
    if (!items.length) { list.innerHTML = `<div class="lsx-muted">${esc(tr('no_texts'))}</div>`; return; }
    list.innerHTML = '';
    items.slice(0, 10).forEach((c) => {
      const row = document.createElement('div');
      row.className = 'lsx-cand';
      const prev = String(c.lyrics).split(/\r?\n/).filter(Boolean).slice(0, 2).join(' / ');
      row.innerHTML = `<div class="grow" style="flex:1;min-width:0"><div class="lsx-ellipsis">${esc(c.label)}</div>
        <div class="lsx-subtle">${esc(c.source)} · ${esc(c.synced ? tr('synced_src') : tr('plain_src'))}${typeof c.durationDiff === 'number' ? ' · Δ' + c.durationDiff.toFixed(0) + 's' : ''}</div>
        <div class="lsx-subtle lsx-ellipsis">${esc(prev.slice(0, 120))}</div></div>`;
      const b = document.createElement('button');
      b.className = 'sc-overlay-btn sc-overlay-btn-primary';
      b.textContent = tr('take');
      b.addEventListener('click', () => { ta.value = String(c.lyrics); scheduleCheck(); list.innerHTML = ''; });
      row.appendChild(b);
      list.appendChild(row);
    });
  }

  // ---- run card ----
  const STAGES = ['fetch', 'decode', 'separate', 'emissions', 'align'];
  function runPacks() {
    const packs = status?.packs ?? [];
    const installed = new Set(packs.filter((pack) => pack.installed).map((pack) => pack.id));
    if (!status || !checkInfo?.lang || checkInfo.lines < 2) return { missing: [] as PackId[], optional: undefined };
    const models = modelsForLyrics(checkInfo.lang, (id) => installed.has(id));
    const required: PackId[] = ['engine', ...models];
    const optional = checkInfo.lang === 'mixed' && models.length === 1 ? (models[0] === 'ru' ? 'en' : 'ru') : undefined;
    return { missing: required.filter((id) => !installed.has(id)), optional };
  }
  function renderRun(): void {
    const el = $('lsx-run');
    if (job) {
      const cur = STAGES.indexOf(job.stage === 'runtime' ? 'decode' : job.stage);
      const elapsed = job.elapsed;
      const eta = job.overall > 0.08 ? (elapsed / job.overall) * (1 - job.overall) : 0;
      const pct = job.overall * 100;
      el.innerHTML = `<div class="lsx-row"><span class="sc-overlay-section-title grow">${esc(tr('running'))}</span>
          <button class="sc-overlay-btn sc-overlay-btn-secondary" data-a="cancel-job">${esc(tr('cancel'))}</button></div>
        <div class="lsx-stages">${STAGES.map((s, i) => `<span class="lsx-stage ${i < cur ? 'done' : i === cur ? 'cur' : ''}" ${i === cur ? 'aria-current="step"' : ''}>${i < cur ? icon('check', 'lsx-ico') : ''}${esc(tr('st_' + s))}</span>`).join('')}</div>
        <div class="sc-overlay-progress" role="progressbar" aria-label="${esc(tr('running'))}" aria-valuenow="${Math.round(pct)}"><div class="sc-overlay-progress-bar" style="width:${pct.toFixed(1)}%"></div></div>
        <div class="lsx-muted">${esc(tr('elapsed', { t: clock(elapsed) }))}${eta ? ' · ' + esc(tr('left', { t: clock(eta) })) : ''}</div>
        ${job.note ? `<div class="lsx-warn" style="font-size:12px">${esc(tr('wasm_note'))}</div>` : ''}
        <div class="lsx-alert">${icon('warn', 'lsx-ico')}<span>${esc(tr('perf'))}</span></div>
        <div class="lsx-subtle">${esc(tr('bg_hint'))}</div>`;
      return;
    }
    const { missing, optional } = runPacks();
    let why = '';
    if (!status) why = tr('checking_models');
    else if (!track) why = tr('why_track');
    else if (!checkInfo?.lang || checkInfo.lines < 2) why = tr('why_text');
    else if (missing.length) why = tr('missing_models', { packs: missing.map(packName).join(', ') });
    let h = `<div class="lsx-alert">${icon('warn', 'lsx-ico')}<span>${esc(tr('perf'))}</span></div>
      <div class="lsx-row"><button class="sc-overlay-btn sc-overlay-btn-primary" data-a="run" ${why || starting ? 'disabled' : ''}>${esc(tr('run'))}</button>
      ${why ? `<span class="lsx-muted">${esc(why)}</span>` : ''}
      ${track && missing.length && !status?.install ? `<button class="sc-overlay-btn sc-overlay-btn-secondary" data-a="get-required">${esc(tr('download'))}</button>` : ''}</div>`;
    if (track && optional && !missing.length && !status?.install) {
      h += `<div class="lsx-row"><span class="lsx-muted grow">${esc(tr('mixed_one_model'))}</span>
        <button class="sc-overlay-btn sc-overlay-btn-secondary" data-a="get" data-p="${optional}">${esc(tr('get_' + optional))}</button></div>`;
    }
    if (jobErr && jobErr.code !== 'cancelled' && (jobErr.code !== 'packs' || !missing.length)) {
      const k = 'err_job_' + jobErr.code;
      h += `<div class="lsx-err" style="font-size:12px">${esc(STR.en[k] ? tr(k, { msg: jobErr.message }) : jobErr.message)}</div>`;
    } else if (jobErr?.code === 'cancelled') h += `<div class="lsx-muted">${esc(tr('err_job_cancelled'))}</div>`;
    el.innerHTML = h;
  }

  // ---- result ----
  let stopFollowing = () => {};
  function renderResult(): void {
    const el = $('lsx-result');
    stopFollowing();
    if (!result) { el.style.display = 'none'; el.innerHTML = ''; return; }
    el.style.display = '';
    const r = result.res;
    const lvl = r.recognition.level;
    const unheard = r.lines.filter((l) => l.guessed || l.match < 0.3).length;
    let h = `<div class="lsx-row"><span class="sc-overlay-section-title grow">${esc(tr('result'))}</span><span class="lsx-subtle">${esc(tr('took', { t: clock(result.took) }))}</span></div>
      <div class="lsx-ellipsis">${esc([result.artist, result.title].filter(Boolean).join(' — '))}</div>
      <div class="lsx-row"><span class="lsx-dot ${lvl}"></span><span class="grow ${lvl === 'good' ? '' : lvl === 'partial' ? 'lsx-warn' : 'lsx-err'}" style="font-size:13px">${esc(tr('rec_' + lvl))}</span></div>`;
    if (unheard && lvl !== 'poor') h += `<div class="lsx-muted">${esc(tr('unheard', { n: unheard }))}</div>`;
    if (r.missing.length) h += `<div class="lsx-warn" style="font-size:12px">${esc(tr('missing', { s: r.missing.map((m) => '«' + m.text + '»').join(', ') }))}</div>`;
    h += `<div class="lsx-row">
        <button class="sc-overlay-btn sc-overlay-btn-primary" data-a="save" ${result.saved ? 'disabled' : ''}>${esc(tr('save'))}</button>
        <button class="sc-overlay-btn sc-overlay-btn-secondary" data-a="open-lyrics">${esc(tr('open_lyrics'))}</button>
        <button class="sc-overlay-btn sc-overlay-btn-secondary" data-a="copy">${esc(tr('copy_lrc'))}</button>
        <button class="sc-overlay-btn sc-overlay-btn-secondary" data-a="edit-timing">${esc(tr('timing_edit'))}</button>
        <button class="sc-overlay-btn sc-overlay-btn-secondary" data-a="export-timing">${esc(tr('timing_export'))}</button></div>`;
    if (result.timings) {
      const metrics = Object.entries(result.timings).map(([stage, value]) => {
        const label = { decode_s: 'st_decode', runtime_s: 'st_runtime', separate_s: 'st_separate', emissions_s: 'st_emissions', align_s: 'st_align' }[stage];
        if (stage === 'acoustics_cached') return tr('acoustics_cached');
        return stage === 'peak_rss_mib' ? `RSS ${value} MiB` : `${label ? tr(label) : stage} ${value} s`;
      });
      h += `<details class="lsx-metrics"><summary>${esc(tr('timing_metrics'))}</summary>${esc(metrics.join(' · '))}</details>`;
    }
    if (result.saved) h += `<div class="lsx-ok" style="font-size:12px">${esc(tr('saved'))}</div>`;
    if (result.url) h += `<div class="lsx-subtle">${esc(tr('seek_hint'))}</div>`;
    h += `<div class="lsx-lines" id="lsx-lines">` +
      r.lines.map((l, i) => `<div class="lsx-line" data-i="${i}"><span class="t">${ts(l.start)}</span><span class="m">${l.guessed || l.match < 0.3 ? icon('warn', 'lsx-ico') : ''}</span><span>${esc(l.text)}</span></div>`).join('') + `</div>`;
    el.innerHTML = h;
    const lines = Array.from(el.querySelectorAll('.lsx-line')) as HTMLElement[];
    lines.forEach((ln) => ln.addEventListener('click', () => {
      const au = window.__scAudioElement;
      const np = nowPlaying();
      if (au && np && result && np.key === result.key) au.currentTime = Math.max(0, r.lines[Number(ln.dataset.i)].start);
    }));
    const box = $('lsx-lines');
    const container = document.getElementById('sc-overlay-container');
    let lastActive = -1;
    let timer = 0;
    const roll = () => {
      const au = window.__scAudioElement, np = nowPlaying();
      if (!au || !np || np.key !== result?.key) return;
      let k = -1;
      for (let i = 0; i < r.lines.length; i++) { if (r.lines[i].start <= au.currentTime) k = i; else break; }
      if (k === lastActive) return;
      if (lastActive >= 0 && lines[lastActive]) lines[lastActive].classList.remove('active');
      lastActive = k;
      if (k >= 0 && lines[k]) { lines[k].classList.add('active'); box.scrollTo({ top: lines[k].offsetTop - box.offsetTop - box.clientHeight / 2, behavior: 'smooth' }); }
    };
    const stop = () => { clearInterval(timer); timer = 0; };
    const update = () => {
      if (document.hidden || !root.classList.contains('active') || !container?.classList.contains('open')) { stop(); return; }
      if (!timer) {
        roll();
        timer = window.setInterval(roll, 160);
      }
    };
    const observer = new MutationObserver(update);
    observer.observe(root, { attributes: true, attributeFilter: ['class'] });
    if (container) observer.observe(container, { attributes: true, attributeFilter: ['class'] });
    document.addEventListener('visibilitychange', update);
    stopFollowing = () => { stop(); observer.disconnect(); document.removeEventListener('visibilitychange', update); };
    update();
  }

  function stopPreview(): void {
    previewRevision++;
    previewAudio?.stop();
    previewAudio = null;
    stopTrackPreview?.();
    stopTrackPreview = undefined;
  }

  function renderEditor(focus = false): void {
    const card = $('lsx-editor');
    card.style.display = editor ? '' : 'none';
    if (!editor) { card.replaceChildren(); return; }
    const draft = editor;
    card.innerHTML = `<div class="lsx-row"><span class="sc-overlay-section-title grow">${esc(tr('timing_edit'))}</span>
      <button type="button" class="sc-overlay-btn sc-overlay-btn-secondary" data-a="close-timing">${esc(tr('timing_close'))}</button></div>
      <div class="lsx-ellipsis">${esc(draft.title)}</div>
      <label>${esc(tr('timing_line'))}<select class="sc-overlay-select" id="lsx-editor-line"></select></label>
      <div class="lsx-row"><label>${esc(tr('timing_seconds'))}<input type="number" class="sc-overlay-input" step="0.01" id="lsx-editor-time" aria-describedby="lsx-editor-status"></label>
      <button type="button" class="sc-overlay-btn sc-overlay-btn-secondary" data-a="preview-timing">${esc(tr('timing_preview'))}</button>
      <button type="button" class="sc-overlay-btn sc-overlay-btn-secondary" data-a="file-timing">${esc(tr('timing_file'))}</button></div>
      <p class="lsx-editor-status lsx-muted" id="lsx-editor-status" role="status"></p>
      <div class="lsx-row"><button type="button" class="sc-overlay-btn sc-overlay-btn-primary" data-a="save-timing">${esc(tr('timing_save'))}</button>
      <button type="button" class="sc-overlay-btn sc-overlay-btn-secondary" data-a="export-timing">${esc(tr('timing_export'))}</button></div>`;
    const choice = $<HTMLSelectElement>('lsx-editor-line');
    const time = $<HTMLInputElement>('lsx-editor-time');
    draft.lines.forEach((line, index) => choice.add(new Option(`${ts(line.t)}  ${line.text}`, String(index))));
    choice.value = String(draft.index);
    time.value = draft.lines[draft.index].t.toFixed(2);
    choice.addEventListener('change', () => {
      if (!readEditorTime()) { choice.value = String(draft.index); return; }
      stopPreview();
      draft.index = Number(choice.value);
      time.value = draft.lines[draft.index].t.toFixed(2);
    });
    time.addEventListener('blur', () => { readEditorTime(); });
    if (focus) { card.scrollIntoView({ block: 'nearest' }); choice.focus({ preventScroll: true }); }
  }

  function readEditorTime(): boolean {
    if (!editor) return false;
    const time = $<HTMLInputElement>('lsx-editor-time');
    const min = editor.lines[editor.index - 1]?.t ?? 0;
    const max = editor.lines[editor.index + 1]?.t ?? editor.duration;
    const value = time.valueAsNumber;
    const old = editor.lines[editor.index].t;
    const unchanged = time.value === old.toFixed(2);
    const valid = unchanged || (Number.isFinite(value) && value >= min && value <= max);
    time.setAttribute('aria-invalid', String(!valid));
    $('lsx-editor-status').textContent = valid ? '' : tr('timing_invalid', { min: String(min), max: String(max) });
    if (!valid) return false;
    if (!unchanged) editor.lines[editor.index].t = value;
    $<HTMLSelectElement>('lsx-editor-line').options[editor.index].text = `${ts(editor.lines[editor.index].t)}  ${editor.lines[editor.index].text}`;
    return true;
  }

  async function playLine(): Promise<void> {
    if (!editor || !readEditorTime()) return;
    stopPreview();
    const revision = previewRevision;
    const draft = editor, time = draft.lines[draft.index].t;
    if (draft.file) {
      previewContext ??= new AudioContext();
      await previewContext.resume();
      const data = await api.lsyncPreview(draft.file, time);
      if (previewRevision !== revision) return;
      const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
      const buffer = await previewContext.decodeAudioData(bytes.buffer);
      if (previewRevision !== revision) return;
      const source = previewContext.createBufferSource();
      source.buffer = buffer;
      source.connect(previewContext.destination);
      source.addEventListener('ended', () => {
        source.disconnect();
        if (previewAudio === source) previewAudio = null;
      }, { once: true });
      previewAudio = source;
      source.start();
      return;
    }
    const audio = window.__scAudioElement || document.querySelector('audio');
    if (!audio || nowPlaying()?.key !== draft.key) {
      $('lsx-editor-status').textContent = tr('timing_play_track');
      return;
    }
    audio.currentTime = time;
    const onTime = () => {
      if (nowPlaying()?.key !== draft.key) stopPreview();
      else if (audio.currentTime >= time + 4) stopPreview();
    };
    audio.addEventListener('timeupdate', onTime);
    stopTrackPreview = () => {
      audio.removeEventListener('timeupdate', onTime);
      if (nowPlaying()?.key === draft.key) audio.pause();
    };
    await audio.play();
  }

  // ---- library ----
  async function loadLibrary(): Promise<void> {
    try { library = await api.lsyncLibrary() || []; } catch { library = []; }
    renderLibrary();
  }
  function renderLibrary(): void {
    const el = $('lsx-libcard');
    let h = `<div class="sc-overlay-section-title">${esc(tr('library'))}${library.length ? ` (${library.length})` : ''}</div>`;
    if (!library.length) h += `<div class="lsx-muted">${esc(tr('lib_empty'))}</div>`;
    else h += `<div class="lsx-lib">` + library.slice(0, 100).map((e) => `<div class="lsx-libitem">
        ${e.recognition ? `<span class="lsx-dot ${esc(e.recognition.level)}" title="${esc(tr('lvl_' + e.recognition.level))}"></span>` : ''}
        <div style="flex:1;min-width:0"><div class="lsx-ellipsis">${esc(e.title)}${e.artist ? ` <span class="lsx-muted">— ${esc(e.artist)}</span>` : ''}</div>
          <div class="lsx-subtle">${esc(new Date(e.createdAt).toLocaleString())} · ${esc(e.lang === 'mixed' ? tr('lang_name_mixed') : e.lang)} · ${e.lineCount}</div></div>
        <button class="sc-overlay-btn sc-overlay-btn-secondary" data-a="lib-show" data-id="${esc(e.id)}">${esc(tr('show'))}</button>
        ${e.recognition ? `<button class="sc-overlay-btn sc-overlay-btn-secondary" data-a="edit-saved" data-id="${esc(e.id)}">${esc(tr('timing_edit'))}</button>` : ''}
        <button class="sc-overlay-btn sc-overlay-btn-secondary" data-a="lib-del" data-id="${esc(e.id)}" aria-label="${esc(tr('remove'))}">${icon('x', 'lsx-ico')}</button>
      </div>`).join('') + `</div>`;
    el.innerHTML = h;
  }

  // ---- rail mark while busy ----
  function railDot(): void {
    const icon = document.querySelector('#sc-overlay-rail .sc-nav-item[data-target="lyricsync"] .sc-nav-icon');
    if (!icon) return;
    let dot = icon.querySelector('.sc-nav-dot');
    const state = job || status?.install ? 'busy' : '';
    if (!state) { dot?.remove(); return; }
    if (!dot) { dot = document.createElement('span'); dot.setAttribute('aria-hidden', 'true'); icon.appendChild(dot); }
    dot.className = 'sc-nav-dot sc-nav-dot-busy';
  }

  function renderAll(): void { renderModels(); renderTrack(); renderRun(); renderResult(); renderLibrary(); railDot(); }

  async function refreshStatus(): Promise<void> {
    const revision = jobRevision;
    try { status = await api.lsyncStatus(); } catch { return; }
    if (revision === jobRevision) {
      const nextJob = status?.job ?? null;
      if (job?.id !== nextJob?.id) {
        job = nextJob;
        renderTrack();
      }
      const last = status?.last ?? null;
      if (result?.id !== last?.id || result?.saved !== last?.saved) {
        result = last;
        renderResult();
      }
    }
    renderModels(); renderRun(); railDot();
  }

  // ---- actions ----
  root.addEventListener('click', async (e) => {
    const b = (e.target as HTMLElement).closest('[data-a]') as HTMLElement | null;
    if (!b || (b as HTMLButtonElement).disabled) return;
    const a = b.dataset.a, p = b.dataset.p as PackId | undefined;
    try {
      if ((a === 'get' && p) || a === 'get-required') {
        installErr = null;
        installPacks = p ? ['engine', p] : runPacks().missing;
        if (!installPacks.length) return;
        await api.lsyncInstall(installPacks);
        await refreshStatus();
      } else if (a === 'retry') {
        installErr = null;
        await api.lsyncInstall(installPacks);
        await refreshStatus();
      } else if (a === 'cancel-install') {
        await api.lsyncCancelInstall();
      } else if (a === 'manage') {
        showManage = !showManage; renderModels();
      } else if (a === 'remove' && p) {
        if (!confirm(tr('confirm_remove', { p: packName(p) }))) return;
        await api.lsyncRemove(p);
        await refreshStatus();
      } else if (a === 'current') {
        followPlayer = true; track = null; renderTrack(); renderRun();
      } else if (a === 'file') {
        const f = await api.lsyncPickFile();
        if (f) {
          followPlayer = false;
          const base = String(f.name).replace(/\.[^.]+$/, '');
          const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(base);
          const artist = m ? m[1] : '', title = m ? m[2] : base;
          track = { kind: 'file', path: f.path, name: f.name, title, artist, key: `${artist}|${title}`.toLowerCase() };
          $('lsx-cands').innerHTML = '';
          renderTrack(); renderRun();
        }
      } else if (a === 'run') {
        if (!track || starting || job) return;
        let segment: SyncSegment;
        try {
          segment = readSyncSegment({
            start: $<HTMLInputElement>('lsx-segment-start').valueAsNumber,
            duration: $<HTMLInputElement>('lsx-segment-duration').valueAsNumber,
          });
        } catch { window.__scToast?.(tr('segment_invalid')); return; }
        jobErr = null;
        starting = true;
        renderTrack(); renderRun();
        const source = track.kind === 'sc'
          ? { kind: 'sc', url: track.url, title: track.title, artist: track.artist }
          : { kind: 'file', path: track.path, title: track.title, artist: track.artist };
        try {
          const r = await api.lsyncStart({ source, text: ta.value, segment });
          if (r?.error) jobErr = r.error;
          if (!r?.error || r.error.code === 'packs') await refreshStatus();
        } finally {
          starting = false;
          renderTrack(); renderRun();
        }
      } else if (a === 'cancel-job') {
        await api.lsyncCancel();
      } else if (a === 'save' && result) {
        const saving = result;
        await api.lsyncSave({ id: saving.id, title: saving.title, artist: saving.artist, key: saving.key, url: saving.url });
        saving.saved = true;
        if (result === saving) renderResult();
        window.__scLyricsRefresh?.();
        await loadLibrary();
      } else if (a === 'open-lyrics') {
        (document.querySelector('#sc-overlay-rail .sc-nav-item[data-target="lyrics"]') as HTMLElement | null)?.click();
      } else if (a === 'copy' && result) {
        await navigator.clipboard.writeText(result.lrc);
        window.__scToast?.(tr('copied'));
      } else if (a === 'edit-timing' && result) {
        stopPreview();
        editor = { id: result.id, saved: false, title: result.title, key: result.key, duration: result.res.duration,
          index: 0, lines: result.res.lines.map(line => ({ t: line.start, text: line.text })),
          file: !result.url && track?.kind === 'file' && track.key === result.key ? track.path : undefined };
        if (editor.lines.length) renderEditor(true);
      } else if (a === 'edit-saved') {
        const entry = await api.lsyncGet(b.dataset.id);
        if (!entry?.lines?.length) return;
        stopPreview();
        editor = { id: entry.id, saved: true, title: entry.title, key: entry.key, duration: entry.duration,
          index: 0, lines: entry.lines.map((line: { t: number; text: string }) => ({ t: line.t, text: line.text })) };
        renderEditor(true);
      } else if (a === 'close-timing') {
        stopPreview();
        editor = null;
        renderEditor();
      } else if (a === 'preview-timing') {
        await playLine();
      } else if (a === 'file-timing' && editor) {
        const draft = editor;
        const file = await api.lsyncPickFile();
        if (file && editor === draft) {
          draft.file = file.path;
          $('lsx-editor-status').textContent = file.name;
        }
      } else if (a === 'save-timing' && editor && readEditorTime()) {
        const draft = editor;
        const starts = draft.lines.map(line => line.t);
        let saved;
        if (draft.saved) saved = await api.lsyncEditSaved(draft.id, starts);
        else if (result?.id === draft.id) saved = await api.lsyncSave({ ...result, starts });
        if (!saved) return;
        if (saved.view && result?.id === saved.view.id) { result = saved.view; renderResult(); }
        if (editor === draft) $('lsx-editor-status').textContent = tr('timing_saved');
        window.__scLyricsRefresh?.();
        await loadLibrary();
      } else if (a === 'export-timing') {
        const useEditor = b.closest('#lsx-editor') && editor;
        if (useEditor && !readEditorTime()) return;
        const id = useEditor ? useEditor.id : result?.id;
        if (id && await api.lsyncExport(id, !!(useEditor && useEditor.saved), useEditor ? useEditor.lines.map(line => line.t) : undefined)) {
          window.__scToast?.(tr('timing_exported'));
        }
      } else if (a === 'lib-show') {
        const e2 = await api.lsyncGet(b.dataset.id);
        if (e2) {
          const lyrics = e2.lrc ? e2.lines.map((l: ResultLine) => l.text).join('\n') : e2.text;
          await api.lyricsPref('setChoice', e2.key, { lyrics, syncedLyrics: e2.lrc, source: 'sixteen' });
          window.__scLyricsRefresh?.();
          window.__scToast?.(tr('applied'));
          const np = nowPlaying();
          if (np && np.key === e2.key) (document.querySelector('#sc-overlay-rail .sc-nav-item[data-target="lyrics"]') as HTMLElement | null)?.click();
        }
      } else if (a === 'lib-del') {
        const ent = library.find((x) => x.id === b.dataset.id);
        if (!confirm(tr('confirm_del', { t: ent ? ent.title : '' }))) return;
        library = await api.lsyncDelete(b.dataset.id) || [];
        window.__scLyricsRefresh?.();
        renderLibrary();
        await refreshStatus();
      }
    } catch (err: any) {
      window.__scToast?.(String(err?.message || err));
    }
  });
  $('lsx-find').addEventListener('click', () => { void findTexts(); });
  $('lsx-q-go').addEventListener('click', () => { void findTexts($<HTMLInputElement>('lsx-q').value.trim()); });
  $<HTMLInputElement>('lsx-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') void findTexts($<HTMLInputElement>('lsx-q').value.trim()); });
  ta.addEventListener('input', scheduleCheck);

  // ---- events from the main process ----
  let lastSpeedT = 0;
  api.onLsyncEvent((ev: any) => {
    if (!ev || typeof ev !== 'object') return;
    if (ev.kind === 'install') {
      if (status) status.install = { packs: status.install?.packs || [], done: ev.done, total: ev.total, speed: ev.speed };
      if (Date.now() - lastSpeedT > 1000 && ev.speed > 0) { installSpeed = installSpeed ? installSpeed * 0.7 + ev.speed * 0.3 : ev.speed; lastSpeedT = Date.now(); }
      if (!status?.install?.packs.length) void refreshStatus(); else { renderModels(); railDot(); }
    } else if (ev.kind === 'install-done') {
      installSpeed = 0; installErr = null; void refreshStatus().then(() => renderRun());
    } else if (ev.kind === 'install-error') {
      installSpeed = 0; installErr = { code: ev.code, message: ev.message, need: ev.need, free: ev.free }; void refreshStatus();
    } else if (ev.kind === 'job') {
      jobRevision++;
      if (result && result.id !== ev.id) {
        result = null; renderResult();
        if (editor && !editor.saved) { stopPreview(); editor = null; renderEditor(); }
      }
      job = { id: ev.id, stage: ev.stage, overall: ev.overall, elapsed: ev.elapsed, note: ev.note || job?.note };
      renderTrack(); renderRun(); railDot();
    } else if (ev.kind === 'job-done') {
      jobRevision++;
      result = ev.view;
      job = null; jobErr = null;
      renderAll();
    } else if (ev.kind === 'job-error') {
      jobRevision++;
      job = null; jobErr = { code: ev.code, message: ev.message };
      renderTrack(); renderRun(); railDot();
    }
  });

  // ---- language, first paint, light polling while visible ----
  api.storeGet('language').then((lang: unknown) => {
    L = lang === 'ru' ? STR.ru : STR.en;
    staticTexts(); renderAll();
  }).catch(() => { staticTexts(); renderAll(); });
  staticTexts();
  void refreshStatus().then(() => renderAll());
  void loadLibrary();
  window.setInterval(() => {
    if (document.hidden || !root.classList.contains('active')) return;
    if (!job) {
      const previous = track;
      renderTrack();
      if (track !== previous) renderRun();
    }
    if (job) { job.elapsed += 1; renderRun(); }
  }, 1000);
  new MutationObserver(() => {
    if (root.classList.contains('active')) { void refreshStatus(); renderTrack(); renderRun(); }
    else stopPreview();
  })
    .observe(root, { attributes: true, attributeFilter: ['class'] });
  const overlay = document.getElementById('sc-overlay-container');
  if (overlay) new MutationObserver(() => { if (!overlay.classList.contains('open')) stopPreview(); })
    .observe(overlay, { attributes: true, attributeFilter: ['class'] });
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopPreview(); });
}

install();
export {};
