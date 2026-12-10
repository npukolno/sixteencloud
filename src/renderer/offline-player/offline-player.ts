import type { PlayerSnapshot } from '../../shared/types';

interface OfflineTrack { id: string; title: string; artist: string; pinned: boolean }
interface OfflineLibrary { tracks: OfflineTrack[]; strings: Record<string, string>; language: string; light: boolean; antiDpi: boolean }
declare global {
  interface Window {
    offlinePlayer: {
      report(state: PlayerSnapshot): void;
      onCommand(callback: (command: string, value?: number) => void): void;
      setPinned(id: string, pinned: boolean): Promise<boolean>;
      retryConnection(): Promise<boolean>;
      enableAntiDpi(): Promise<boolean>;
    };
  }
}

const heading = document.querySelector<HTMLElement>('#heading')!;
const list = document.querySelector<HTMLUListElement>('#tracks')!;
const empty = document.querySelector<HTMLElement>('#empty')!;
const current = document.querySelector<HTMLElement>('#now-playing')!;
const status = document.querySelector<HTMLElement>('#status')!;
const audio = document.querySelector<HTMLAudioElement>('audio')!;
const previous = document.querySelector<HTMLButtonElement>('#previous')!;
const next = document.querySelector<HTMLButtonElement>('#next')!;
const search = document.querySelector<HTMLInputElement>('#search')!;
const connection = document.querySelector<HTMLElement>('#connection')!;
const connectionNote = document.querySelector<HTMLElement>('#connection-note')!;
const reconnect = document.querySelector<HTMLButtonElement>('#reconnect')!;
const antiDpi = document.querySelector<HTMLButtonElement>('#antidpi')!;
let antiDpiOn = true;
let tracks: OfflineTrack[] = [];
let strings: Record<string, string> = {};
let selected = -1;
let loaded = false;
let initialId = location.hash.slice(1);
let disconnected = new URLSearchParams(location.search).has('disconnected');
let lastSample = '';
let priorVolume = 1;

function updateSelection(): void {
  previous.disabled = selected <= 0;
  next.disabled = selected < 0 || selected >= tracks.length - 1;
  list.querySelectorAll<HTMLButtonElement>('button.track').forEach(button => {
    if (button.dataset.id === tracks[selected]?.id) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  });
}

function play(index: number): void {
  const track = tracks[index];
  if (!track) return;
  selected = index;
  status.textContent = '';
  current.textContent = [track.title, track.artist].filter(Boolean).join(' — ');
  const source = `/audio/${track.id}`;
  if (audio.getAttribute('src') !== source) audio.src = source;
  else if (audio.ended) audio.currentTime = 0;
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = new MediaMetadata({ title: track.title, artist: track.artist });
  updateSelection();
  void audio.play().catch(error => {
    if (error.name !== 'AbortError' && selected === index) status.textContent = strings['offline.play_error'];
  });
}

function updateConnection(): void {
  connection.hidden = !disconnected;
  connectionNote.textContent = strings['offline.network_unavailable'];
  reconnect.textContent = strings['offline.reconnect'];
  antiDpi.textContent = strings['offline.enable_antidpi'];
  antiDpi.hidden = antiDpiOn;
}

function renderTracks(): void {
  const query = search.value.trim().toLocaleLowerCase();
  const matching = tracks.filter(track => `${track.title} ${track.artist}`.toLocaleLowerCase().includes(query));
  empty.textContent = strings[tracks.length ? 'offline.no_results' : 'offline.no_cached'];
  empty.hidden = matching.length > 0;
  list.replaceChildren(...matching.map(track => {
    const item = document.createElement('li');
    const button = document.createElement('button');
    const name = document.createElement('span');
    const artist = document.createElement('small');
    const pin = document.createElement('button');
    item.className = 'library-row';
    button.className = 'track';
    button.type = 'button';
    button.dataset.id = track.id;
    name.textContent = track.title;
    artist.textContent = track.artist;
    button.append(name, artist);
    button.addEventListener('click', () => play(tracks.indexOf(track)));
    pin.type = 'button';
    pin.className = 'pin';
    pin.dataset.id = track.id;
    pin.textContent = strings[track.pinned ? 'offline.pinned' : 'offline.pin'];
    pin.setAttribute('aria-pressed', String(track.pinned));
    pin.setAttribute('aria-label', `${strings[track.pinned ? 'offline.unpin' : 'offline.pin']} · ${track.title}`);
    pin.addEventListener('click', async () => {
      try {
        pin.disabled = true;
        if (await window.offlinePlayer.setPinned(track.id, !track.pinned)) {
          await loadLibrary();
          list.querySelector<HTMLElement>(`.pin[data-id="${CSS.escape(track.id)}"]`)?.focus();
        }
      } catch { showLibraryError(); }
      finally { pin.disabled = false; }
    });
    item.append(button, pin);
    return item;
  }));
  updateSelection();
}

function report(force = false): void {
  const track = tracks[selected];
  const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
  const isPlaying = !!track && !audio.paused && !audio.ended;
  const signature = JSON.stringify([track?.id, isPlaying, audio.currentTime > 0.25, Math.floor(audio.currentTime / 4), duration, audio.volume, audio.muted]);
  if (!force && signature === lastSample) return;
  lastSample = signature;
  window.offlinePlayer.report({
    trackId: track?.id || '', trackUrl: '', title: track?.title || '', artist: track?.artist || '', artworkUrl: '',
    duration, currentTime: audio.currentTime, position: audio.currentTime, isPlaying, isLiked: false,
    volume: audio.muted ? 0 : audio.volume, playbackRate: audio.playbackRate,
  });
}

function command(action: string, value = 0): void {
  if (action === 'disconnected') { disconnected = true; updateConnection(); }
  else if (action === 'next') play(selected + 1);
  else if (action === 'prev') play(selected - 1);
  else if (action === 'pause' || (action === 'play-pause' && !audio.paused)) audio.pause();
  else if (action === 'play' || action === 'play-pause') play(Math.max(0, selected));
  else if (action === 'mute') {
    if (!audio.volume) audio.volume = priorVolume;
    else audio.muted = !audio.muted;
  } else if (action === 'volume' || action === 'volume-step') {
    audio.muted = false;
    audio.volume = Math.max(0, Math.min(1, (action === 'volume-step' ? audio.volume : 0) + value / 100));
    if (audio.volume > 0) priorVolume = audio.volume;
  } else if (Number.isFinite(audio.duration) && (action === 'seek' || action === 'seek-by')) {
    audio.currentTime = Math.max(0, Math.min(audio.duration, action === 'seek' ? value * audio.duration : audio.currentTime + value));
  }
}

async function loadLibrary(): Promise<void> {
  const response = await fetch('/library.json');
  if (!response.ok) throw new Error('Offline library is unavailable');
  const data: OfflineLibrary = await response.json();
  const priorId = tracks[selected]?.id;
  strings = data.strings;
  tracks = data.tracks;
  antiDpiOn = data.antiDpi;
  selected = tracks.findIndex(track => track.id === priorId);
  heading.textContent = strings['offline.title'];
  document.title = strings['offline.title'];
  document.documentElement.lang = data.language;
  document.documentElement.classList.toggle('light', data.light);
  search.placeholder = strings['offline.search'];
  search.setAttribute('aria-label', strings['offline.search']);
  updateConnection();
  previous.textContent = strings['offline.previous'];
  next.textContent = strings['offline.next'];
  if (selected < 0) {
    current.textContent = strings['offline.play_prompt'];
    if (audio.hasAttribute('src')) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
  }
  renderTracks();
}

function showLibraryError(): void {
  status.textContent = strings['offline.play_error'] || 'Could not open the offline library.';
}

window.addEventListener('offline-select', event => {
  initialId = (event as CustomEvent<string>).detail;
  if (loaded) void loadLibrary().then(() => play(tracks.findIndex(track => track.id === initialId))).catch(showLibraryError);
});
previous.addEventListener('click', () => play(selected - 1));
next.addEventListener('click', () => play(selected + 1));
search.addEventListener('input', renderTracks);
async function retry(attempt: () => Promise<boolean>): Promise<void> {
  reconnect.disabled = antiDpi.disabled = true;
  connectionNote.textContent = strings['offline.reconnecting'];
  try {
    if (await attempt()) { disconnected = false; updateConnection(); }
    else connectionNote.textContent = strings['offline.reconnect_failed'];
  } catch { connectionNote.textContent = strings['offline.reconnect_failed']; }
  finally { reconnect.disabled = antiDpi.disabled = false; }
}
reconnect.addEventListener('click', () => void retry(() => window.offlinePlayer.retryConnection()));
antiDpi.addEventListener('click', () => {
  antiDpiOn = true;
  antiDpi.hidden = true;
  void retry(() => window.offlinePlayer.enableAntiDpi());
});
window.offlinePlayer.onCommand(command);
for (const event of ['play', 'pause', 'ended', 'loadedmetadata', 'seeked', 'volumechange', 'timeupdate']) {
  audio.addEventListener(event, () => report(event !== 'timeupdate'));
}
if ('mediaSession' in navigator) {
  for (const [handler, action] of [['play', 'play'], ['pause', 'pause'], ['stop', 'pause'], ['nexttrack', 'next'], ['previoustrack', 'prev']] as const) {
    navigator.mediaSession.setActionHandler(handler, () => command(action));
  }
}
audio.addEventListener('ended', () => play(selected + 1));
audio.addEventListener('error', showLibraryError);
void loadLibrary().then(() => {
  loaded = true;
  if (initialId) play(tracks.findIndex(track => track.id === initialId));
}).catch(showLibraryError);

export {};
