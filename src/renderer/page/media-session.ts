// navigator.mediaSession handlers and metadata for the SoundCloud page, so OS
// media overlays (and Chromium's MPRIS on Linux) show the playing track.
// Bundled to dist/renderer/page/media-session.js and injected by
// src/main/page-scripts.ts.
import { SC } from '../../shared/sc-selectors';
import type { PlayerSnapshot } from '../../shared/types';

declare global {
  interface Window { __scMediaSession?: boolean; __scAudioElement?: HTMLAudioElement }
}

function click(selector: string): void {
  document.querySelector<HTMLElement>(selector)?.click();
}

function textOf(el: Element | null): string {
  return el ? (el.getAttribute('title') || el.textContent || '').trim() : '';
}

/** Artwork URL from the badge's inline background-image, upsized to 500px. */
export function artworkFromStyle(style: string): string {
  const m = style.match(/url\("?([^")]+)"?\)/);
  return m ? m[1].replace(/-(?:t\d+x\d+|large|small|badge|crop)\./, '-t500x500.') : '';
}

function parseTime(text: string): number {
  return text.trim().split(':').reduce((sum, field) => sum * 60 + (Number(field) || 0), 0);
}

function sample(): PlayerSnapshot {
  const title = document.querySelector<HTMLAnchorElement>(SC.TITLE_LINK);
  const play = document.querySelector(SC.PLAY);
  const timeline = document.querySelector(SC.TIMELINE_WRAPPER);
  const activeAudio = window.__scAudioElement;
  const audio = activeAudio && (activeAudio.isConnected || !activeAudio.paused) ? activeAudio
    : Array.from(document.querySelectorAll('audio')).find(el => !el.paused) || document.querySelector('audio');
  const number = (value: string | null | undefined) => value == null || value === '' ? NaN : Number(value);
  const firstValid = (...values: number[]) => values.find(value => Number.isFinite(value) && value >= 0) ?? 0;
  const duration = firstValid(number(timeline?.getAttribute('aria-valuemax')), audio?.duration ?? NaN, parseTime(textOf(document.querySelector(SC.TIMELINE_DURATION))));
  const position = firstValid(number(timeline?.getAttribute('aria-valuenow')), audio?.currentTime ?? NaN, parseTime(textOf(document.querySelector('.playbackTimeline__timePassed span:last-child'))));
  const volume = Math.min(1, firstValid(number(document.querySelector('.volume__sliderWrapper')?.getAttribute('aria-valuenow')), audio?.volume ?? NaN, 1));
  const artwork = artworkFromStyle(document.querySelector(SC.AVATAR_ART)?.getAttribute('style') || '') ||
    document.querySelector<HTMLImageElement>(SC.AVATAR + ' img')?.src ||
    artworkFromStyle(document.querySelector('.playControls .sc-artwork span[style]')?.getAttribute('style') || '');
  return {
    title: textOf(title).replace(/^Current track:\s*/i, ''),
    artist: textOf(document.querySelector(SC.ARTIST_LINK)), artworkUrl: artwork,
    trackUrl: title?.href || '', trackId: '',
    isPlaying: !!(audio && !audio.paused && !audio.ended) || !!play?.classList.contains('playing'),
    currentTime: position, position, duration, volume, playbackRate: audio?.playbackRate || 1,
    isLiked: !!document.querySelector(SC.LIKE)?.classList.contains('sc-button-selected'),
  };
}

function install(): void {
  if (window.__scMediaSession) return;
  window.__scMediaSession = true;
  let state = sample();
  window.__scPlayerState = () => state;
  const ms = 'mediaSession' in navigator ? navigator.mediaSession : null;
  const isPlaying = () => !!document.querySelector(SC.PLAY)?.classList.contains('playing');
  if (ms) {
    ms.setActionHandler('play', () => { if (!isPlaying()) click(SC.PLAY); });
    ms.setActionHandler('pause', () => { if (isPlaying()) click(SC.PLAY); });
    ms.setActionHandler('stop', () => { if (isPlaying()) click(SC.PLAY); });
    ms.setActionHandler('nexttrack', () => click(SC.NEXT));
    ms.setActionHandler('previoustrack', () => click(SC.PREV));
  }

  let metadataKey = '', sent = '';
  let scheduled = 0;
  let syncFallback = 0;
  let forceSend = false;
  let observedBar: Element | null = null;
  let observedVolume: Element | null = null;
  const observer = new MutationObserver(records => {
    if (records.some(record => record.type === 'childList' || (record.target as Element).closest(
      [SC.PLAY, SC.AVATAR, SC.TITLE_LINK, SC.ARTIST_LINK, SC.LIKE, '.volume__sliderWrapper'].join(','),
    ))) queue();
  });
  // The SoundCloud shell can mount or replace the entire player after dom-ready.
  // Watch for that transition separately from mutations inside the player.
  const mountObserver = new MutationObserver(() => {
    if (observedBar?.isConnected || scheduled) return;
    if (observedBar || document.querySelector(SC.PLAYER_BAR)) queue();
  });
  mountObserver.observe(document.body, { childList: true, subtree: true });
  function update(): void {
    scheduled = 0;
    const bar = document.querySelector(SC.PLAYER_BAR);
    const volume = document.querySelector('.volume__sliderWrapper');
    if (bar !== observedBar || volume !== observedVolume) {
      observer.disconnect();
      observedBar = bar;
      observedVolume = volume;
      if (bar) observer.observe(bar, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'title', 'href', 'style', 'src'] });
      if (volume) observer.observe(volume, { attributes: true, attributeFilter: ['aria-valuenow'] });
    }
    state = sample();
    const { title, artist, artworkUrl, trackUrl, duration, position, isPlaying: playing, isLiked, volume: level, playbackRate } = state;
    const metadata = JSON.stringify([title, artist, artworkUrl, trackUrl]);
    if (metadata !== metadataKey && ms) {
      metadataKey = metadata;
      ms.metadata = title ? new MediaMetadata({
        title, artist, album: 'SoundCloud',
        artwork: artworkUrl ? [{ src: artworkUrl, sizes: '500x500' }] : [],
      }) : null;
    }
    const signature = JSON.stringify([metadata, duration, playing, position > 0.25, Math.floor(position / 15), isLiked, level, playbackRate]);
    if (forceSend || sent !== signature) {
      forceSend = false;
      sent = signature;
      window.sixteenCloud?.sendTrackInfo(state);
    }
  }
  function queue(force = false): void {
    forceSend ||= force;
    if (!scheduled) scheduled = window.setTimeout(update, 80);
  }
  function fallback(): void {
    clearTimeout(syncFallback);
    syncFallback = window.setTimeout(() => { queue(); fallback(); }, document.hidden ? 10_000 : 4000);
  }
  for (const event of ['play', 'pause', 'loadedmetadata', 'durationchange', 'volumechange', 'ratechange', 'seeked', 'ended']) {
    document.addEventListener(event, e => { if (e.target instanceof HTMLAudioElement) queue(event === 'seeked'); }, true);
  }
  document.addEventListener('sixteencloud:playback-refresh', () => queue(true));
  document.addEventListener('visibilitychange', () => { queue(true); fallback(); });
  update();
  fallback();
}

install();
