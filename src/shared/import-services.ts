// Music services the import panel can sign in to. Sign-in happens in the
// service's own page inside a separate window (we never see the password);
// the library pages are then read from that window like any other page.

export interface ImportService {
  id: string;
  name: string;
  /** Brand background and foreground for the connect button. */
  color: string;
  ink: string;
  /** 24x24 glyph, used when there is no brand icon file. */
  logo: string;
  /** Official icon in assets/brands, shown instead of the glyph. */
  icon?: string;
  /** Background behind the icon or glyph, and the glyph colour (default: ink). */
  logoBg?: string;
  logoInk?: string;
  loginUrl: string;
  likesUrl: string;
  playlistsUrl: string;
  /** A cookie that exists only while signed in (omitted when we cannot tell). */
  session?: { url: string; name: string };
}

export const IMPORT_SERVICES: readonly ImportService[] = [
  {
    id: 'yandex', name: 'Яндекс Музыка', color: '#FFCC00', ink: '#000000', icon: 'yandex.svg', logoBg: '#000000',
    logo: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M10 16.5V8l6-1.5v8" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="8.6" cy="16.6" r="1.8" fill="currentColor"/><circle cx="14.6" cy="15" r="1.8" fill="currentColor"/>',
    loginUrl: 'https://passport.yandex.ru/auth?retpath=https%3A%2F%2Fmusic.yandex.ru%2F',
    likesUrl: 'https://music.yandex.ru/collection/likes', playlistsUrl: 'https://music.yandex.ru/collection/playlists',
    session: { url: 'https://yandex.ru', name: 'Session_id' },
  },
  {
    id: 'vk', name: 'VK Музыка', color: '#0077FF', ink: '#FFFFFF',
    logo: '<path fill="currentColor" d="M12.8 17.2C6.9 17.2 3.5 13.1 3.4 6.4h3c.1 4.9 2.2 7 3.9 7.4V6.4h2.8v4.2c1.7-.2 3.5-2.1 4.1-4.2H20c-.5 2.6-2.4 4.5-3.8 5.3 1.4.6 3.6 2.4 4.4 5.5h-3.1c-.7-2.1-2.3-3.7-4.5-3.9v3.9z"/>',
    loginUrl: 'https://m.vk.com/login', likesUrl: 'https://m.vk.com/audio', playlistsUrl: 'https://m.vk.com/audio?section=playlists',
    session: { url: 'https://vk.com', name: 'remixsid' },
  },
  {
    id: 'spotify', name: 'Spotify', color: '#1DB954', ink: '#000000', logoInk: '#FFFFFF',
    logo: '<circle cx="12" cy="12" r="9.5" fill="currentColor"/><path d="M7 9.4c3.6-1.1 7.6-.8 10.4.9M7.6 12.4c3-.8 6.2-.5 8.6.9M8.2 15.2c2.4-.6 4.7-.4 6.6.7" fill="none" stroke="#1DB954" stroke-width="1.7" stroke-linecap="round"/>',
    loginUrl: 'https://accounts.spotify.com/login?continue=https%3A%2F%2Fopen.spotify.com%2Fcollection%2Ftracks',
    likesUrl: 'https://open.spotify.com/collection/tracks', playlistsUrl: 'https://open.spotify.com/collection/playlists',
    session: { url: 'https://open.spotify.com', name: 'sp_dc' },
  },
  {
    id: 'youtube', name: 'YouTube Music', color: '#FF0033', ink: '#FFFFFF', icon: 'youtube.svg',
    logo: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="5.4" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10.6 9.6v4.8l4-2.4z" fill="currentColor"/>',
    loginUrl: 'https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fmusic.youtube.com%2F',
    likesUrl: 'https://music.youtube.com/playlist?list=LM', playlistsUrl: 'https://music.youtube.com/library/playlists',
    session: { url: 'https://www.youtube.com', name: 'SAPISID' },
  },
  {
    id: 'deezer', name: 'Deezer', color: '#A238FF', ink: '#FFFFFF', icon: 'deezer.svg', logoBg: '#FFFFFF',
    logo: '<path fill="currentColor" d="M3 16h3.2v2.2H3zm4.2 0h3.2v2.2H7.2zm4.2 0h3.2v2.2h-3.2zm4.2 0H19v2.2h-3.4zM7.2 12.6h3.2v2.2H7.2zm4.2 0h3.2v2.2h-3.2zm4.2 0H19v2.2h-3.4zm-4.2-3.4h3.2v2.2h-3.2zm4.2 0H19v2.2h-3.4zm0-3.4H19V8h-3.4z"/>',
    loginUrl: 'https://account.deezer.com/login/', likesUrl: 'https://www.deezer.com/profile/me/loved', playlistsUrl: 'https://www.deezer.com/profile/me/playlists',
    session: { url: 'https://www.deezer.com', name: 'arl' },
  },
  {
    id: 'apple', name: 'Apple Music', color: '#FA2D48', ink: '#FFFFFF', icon: 'apple.svg',
    logo: '<path d="M9.5 17V7.2l9-2v9.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="7.4" cy="17.2" r="2.2" fill="currentColor"/><circle cx="16.4" cy="15.2" r="2.2" fill="currentColor"/>',
    loginUrl: 'https://music.apple.com/login', likesUrl: 'https://music.apple.com/library/songs', playlistsUrl: 'https://music.apple.com/library/all-playlists/',
  },
  {
    id: 'zvuk', name: 'Звук', color: '#00D074', ink: '#FFFFFF', icon: 'zvuk.svg',
    logo: '<path d="M4 12h2M8 8v8M12 5v14M16 8v8M20 12h-2" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',
    loginUrl: 'https://zvuk.com/login', likesUrl: 'https://zvuk.com/collection', playlistsUrl: 'https://zvuk.com/collection/playlists',
  },
];

export function importService(id: unknown): ImportService | undefined {
  return IMPORT_SERVICES.find(service => service.id === id);
}
