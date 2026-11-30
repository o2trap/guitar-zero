import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { sfx } from './audio/sfx';
import { AboutScreen } from './screens/AboutScreen';
import { AnalyzeScreen } from './screens/AnalyzeScreen';
import { ChordEditor, type EditorStart } from './screens/editor/ChordEditor';
import { SheetPasteScreen } from './screens/editor/SheetPasteScreen';
import { MainMenu } from './screens/MainMenu';
import { PlayScreen, type PlayResult } from './screens/play/PlayScreen';
import { ResultsScreen } from './screens/ResultsScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { SongSelect } from './screens/SongSelect';
import { TitleScreen } from './screens/TitleScreen';
import { demoSongRecord } from './screens/tutorial/demoSong';
import type { StepId } from './screens/tutorial/steps';
import { TutorialScreen } from './screens/tutorial/TutorialScreen';
import { YouTubeAddScreen } from './screens/youtube/YouTubeAddScreen';
import { ACHIEVEMENT_LABELS, completeTutorial, DEFAULT_PROGRESS, getSong, loadProgress, loadSettings, saveBest, saveSettings, type Progress } from './storage/db';
import { DEFAULT_SETTINGS, type Difficulty, type InputMode, type ScoreSummary, type Settings, type SongRecord } from './types';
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
  /** Chord editor. `returnTo` set = opened from the pause menu: the run restarts afterwards. */
  | { id: 'editor'; song: SongRecord; startTime?: number; start?: EditorStart; returnTo?: { difficulty: Difficulty } }
  | { id: 'sheet'; song: SongRecord }
  | { id: 'tutorial'; startAt?: StepId; only?: boolean; returnTo?: 'menu' | 'settings' }
  /** `buffer` + `tutorial`: the tutorial's generated practice song. */
  | { id: 'play'; song: SongRecord; difficulty: Difficulty; run: number; buffer?: AudioBuffer; tutorial?: boolean }
  | {
      id: 'results';
      song: SongRecord;
      difficulty: Difficulty;
      summary: ScoreSummary;
      newBest: boolean;
      practice: boolean;
      input: InputMode;
      tutorial?: { buffer: AudioBuffer; achievement: string | null };
    };

const MENU_BPM = 100;

export function App() {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [screen, setScreen] = useState<Screen>({ id: 'title' });
  const [crashKey, setCrashKey] = useState(0);
  const [progress, setProgress] = useState<Progress | null>(null);
  const loaded = useRef(false);

  useEffect(() => {
    void loadSettings().then((s) => {
      loaded.current = true;
      setSettings(s);
    });
    void loadProgress().then(setProgress, () => setProgress(DEFAULT_PROGRESS));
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

  const markTutorialDone = useCallback(async (): Promise<boolean> => {
    try {
      const r = await completeTutorial();
      setProgress(r.progress);
      return r.newAchievement;
    } catch {
      setProgress((p) => ({ ...(p ?? DEFAULT_PROGRESS), tutorialComplete: true }));
      return false;
    }
  }, []);

  /** The tutorial's practice song through the normal play engine, on Beginner. */
  const playTutorial = useCallback((buffer: AudioBuffer) => go({ id: 'play', song: demoSongRecord(), difficulty: 'beginner', run: Date.now(), buffer, tutorial: true }), [go]);
  const toTutorial = useCallback((startAt?: StepId) => go({ id: 'tutorial', startAt }), [go]);

  const finish = useCallback(
    async (song: SongRecord, difficulty: Difficulty, r: PlayResult, tutorialBuffer?: AudioBuffer) => {
      if (tutorialBuffer) {
        const isNew = await markTutorialDone();
        go({
          id: 'results',
          song,
          difficulty,
          summary: r.summary,
          newBest: false,
          practice: r.practice,
          input: r.input,
          tutorial: { buffer: tutorialBuffer, achievement: isNew ? ACHIEVEMENT_LABELS['tutorial-complete'] : null },
        });
        return;
      }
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
      go({ id: 'results', song, difficulty, summary: r.summary, newBest, practice: r.practice, input: r.input });
    },
    [go, markTutorialDone],
  );

  let content: JSX.Element;
  switch (screen.id) {
    case 'title':
      content = <TitleScreen onStart={toMenu} />;
      break;
    case 'menu':
      content = (
        <MainMenu
          onPlay={() => toSongs()}
          onTutorial={() => toTutorial()}
          highlightTutorial={progress !== null && !progress.tutorialComplete}
          onSettings={() => go({ id: 'settings' })}
          onAbout={() => go({ id: 'about' })}
          onBack={() => go({ id: 'title' })}
        />
      );
      break;
    case 'settings':
      content = <SettingsScreen onBack={toMenu} onCalibrate={() => go({ id: 'tutorial', startAt: 'calibrate', only: true, returnTo: 'settings' })} />;
      break;
    case 'tutorial': {
      const back = screen.returnTo === 'settings' ? () => go({ id: 'settings' }) : toMenu;
      content = (
        <TutorialScreen
          key={`${screen.startAt ?? ''}-${screen.only ? 1 : 0}`}
          startAt={screen.startAt}
          only={screen.only}
          onExit={back}
          onPlayPractice={playTutorial}
          onSongSelect={() => toSongs()}
          onComplete={() => void markTutorialDone()}
        />
      );
      break;
    }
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
          onEditChords={(song) => go({ id: 'editor', song })}
          onPasteSheet={(song) => go({ id: 'sheet', song })}
          onBack={toMenu}
        />
      );
      break;
    case 'editor': {
      const { song, returnTo } = screen;
      content = (
        <ChordEditor
          key={`${song.id}-${screen.start ? 'sheet' : 'saved'}`}
          song={song}
          startTime={screen.startTime}
          start={screen.start}
          onDone={(saved) => {
            if (returnTo) play(saved ?? song, returnTo.difficulty);
            else toSongs(song.id);
          }}
        />
      );
      break;
    }
    case 'sheet': {
      const { song } = screen;
      content = (
        <SheetPasteScreen
          song={song}
          onUse={(chords) => go({ id: 'editor', song, start: { chords, origin: 'sheet' } })}
          onCancel={() => toSongs(song.id)}
        />
      );
      break;
    }
    case 'analyze':
      content = <AnalyzeScreen file={screen.file} onDone={(r) => toSongs(r.songId, r.notice)} onCancel={() => toSongs()} />;
      break;
    case 'youtube':
      content = <YouTubeAddScreen onDone={(songId, notice) => toSongs(songId, notice)} onCancel={() => toSongs()} />;
      break;
    case 'play': {
      const { song, difficulty } = screen;
      const tb = screen.tutorial ? screen.buffer : undefined;
      content = (
        <PlayScreen
          key={screen.run}
          song={song}
          difficulty={difficulty}
          buffer={screen.buffer}
          onFinish={(r) => void finish(song, difficulty, r, tb)}
          onQuit={() => (tb ? toTutorial('practice') : toSongs(song.id))}
          onRestart={() => (tb ? playTutorial(tb) : play(song, difficulty))}
          onFixChords={tb ? undefined : (t) => go({ id: 'editor', song, startTime: t, returnTo: { difficulty } })}
        />
      );
      break;
    }
    case 'results': {
      const { song, difficulty } = screen;
      const tut = screen.tutorial;
      content = (
        <ResultsScreen
          song={song}
          difficulty={difficulty}
          summary={screen.summary}
          newBest={screen.newBest}
          practice={screen.practice}
          input={screen.input}
          tutorial={tut ? { achievement: tut.achievement, onContinue: () => toTutorial('done') } : undefined}
          onPlayAgain={() => (tut ? playTutorial(tut.buffer) : play(song, difficulty))}
          onTryLevel={(d) => play(song, d)}
          onSongSelect={() => toSongs(tut ? undefined : song.id)}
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
