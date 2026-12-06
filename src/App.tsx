import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { sfx } from './audio/sfx';
import { AboutScreen } from './screens/AboutScreen';
import { AnalyzeScreen } from './screens/AnalyzeScreen';
import { MainMenu } from './screens/MainMenu';
import { PlayScreen, type PlayResult } from './screens/play/PlayScreen';
import { ResultsScreen } from './screens/ResultsScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { SongSelect } from './screens/SongSelect';
import { TitleScreen } from './screens/TitleScreen';
import { YouTubeAddScreen } from './screens/youtube/YouTubeAddScreen';
import { getSong, loadSettings, saveBest, saveSettings } from './storage/db';
import { DEFAULT_SETTINGS, type Difficulty, type ScoreSummary, type Settings, type SongRecord } from './types';
import { BeatBackground } from './ui/BeatBackground';
import { startIdleBeat } from './ui/beat';
import { ErrorBoundary } from './ui/ErrorBoundary';
import { prefersReducedMotion, SettingsContext } from './ui/SettingsContext';

export type Screen =
  | { id: 'title' }
  | { id: 'menu' }
  | { id: 'settings' }
  | { id: 'about' }
  | { id: 'songSelect'; focusSongId?: string; notice?: string }
  | { id: 'analyze'; file: File }
  | { id: 'youtube' }
  | { id: 'play'; song: SongRecord; difficulty: Difficulty; run: number }
  | { id: 'results'; song: SongRecord; difficulty: Difficulty; summary: ScoreSummary; newBest: boolean; practice: boolean };

const MENU_BPM = 100;

export function App() {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [screen, setScreen] = useState<Screen>({ id: 'title' });
  const [crashKey, setCrashKey] = useState(0);
  const loaded = useRef(false);

  useEffect(() => {
    void loadSettings().then((s) => {
      loaded.current = true;
      setSettings(s);
    });
  }, []);

  // Persist + apply settings.
  useEffect(() => {
    sfx.setVolume(settings.effectsVolume);
    if (loaded.current) void saveSettings(settings).catch(() => undefined);
  }, [settings]);

  const reduced = prefersReducedMotion(settings);
  useEffect(() => {
    const root = document.documentElement;
    root.toggleAttribute('data-reduced-motion', reduced);
    root.toggleAttribute('data-color-blind', settings.colorBlind);
  }, [reduced, settings.colorBlind]);

  // Menus get a synthetic beat; the play screen drives --beat from the song.
  const inPlay = screen.id === 'play';
  useEffect(() => (inPlay ? undefined : startIdleBeat(MENU_BPM, reduced)), [inPlay, reduced]);

  const update = useCallback((patch: Partial<Settings>) => setSettings((prev) => ({ ...prev, ...patch })), []);
  const ctx = useMemo(() => ({ settings, update }), [settings, update]);

  const go = useCallback((s: Screen) => setScreen(s), []);
  const toMenu = useCallback(() => go({ id: 'menu' }), [go]);
  const toSongs = useCallback((focusSongId?: string, notice?: string) => go({ id: 'songSelect', focusSongId, notice }), [go]);

  /** Start (or restart) a run, re-reading the record so best scores/audio are current. */
  const play = useCallback(
    (song: SongRecord, difficulty: Difficulty) => {
      void getSong(song.id)
        .catch(() => undefined)
        .then((fresh) => go({ id: 'play', song: fresh ?? song, difficulty, run: Date.now() }));
    },
    [go],
  );

  const finish = useCallback(
    async (song: SongRecord, difficulty: Difficulty, r: PlayResult) => {
      let newBest = false;
      if (!r.practice) {
        const s = r.summary;
        newBest = await saveBest(song.id, difficulty, {
          score: s.score,
          accuracy: s.accuracy,
          grade: s.grade,
          stars: s.stars,
          maxCombo: s.maxCombo,
          at: Date.now(),
        }).catch(() => false);
      }
      go({ id: 'results', song, difficulty, summary: r.summary, newBest, practice: r.practice });
    },
    [go],
  );

  let content: JSX.Element;
  switch (screen.id) {
    case 'title':
      content = <TitleScreen onStart={toMenu} />;
      break;
    case 'menu':
      content = <MainMenu onPlay={() => toSongs()} onSettings={() => go({ id: 'settings' })} onAbout={() => go({ id: 'about' })} onBack={() => go({ id: 'title' })} />;
      break;
    case 'settings':
      content = <SettingsScreen onBack={toMenu} />;
      break;
    case 'about':
      content = <AboutScreen onBack={toMenu} />;
      break;
    case 'songSelect':
      content = (
        <SongSelect
          focusSongId={screen.focusSongId}
          notice={screen.notice}
          onPlay={play}
          onAnalyze={(file) => go({ id: 'analyze', file })}
          onAddYouTube={() => go({ id: 'youtube' })}
          onBack={toMenu}
        />
      );
      break;
    case 'analyze':
      content = <AnalyzeScreen file={screen.file} onDone={(r) => toSongs(r.songId, r.notice)} onCancel={() => toSongs()} />;
      break;
    case 'youtube':
      content = <YouTubeAddScreen onDone={(songId, notice) => toSongs(songId, notice)} onCancel={() => toSongs()} />;
      break;
    case 'play': {
      const { song, difficulty } = screen;
      content = (
        <PlayScreen
          key={screen.run}
          song={song}
          difficulty={difficulty}
          onFinish={(r) => void finish(song, difficulty, r)}
          onQuit={() => toSongs(song.id)}
          onRestart={() => play(song, difficulty)}
        />
      );
      break;
    }
    case 'results': {
      const { song, difficulty } = screen;
      content = (
        <ResultsScreen
          song={song}
          difficulty={difficulty}
          summary={screen.summary}
          newBest={screen.newBest}
          practice={screen.practice}
          onPlayAgain={() => play(song, difficulty)}
          onTryLevel={(d) => play(song, d)}
          onSongSelect={() => toSongs(song.id)}
        />
      );
      break;
    }
  }

  return (
    <SettingsContext.Provider value={ctx}>
      <div className="gz-app" data-screen={screen.id}>
        {!inPlay && <BeatBackground />}
        <ErrorBoundary
          key={crashKey}
          onReset={() => {
            setCrashKey((k) => k + 1);
            go({ id: 'title' });
          }}
        >
          {content}
        </ErrorBoundary>
      </div>
    </SettingsContext.Provider>
  );
}
