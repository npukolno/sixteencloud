import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseImportText, parseImportFile, parseM3u, parsePls, parseXspf, parseItunesXml, parseJsonExport,
  scoreCandidate, rankCandidates, searchQuery, coreTitle, playlistParts, MAX_PLAYLIST_TRACKS,
} from '../dist/shared/playlist-import.js';
import {
  detectSource, parseSpotifyEmbed, parseYouTubeItems, parseJsonLd, parseVideoTitle, parseBandcamp, parseDeezerTracks,
  isoDuration, yandexTrack,
} from '../dist/shared/playlist-sources.js';

test('Exportify / TuneMyMusic CSV and plain lists', () => {
  const csv = '"Track URI","Track Name","Artist Name(s)","Album Name","Duration (ms)"\n' +
    '"spotify:track:1","Hey Jude - Remastered 2015","The Beatles","1","431333"\n' +
    '"spotify:track:2","Song, with comma","A,B","X","200000"\n';
  const parsed = parseImportText(csv, 'list');
  assert.deepEqual(parsed.tracks, [
    { title: 'Hey Jude - Remastered 2015', artist: 'The Beatles', durationMs: 431333 },
    { title: 'Song, with comma', artist: 'A,B', durationMs: 200000 },
  ]);
  const tmm = parseImportText('Track name;Artist name;Album;Playlist name\nКукла колдуна;Король и Шут;Акустический альбом;Мой плейлист\n');
  assert.equal(tmm.name, 'Мой плейлист');
  assert.deepEqual(tmm.tracks[0], { title: 'Кукла колдуна', artist: 'Король и Шут', durationMs: undefined });

  const text = parseImportText('1. Daft Punk - One More Time\nКино — Группа крови 4:45\nJust a title\n\n');
  assert.deepEqual(text.tracks, [
    { artist: 'Daft Punk', title: 'One More Time', durationMs: undefined },
    { artist: 'Кино', title: 'Группа крови', durationMs: 285000 },
    { artist: '', title: 'Just a title', durationMs: undefined },
  ]);
});

test('M3U, PLS and XSPF playlists', () => {
  const m3u = parseM3u('#EXTM3U\n#PLAYLIST:Road\n#EXTINF:215,Queen - Bohemian Rhapsody\nC:\\Music\\q.mp3\n/home/u/Music/02 - Nirvana - Lithium.flac\n');
  assert.equal(m3u.name, 'Road');
  assert.deepEqual(m3u.tracks, [
    { artist: 'Queen', title: 'Bohemian Rhapsody', durationMs: 215000 },
    { artist: 'Nirvana', title: 'Lithium' },
  ]);
  const pls = parsePls('[playlist]\nFile1=a.mp3\nTitle1=Muse - Uprising\nLength1=305\nFile2=Radiohead%20-%20Creep.mp3\nNumberOfEntries=2\n');
  assert.deepEqual(pls.tracks, [
    { artist: 'Muse', title: 'Uprising', durationMs: 305000 },
    { artist: 'Radiohead', title: 'Creep', durationMs: undefined },
  ]);
  const xspf = parseXspf('<?xml version="1.0"?><playlist version="1" xmlns="http://xspf.org/ns/0/"><title>Mix &amp; Match</title><trackList>' +
    '<track><title>Teardrop</title><creator>Massive Attack</creator><duration>330000</duration></track>' +
    '<track><location>file:///m/Portishead%20-%20Roads.mp3</location></track></trackList></playlist>');
  assert.equal(xspf.name, 'Mix & Match');
  assert.deepEqual(xspf.tracks, [
    { title: 'Teardrop', artist: 'Massive Attack', durationMs: 330000 },
    { title: 'Roads', artist: 'Portishead', durationMs: undefined },
  ]);
});

test('iTunes XML and Spotify data export JSON', () => {
  const xml = `<?xml version="1.0"?><plist version="1.0"><dict><key>Tracks</key><dict>
    <key>101</key><dict><key>Track ID</key><integer>101</integer><key>Name</key><string>Halo</string><key>Artist</key><string>Beyonc&#233;</string><key>Total Time</key><integer>261000</integer></dict>
    <key>102</key><dict><key>Track ID</key><integer>102</integer><key>Name</key><string>Other</string><key>Artist</key><string>X</string></dict>
    </dict><key>Playlists</key><array>
    <dict><key>Name</key><string>Library</string><key>Master</key><true/><key>Playlist Items</key><array><dict><key>Track ID</key><integer>101</integer></dict><dict><key>Track ID</key><integer>102</integer></dict></array></dict>
    <dict><key>Name</key><string>Favourites</string><key>Playlist ID</key><integer>5</integer><key>Playlist Items</key><array><dict><key>Track ID</key><integer>101</integer></dict></array></dict>
    </array></dict></plist>`;
  assert.deepEqual(parseItunesXml(xml), [{ name: 'Favourites', tracks: [{ title: 'Halo', artist: 'Beyoncé', durationMs: 261000 }] }]);

  const gdpr = JSON.stringify({ playlists: [
    { name: 'Gym', items: [{ track: { trackName: 'Stronger', artistName: 'Kanye West' } }, { episode: null }] },
    { name: 'Empty', items: [] },
  ] });
  assert.deepEqual(parseJsonExport(gdpr), [{ name: 'Gym', tracks: [{ title: 'Stronger', artist: 'Kanye West', durationMs: undefined }] }]);
  assert.deepEqual(parseImportFile('list.json', '[{"title":"A","artists":[{"name":"B"},{"name":"C"}]}]')[0].tracks, [{ title: 'A', artist: 'B, C', durationMs: undefined }]);
  assert.equal(parseImportFile('mix.m3u8', '#EXTM3U\n#EXTINF:1,a - b\nx.mp3').length, 1);
});

test('links are recognised per service', () => {
  assert.deepEqual(detectSource('https://open.spotify.com/intl-de/playlist/37i9dQZF1DXcBWIGoYBM5M?si=1'), { service: 'spotify', kind: 'playlist', id: '37i9dQZF1DXcBWIGoYBM5M' });
  assert.deepEqual(detectSource('https://www.deezer.com/ru/album/302127'), { service: 'deezer', kind: 'album', id: '302127' });
  assert.deepEqual(detectSource('https://music.youtube.com/playlist?list=OLAK5uy_kxyz0123456789'), { service: 'youtube', list: 'OLAK5uy_kxyz0123456789' });
  assert.deepEqual(detectSource('https://www.youtube.com/watch?v=abc&list=PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI'), { service: 'youtube', list: 'PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI' });
  assert.deepEqual(detectSource('https://music.yandex.ru/users/ya.music/playlists/1050'), { service: 'yandex', kind: 'user-playlist', owner: 'ya.music', playlistKind: '1050' });
  assert.deepEqual(detectSource('https://music.yandex.com/album/4766'), { service: 'yandex', kind: 'album', id: '4766' });
  assert.equal(detectSource('https://vk.com/music/playlist/-1_2').service, 'vk');
  assert.equal(detectSource('https://zvuk.com/playlist/123').service, 'zvuk');
  assert.equal(detectSource('https://artist.bandcamp.com/album/x').service, 'bandcamp');
  assert.equal(detectSource('https://music.apple.com/us/playlist/x/pl.123').service, 'apple');
  assert.equal(detectSource('ftp://x'), null);
  assert.equal(detectSource('not a link'), null);
});

test('service page parsers', () => {
  const spotify = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { state: { data: { entity: {
    name: 'Top', trackList: [{ title: 'DtMF', subtitle: 'Bad Bunny', duration: 237117 }] } } } } } })}</script>`;
  assert.deepEqual(parseSpotifyEmbed(spotify), { name: 'Top', tracks: [{ title: 'DtMF', artist: 'Bad Bunny', durationMs: 237117 }], limited: false });

  const yt = { contents: [{ lockupViewModel: { contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
    contentImage: { thumbnailViewModel: { overlays: [{ thumbnailBottomOverlayViewModel: { badges: [{ thumbnailBadgeViewModel: { text: '3:55' } }] } }] } },
    metadata: { lockupMetadataViewModel: { title: { content: 'BELLAKEO (Video Oficial) - Peso Pluma, Anitta' },
      metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: 'Peso Pluma', commandRuns: [{}] } }] }] } } } } } },
  { continuationItemViewModel: { continuationCommand: { innertubeCommand: { continuationCommand: { token: 'NEXT' } } } } }] };
  assert.deepEqual(parseYouTubeItems(yt), { tracks: [{ artist: 'Peso Pluma, Anitta', title: 'BELLAKEO', durationMs: 235000 }], continuation: 'NEXT' });
  assert.deepEqual(parseVideoTitle('Daft Punk - Get Lucky (Official Audio) ft. Pharrell', 'Daft Punk'), { artist: 'Daft Punk', title: 'Get Lucky ft. Pharrell' });
  assert.deepEqual(parseVideoTitle('Bohemian Rhapsody', 'Queen - Topic'), { artist: 'Queen', title: 'Bohemian Rhapsody' });

  const ld = `<script type="application/ld+json">{"@context":"https://schema.org","@type":"MusicPlaylist","name":"Хиты",
    "track":[{"@type":"MusicRecording","name":"Трек","byArtist":{"@type":"MusicGroup","name":"Группа"},"duration":"PT3M5S"}]}</script>`;
  assert.deepEqual(parseJsonLd(ld), { name: 'Хиты', tracks: [{ title: 'Трек', artist: 'Группа', durationMs: 185000 }] });
  assert.equal(isoDuration('PT1H2M3S'), 3723000);

  const bandcamp = `<div data-tralbum="${JSON.stringify({ artist: 'Band', current: { title: 'LP' }, trackinfo: [{ title: 'One', duration: 61.5 }] }).replace(/"/g, '&quot;')}"></div>`;
  assert.deepEqual(parseBandcamp(bandcamp), { name: 'LP', tracks: [{ title: 'One', artist: 'Band', durationMs: 61500 }] });
  assert.deepEqual(parseDeezerTracks({ data: [{ title: 'Hey Jude', duration: 429, artist: { name: 'The Beatles' } }] }), [{ title: 'Hey Jude', artist: 'The Beatles', durationMs: 429000 }]);
  assert.deepEqual(yandexTrack({ title: 'Song', version: 'Remix', durationMs: 1000, artists: [{ name: 'A' }, { name: 'B' }] }), { title: 'Song (Remix)', artist: 'A, B', durationMs: 1000 });
});

test('matching prefers the original over remixes, previews and wrong lengths', () => {
  const source = { title: 'Hey Jude - Remastered 2015', artist: 'The Beatles', durationMs: 431000 };
  assert.equal(coreTitle(source.title), 'Hey Jude');
  assert.equal(searchQuery({ title: 'Song (feat. X)', artist: 'Main & Other' }), 'Main Song');
  const original = { id: 1, title: 'Hey Jude', artist: 'The Beatles', url: 'https://soundcloud.com/a/1', durationMs: 430000, preview: false };
  const remix = { id: 2, title: 'Hey Jude (Nightcore Remix)', artist: 'someone', url: 'https://soundcloud.com/a/2', durationMs: 200000, preview: false };
  const preview = { ...original, id: 3, preview: true };
  const ranked = rankCandidates(source, [remix, preview, original, original]);
  assert.equal(ranked.status, 'matched');
  assert.deepEqual(ranked.candidates.map(c => c.id), [1, 3, 2]);
  assert.ok(scoreCandidate(source, remix) < 0.5);
  const wanted = { title: 'Hey Jude (Slowed + Reverb)', artist: 'The Beatles' };
  assert.ok(scoreCandidate(wanted, { ...remix, title: 'The Beatles - Hey Jude (slowed + reverb)' }) > scoreCandidate(wanted, original));
  assert.equal(rankCandidates(source, []).status, 'missing');
});

test('long imports are split into SoundCloud-sized playlists', () => {
  const ids = Array.from({ length: MAX_PLAYLIST_TRACKS + 3 }, (_, i) => i + 1);
  const parts = playlistParts('Big', ids);
  assert.deepEqual(parts.map(p => [p.title, p.ids.length]), [['Big (1)', MAX_PLAYLIST_TRACKS], ['Big (2)', 3]]);
  assert.deepEqual(playlistParts('Small', [1, 2]), [{ title: 'Small', ids: [1, 2] }]);
});
