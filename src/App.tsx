import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { sfx } from './audio/sfx';
import { AboutScreen } from './screens/AboutScreen';
import { AnalyzeScreen } from './screens/AnalyzeScreen';
import { ChordEditor, type EditorStart } from './screens/editor/ChordEditor';
import { SheetPasteScreen } from './screens/editor/SheetPasteScreen';
import { MainMenu } from './screens/MainMenu';
import { ProfileScreen } from './screens/profile/ProfileScreen';
import { UnlockToast } from './screens/profile/UnlockToast';
import { emitProgressEvent } from './progression/events';
import type { RunOutcome } from './progression/progress';
import { loadPlayerProgress, recordRun } from './progression/service';
import { PlayScreen, type PlayResult } from './screens/play/PlayScreen';
import { RelinkPrompt } from './screens/play/RelinkPrompt';
import { ResultsScreen } from './screens/ResultsScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { SongSelect } from './screens/SongSelect';
import { FullScanScreen } from './screens/stems/FullScanScreen';
import { TitleScreen } from './screens/TitleScreen';
import { demoSongRecord } from './screens/tutorial/demoSong';
import type { StepId } from './screens/tutorial/steps';
import { TutorialScreen } from './screens/tutorial/TutorialScreen';
import { UpgradeChordsScreen } from './screens/UpgradeChordsScreen';
import { videoIdOfSong, youTubeSongId } from './screens/youtube/ytMeta';
import { YouTubeAddScreen } from './screens/youtube/YouTubeAddScreen';
import { ACHIEVEMENT_LABELS, completeTutorial, DEFAULT_PROGRESS, getSong, loadProgress, loadSettings, saveBest, saveSettings, type Progress } from './storage/db';
import { reanalysisQueue } from './storage/reanalysisService';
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
  | { id: 'profile' }
  | { id: 'songSelect'; focusSongId?: string; notice?: string; toast?: string }
  | { id: 'analyze'; file: File }
  /** `rescan`: scan this stored YouTube song's video again (skips the link step; result merged, edits kept). */
  | { id: 'youtube'; rescan?: { videoId: string }; mode?: 'quick' | 'full' }
  /** Stage 4: "Remove guitar" for a file song (stem separation → backing track). */
  | { id: 'fullscan'; song: SongRecord }
  /**
   * One-time "Upgrading chords…" for an outdated song. `difficulty` set = the player pressed Play
   * (skip = play the old chords); otherwise it came from a re-picked file (`audio`) and returns to the songs.
   */
  | { id: 'upgrade'; song: SongRecord; difficulty?: Difficulty; audio?: Blob }
  /** Chart-only song: re-pick its file (hash-checked) so it can be re-analysed. */
  | { id: 'relink'; song: SongRecord }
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
      /** Stage 5: XP / level / achievements from this run (null if progress couldn't be saved). */
      rewards?: RunOutcome | null;
    };

const MENU_BPM = 100;

/**
 * Screens where the background chord re-analysis is paused: playing (keep 60 fps and audio
 * timing clean), adding a song (the analyser is busy), the tutorial (latency calibration) and the
 * editors (they hold a copy of the song record that a background save would race with).
 */
const QUEUE_PAUSED_ON: ReadonlySet<Screen['id']> = new Set(['play', 'analyze', 'youtube', 'tutorial', 'editor', 'sheet', 'fullscan']);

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
    void loadPlayerProgress();
  }, []);

  // Stage 5: a measured latency counts for the "Dialled In" achievement (idempotent).
  const calibrated = settings.calibrated;
  useEffect(() => {
    if (calibrated && loaded.current) void emitProgressEvent({ type: 'calibrated' });
  }, [calibrated]);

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

  // Background chord upgrades (ANALYSIS_VERSION bumps): start once, pause on busy screens.
  useEffect(() => {
    void reanalysisQueue().refresh();
  }, []);
  const queuePaused = QUEUE_PAUSED_ON.has(screen.id);
  useEffect(() => reanalysisQueue().setPaused('screen', queuePaused), [queuePaused]);

  // Menus get a synthetic beat; the play screen drives --beat from the song.
  const inPlay = screen.id === 'play';
  useEffect(() => (inPlay ? undefined : startIdleBeat(MENU_BPM, reduced)), [inPlay, reduced]);

  const update = useCallback((patch: Partial<Settings>) => setSettings((prev) => ({ ...prev, ...patch })), []);
  const ctx = useMemo(() => ({ settings, update }), [settings, update]);

  const go = useCallback((s: Screen) => setScreen(s), []);
  const toMenu = useCallback(() => go({ id: 'menu' }), [go]);
  const toSongs = useCallback((focusSongId?: string, notice?: string, toast?: string) => go({ id: 'songSelect', focusSongId, notice, toast }), [go]);

  const startRun = useCallback((song: SongRecord, difficulty: Difficulty) => go({ id: 'play', song, difficulty, run: Date.now() }), [go]);

  /**
   * Start (or restart) a run, re-reading the record so best scores/audio are current. An outdated
   * song with stored audio first gets the one-time chord upgrade (skippable).
   */
  const play = useCallback(
    (song: SongRecord, difficulty: Difficulty) => {
      void getSong(song.id)
        .catch(() => undefined)
        .then((fresh) => {
          const rec = fresh ?? song;
          if (reanalysisQueue().shouldOfferUpgrade(rec)) go({ id: 'upgrade', song: rec, difficulty });
          else startRun(rec, difficulty);
        });
    },
    [go, startRun],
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
      const progressRun = (practice: boolean) =>
        recordRun({
          songId: song.id,
          songTitle: song.title,
          difficulty,
          summary: r.summary,
          practice,
          input: r.input,
          minSpeed: r.minSpeed ?? 1,
          playedSec: r.playedSec ?? 0,
          tutorial: !!tutorialBuffer,
          priorBest: song.best,
          at: Date.now(),
        }).then((x) => x?.outcome ?? null);
      if (tutorialBuffer) {
        const isNew = await markTutorialDone();
        void emitProgressEvent({ type: 'tutorial-complete' });
        const rewards = await progressRun(true);
        go({
          id: 'results',
          song,
          difficulty,
          summary: r.summary,
          newBest: false,
          practice: r.practice,
          input: r.input,
          tutorial: { buffer: tutorialBuffer, achievement: isNew ? ACHIEVEMENT_LABELS['tutorial-complete'] : null },
          rewards,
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
      const rewards = await progressRun(r.practice);
      go({ id: 'results', song, difficulty, summary: r.summary, newBest, practice: r.practice, input: r.input, rewards });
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
          onProfile={() => go({ id: 'profile' })}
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
    case 'profile':
      content = <ProfileScreen onBack={toMenu} />;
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
          onRepick={(song) => go({ id: 'relink', song })}
          onRescan={(song) => {
            const videoId = videoIdOfSong(song);
            if (videoId) go({ id: 'youtube', rescan: { videoId } });
          }}
          onFullScan={(song) => {
            const videoId = videoIdOfSong(song);
            if (videoId) go({ id: 'youtube', rescan: { videoId }, mode: 'full' });
            else go({ id: 'fullscan', song });
          }}
          toast={screen.toast}
          onBack={toMenu}
        />
      );
      break;
    case 'upgrade': {
      const { song, difficulty, audio } = screen;
      content = difficulty ? (
        <UpgradeChordsScreen
          song={song}
          skipLabel="Play old chords"
          onUpgraded={(rec) => startRun(rec, difficulty)}
          onSkip={() => {
            reanalysisQueue().skipOffer(song.id);
            startRun(song, difficulty);
          }}
          onBack={() => toSongs(song.id)}
        />
      ) : (
        <UpgradeChordsScreen
          song={song}
          audio={audio}
          skipLabel="Keep browsing"
          onUpgraded={(_rec, changed) => toSongs(song.id, undefined, changed ? `Chords upgraded: “${song.title}”.` : undefined)}
          onSkip={() => toSongs(song.id)}
          onBack={() => toSongs(song.id)}
        />
      );
      break;
    }
    case 'relink': {
      const { song } = screen;
      content = <RelinkPrompt song={song} onLinked={(audio) => go({ id: 'upgrade', song, audio })} onCancel={() => toSongs(song.id)} />;
      break;
    }
    case 'editor': {
      const { song, returnTo } = screen;
      content = (
        <ChordEditor
          key={`${song.id}-${screen.start ? 'sheet' : 'saved'}`}
          song={song}
          startTime={screen.startTime}
          start={screen.start}
          onDone={(saved) => {
            if (saved) {
              void emitProgressEvent({ type: 'editor-saved' });
              if (saved.chart.source === 'sheet') void emitProgressEvent({ type: 'sheet-pasted' });
            }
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
      content = (
        <AnalyzeScreen
          file={screen.file}
          onDone={(r) => {
            void emitProgressEvent({ type: 'song-added' });
            toSongs(r.songId, r.notice);
          }}
          onCancel={() => toSongs()}
          onFullScan={(r) => {
            void emitProgressEvent({ type: 'song-added' });
            void getSong(r.songId)
              .catch(() => undefined)
              .then((song) => (song ? go({ id: 'fullscan', song }) : toSongs(r.songId, r.notice)));
          }}
        />
      );
      break;
    case 'fullscan': {
      const { song } = screen;
      content = <FullScanScreen song={song} onDone={(id, toast) => toSongs(id, undefined, toast)} onCancel={() => toSongs(song.id)} />;
      break;
    }
    case 'youtube':
      content = (
        <YouTubeAddScreen
          key={`${screen.rescan?.videoId ?? 'add'}:${screen.mode ?? 'quick'}`}
          rescanVideoId={screen.rescan?.videoId}
          initialMode={screen.mode}
          onDone={(songId, notice) => {
            if (!screen.rescan) void emitProgressEvent({ type: 'youtube-added' });
            toSongs(songId, notice);
          }}
          onCancel={() => toSongs(screen.rescan ? youTubeSongId(screen.rescan.videoId) : undefined)}
        />
      );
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
          rewards={screen.rewards ?? null}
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
        <UnlockToast suppressed={screen.id === 'play' || screen.id === 'results'} />
      </div>
    </SettingsContext.Provider>
  );
}
