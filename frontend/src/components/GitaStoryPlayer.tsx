'use client';

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { 
  ArrowLeft, 
  Play, 
  Pause, 
  SkipBack, 
  SkipForward, 
  Maximize, 
  Minimize, 
  Eye, 
  EyeOff, 
  Settings2, 
  RefreshCw, 
  Info,
  BookOpen,
  Share2,
  Sparkles,
  ChevronRight,
  ChevronLeft,
  Volume2
} from 'lucide-react';
import dynamic from 'next/dynamic';
import { VerseData, Translation } from '../types';
import { GITA_CHAPTERS, GitaChapterInfo } from '../data/gitaChapters';
import { formatSanskritVerseLines } from '../lib/sanskritUtils';
import ThemeToggle from './ThemeToggle';
import GitaStorySetupModal, { StoryLanguageMode } from './GitaStorySetupModal';

const ShareCardModal = dynamic(() => import('./ShareCardModal'), { ssr: false });

export type StoryDisplayLanguage = 'sanskrit' | 'english' | 'hindi';

interface GitaStoryPlayerProps {
  initialChapter: number;
  initialVerseNumber?: number;
  initialLanguage?: StoryDisplayLanguage;
  verses: VerseData[];
  isLoading?: boolean;
  error?: string | null;
  onSelectChapter?: (chapter: number) => void;
  onSelectVerse?: (verse: number) => void;
  onLanguageChange?: (lang: StoryDisplayLanguage) => void;
}

export default function GitaStoryPlayer({
  initialChapter,
  initialVerseNumber = 1,
  initialLanguage = 'english',
  verses,
  isLoading = false,
  error = null,
  onSelectChapter,
  onSelectVerse,
  onLanguageChange,
}: GitaStoryPlayerProps) {
  const router = useRouter();

  // Core navigation state
  const [currentChapter, setCurrentChapter] = useState<number>(initialChapter);
  const [displayLanguage, setDisplayLanguage] = useState<StoryDisplayLanguage>(initialLanguage);
  const [showTransliteration, setShowTransliteration] = useState<boolean>(false);

  // Playback & Audio state
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isAudioLoading, setIsAudioLoading] = useState<boolean>(false);
  const [audioError, setAudioError] = useState<boolean>(false);
  const [autoAdvance, setAutoAdvance] = useState<boolean>(true);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1.0);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const [isAdvancing, setIsAdvancing] = useState<boolean>(false);

  // HUD & UI state
  const [isHudVisible, setIsHudVisible] = useState<boolean>(true);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [isChapterMenuOpen, setIsChapterMenuOpen] = useState<boolean>(false);
  const [isSetupModalOpen, setIsSetupModalOpen] = useState<boolean>(false);
  const [isShareModalOpen, setIsShareModalOpen] = useState<boolean>(false);

  // Refs
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const autoAdvanceTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Sync refs to avoid stale closures in audio event listeners
  const isPlayingRef = useRef<boolean>(isPlaying);
  isPlayingRef.current = isPlaying;

  const autoAdvanceRef = useRef<boolean>(autoAdvance);
  autoAdvanceRef.current = autoAdvance;

  const playbackSpeedRef = useRef<number>(playbackSpeed);
  playbackSpeedRef.current = playbackSpeed;

  const versesRef = useRef<VerseData[]>(verses);
  versesRef.current = verses;

  const isTransitioningRef = useRef<boolean>(false);

  // Find index of current verse in the loaded verses array
  const currentVerseIndex = useMemo(() => {
    if (!verses || verses.length === 0) return 0;
    const target = initialVerseNumber || 1;
    const idx = verses.findIndex(v => v.verse_number === target);
    return idx >= 0 ? idx : 0;
  }, [verses, initialVerseNumber]);

  const [activeVerseIndex, setActiveVerseIndex] = useState<number>(currentVerseIndex);
  const activeVerseIndexRef = useRef<number>(activeVerseIndex);
  activeVerseIndexRef.current = activeVerseIndex;

  // Chapter info
  const chapterInfo = useMemo<GitaChapterInfo>(() => {
    return GITA_CHAPTERS.find(c => c.number === currentChapter) || GITA_CHAPTERS[0];
  }, [currentChapter]);

  // Sync index when verses or initialVerseNumber changes
  useEffect(() => {
    if (verses && verses.length > 0) {
      const target = initialVerseNumber || 1;
      const idx = verses.findIndex(v => v.verse_number === target);
      if (idx >= 0) {
        setActiveVerseIndex(idx);
      }
    }
  }, [verses, initialVerseNumber]);

  // Current Verse Object
  const currentVerse = useMemo<VerseData | null>(() => {
    if (!verses || verses.length === 0) return null;
    return verses[activeVerseIndex] || verses[0];
  }, [verses, activeVerseIndex]);

  // Single clean translation picker
  const singleTranslation = useMemo<Translation | null>(() => {
    if (!currentVerse || !currentVerse.translations || displayLanguage === 'sanskrit') {
      return null;
    }

    const langTarget = displayLanguage.toLowerCase();
    const matches = currentVerse.translations.filter(
      t => t.language?.toLowerCase() === langTarget && t.text && t.text.trim().length > 0
    );

    if (matches.length === 0) return null;

    if (langTarget === 'english') {
      const preferred = matches.find(
        t => t.author?.toLowerCase().includes('sivananda') || t.author?.toLowerCase().includes('gambhirananda')
      );
      return preferred || matches[0];
    } else if (langTarget === 'hindi') {
      const preferred = matches.find(
        t => t.author?.toLowerCase().includes('ramsukhdas') || t.author?.toLowerCase().includes('gita press')
      );
      return preferred || matches[0];
    }

    return matches[0];
  }, [currentVerse, displayLanguage]);

  // Formatted Sanskrit Lines
  const sanskritLines = useMemo(() => {
    if (!currentVerse?.sanskrit_text) return [];
    return formatSanskritVerseLines(currentVerse.sanskrit_text);
  }, [currentVerse]);

  // Speaker identification and divine metadata
  const speakerMeta = useMemo(() => {
    if (!currentVerse?.sanskrit_text) return null;
    const text = currentVerse.sanskrit_text;
    if (text.includes('श्रीभगवानुवाच')) {
      return {
        title: 'श्रीभगवानुवाच',
        subtitle: 'The Supreme Lord Krishna Speaks',
        role: 'krishna',
        badgeClass: 'bg-amber-500/15 border-amber-500/40 text-amber-700 dark:text-amber-300',
      };
    }
    if (text.includes('अर्जुन उवाच')) {
      return {
        title: 'अर्जुन उवाच',
        subtitle: 'Arjuna Inquires',
        role: 'arjuna',
        badgeClass: 'bg-sky-500/15 border-sky-500/40 text-sky-700 dark:text-sky-300',
      };
    }
    if (text.includes('सञ्जय उवाच')) {
      return {
        title: 'सञ्जय उवाच',
        subtitle: 'Sanjaya Narrates',
        role: 'sanjaya',
        badgeClass: 'bg-emerald-500/15 border-emerald-500/40 text-emerald-700 dark:text-emerald-300',
      };
    }
    if (text.includes('धृतराष्ट्र उवाच')) {
      return {
        title: 'धृतराष्ट्र उवाच',
        subtitle: 'King Dhritarashtra Asks',
        role: 'dhritarashtra',
        badgeClass: 'bg-purple-500/15 border-purple-500/40 text-purple-700 dark:text-purple-300',
      };
    }
    return null;
  }, [currentVerse]);

  // Stop & clean up audio
  const stopAudio = useCallback(() => {
    if (autoAdvanceTimeoutRef.current) {
      clearTimeout(autoAdvanceTimeoutRef.current);
      autoAdvanceTimeoutRef.current = null;
    }
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute('src');
      audioRef.current.load();
      audioRef.current = null;
    }
    setIsAdvancing(false);
    setIsAudioLoading(false);
    setCurrentTime(0);
    setDuration(0);
  }, []);

  // Advance to next verse (handles last verse of chapter gracefully)
  const handleNextVerse = useCallback(() => {
    const list = versesRef.current;
    if (!list || list.length === 0) return;

    if (activeVerseIndexRef.current + 1 < list.length) {
      const nextIdx = activeVerseIndexRef.current + 1;
      setActiveVerseIndex(nextIdx);
      if (onSelectVerse && list[nextIdx]) {
        onSelectVerse(list[nextIdx].verse_number);
      }
    } else {
      // Last verse reached
      setIsPlaying(false);
      setIsAdvancing(false);
    }
  }, [onSelectVerse]);

  // Skip to previous verse
  const handlePrevVerse = useCallback(() => {
    const list = versesRef.current;
    if (!list || list.length === 0) return;

    if (activeVerseIndexRef.current > 0) {
      const prevIdx = activeVerseIndexRef.current - 1;
      setActiveVerseIndex(prevIdx);
      if (onSelectVerse && list[prevIdx]) {
        onSelectVerse(list[prevIdx].verse_number);
      }
    }
  }, [onSelectVerse]);

  // Jump to specific verse index
  const handleJumpToVerseIndex = useCallback((targetIdx: number) => {
    const list = versesRef.current;
    if (!list || targetIdx < 0 || targetIdx >= list.length) return;
    setActiveVerseIndex(targetIdx);
    if (onSelectVerse && list[targetIdx]) {
      onSelectVerse(list[targetIdx].verse_number);
    }
  }, [onSelectVerse]);

  // Play audio for a specific chapter & verse
  const playVerseAudio = useCallback((chapterNum: number, verseNum: number, autoStart = true) => {
    stopAudio();
    setAudioError(false);
    setCurrentTime(0);
    setDuration(0);

    const audioUrl = `/api/audio/${chapterNum}/${verseNum}.mp3`;
    const audio = new Audio(audioUrl);
    audioRef.current = audio;
    audio.playbackRate = playbackSpeedRef.current;

    if (autoStart) {
      setIsAudioLoading(true);
      setIsPlaying(true);
    } else {
      setIsAudioLoading(false);
      setIsPlaying(false);
    }

    audio.onloadedmetadata = () => {
      setDuration(audio.duration || 0);
    };

    audio.ontimeupdate = () => {
      setCurrentTime(audio.currentTime || 0);
    };

    audio.onplaying = () => {
      setIsAudioLoading(false);
      setIsPlaying(true);
      setAudioError(false);
    };

    audio.onpause = () => {
      if (!isTransitioningRef.current) {
        setIsPlaying(false);
      }
    };

    audio.onerror = () => {
      setIsAudioLoading(false);
      setIsPlaying(false);
      setAudioError(true);
      console.warn(`Audio streaming unavailable for verse ${chapterNum}.${verseNum}`);

      // If autoplay is active, give 6 seconds to read then advance
      if (autoAdvanceRef.current && isPlayingRef.current) {
        autoAdvanceTimeoutRef.current = setTimeout(() => {
          handleNextVerse();
        }, 6000);
      }
    };

    audio.onended = () => {
      if (autoAdvanceRef.current) {
        isTransitioningRef.current = true;
        setIsAdvancing(true);

        autoAdvanceTimeoutRef.current = setTimeout(() => {
          isTransitioningRef.current = false;
          setIsAdvancing(false);
          handleNextVerse();
        }, 1200);
      } else {
        setIsPlaying(false);
        setCurrentTime(0);
      }
    };

    if (autoStart) {
      audio.play().catch(err => {
        console.warn("Audio autoplay blocked or stream error:", err);
        setIsAudioLoading(false);
        setIsPlaying(false);
      });
    }
  }, [stopAudio, handleNextVerse]);

  // Synchronize audio whenever activeVerseIndex changes
  useEffect(() => {
    if (!verses || verses.length === 0) return;
    const verse = verses[activeVerseIndex];
    if (!verse) return;

    // If already playing or auto-advancing, start playing next verse immediately
    if (isPlayingRef.current) {
      playVerseAudio(verse.chapter_number, verse.verse_number, true);
    } else {
      // If paused, prepare the audio element with correct verse so metadata and seekbar are ready
      playVerseAudio(verse.chapter_number, verse.verse_number, false);
    }

    return () => {
      if (autoAdvanceTimeoutRef.current) {
        clearTimeout(autoAdvanceTimeoutRef.current);
      }
    };
  }, [activeVerseIndex, verses, playVerseAudio]);

  // Clean audio on unmount
  useEffect(() => {
    return () => {
      stopAudio();
    };
  }, [stopAudio]);

  // Toggle Play / Pause
  const togglePlayPause = () => {
    if (!currentVerse) return;

    if (isPlaying) {
      if (audioRef.current) {
        audioRef.current.pause();
      }
      setIsPlaying(false);
      setIsAdvancing(false);
      if (autoAdvanceTimeoutRef.current) {
        clearTimeout(autoAdvanceTimeoutRef.current);
      }
    } else {
      // Always play current verse
      playVerseAudio(currentVerse.chapter_number, currentVerse.verse_number, true);
    }
  };

  // Seek within current verse audio
  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const targetTime = parseFloat(e.target.value);
    setCurrentTime(targetTime);
    if (audioRef.current) {
      audioRef.current.currentTime = targetTime;
    }
  };

  // Fullscreen toggle
  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      containerRef.current?.requestFullscreen().catch(err => {
        console.warn("Error attempting to enable full-screen mode:", err);
      });
      setIsFullscreen(true);
    } else {
      document.exitFullscreen().catch(() => {});
      setIsFullscreen(false);
    }
  };

  // Keyboard navigation shortcuts (ref avoids re-attaching listener on every audio timeupdate)
  const keyHandlersRef = useRef({ togglePlayPause, handleNextVerse, handlePrevVerse, toggleFullscreen });
  keyHandlersRef.current = { togglePlayPause, handleNextVerse, handlePrevVerse, toggleFullscreen };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Don't intercept if an input or select is focused
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes((e.target as HTMLElement)?.tagName)) {
        return;
      }

      if (e.key === ' ' || e.code === 'Space') {
        e.preventDefault();
        keyHandlersRef.current.togglePlayPause();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        keyHandlersRef.current.handleNextVerse();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        keyHandlersRef.current.handlePrevVerse();
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        keyHandlersRef.current.toggleFullscreen();
      } else if (e.key === 'h' || e.key === 'H') {
        setIsHudVisible(prev => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Animated Background Canvas: Cosmic Prana Particles & Sacred Stardust
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animId: number;
    let width = (canvas.width = window.innerWidth);
    let height = (canvas.height = window.innerHeight);

    const handleResize = () => {
      if (!canvas) return;
      width = canvas.width = window.innerWidth;
      height = canvas.height = window.innerHeight;
    };
    window.addEventListener('resize', handleResize);

    // Particle definition
    const particleCount = 45;
    const particles = Array.from({ length: particleCount }).map(() => ({
      x: Math.random() * width,
      y: Math.random() * height,
      radius: Math.random() * 1.6 + 0.6,
      vx: (Math.random() - 0.5) * 0.25,
      vy: -Math.random() * 0.35 - 0.1,
      alpha: Math.random() * 0.6 + 0.2,
      pulse: Math.random() * Math.PI * 2,
    }));

    const render = () => {
      ctx.clearRect(0, 0, width, height);

      const isDark = document.documentElement.classList.contains('dark');
      const baseColor = isDark ? '245, 158, 11' : '180, 83, 9';

      particles.forEach(p => {
        p.x += p.vx;
        p.y += p.vy;
        p.pulse += 0.02;

        if (p.y < 0) p.y = height;
        if (p.x < 0) p.x = width;
        if (p.x > width) p.x = 0;

        const currentAlpha = p.alpha * (0.6 + 0.4 * Math.sin(p.pulse));
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${baseColor}, ${currentAlpha})`;
        ctx.shadowColor = `rgba(${baseColor}, 0.5)`;
        ctx.shadowBlur = isDark ? 8 : 4;
        ctx.fill();
      });

      animId = requestAnimationFrame(render);
    };

    render();

    return () => {
      cancelAnimationFrame(animId);
      window.removeEventListener('resize', handleResize);
    };
  }, []);

  // Format seconds to mm:ss
  const formatTime = (secs: number) => {
    if (isNaN(secs) || secs < 0) return '0:00';
    const mins = Math.floor(secs / 60);
    const remainingSecs = Math.floor(secs % 60);
    return `${mins}:${remainingSecs < 10 ? '0' : ''}${remainingSecs}`;
  };

  const handleLanguageSelect = (lang: StoryDisplayLanguage) => {
    setDisplayLanguage(lang);
    if (onLanguageChange) {
      onLanguageChange(lang);
    }
  };

  return (
    <div 
      ref={containerRef}
      className="relative w-full h-[100dvh] bg-[#fbf7ee] dark:bg-[#060810] text-stone-900 dark:text-stone-100 overflow-hidden select-none flex flex-col justify-between font-sans transition-colors duration-300"
    >
      
      {/* 1. SACRED AMBIENT BACKGROUND CANVAS */}
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="absolute inset-0 z-0 pointer-events-none opacity-60 dark:opacity-80"
      />

      {/* Decorative Radial Glowing Ornaments */}
      <div 
        aria-hidden="true" 
        className="absolute inset-0 z-0 overflow-hidden pointer-events-none"
      >
        {/* Central Divine Warm Halo */}
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[550px] sm:w-[850px] h-[550px] sm:h-[850px] bg-gradient-to-br from-saffron-300/20 via-amber-200/10 to-transparent dark:from-amber-500/15 dark:via-saffron-600/5 dark:to-transparent rounded-full blur-3xl" />
        
        {/* Subtle Sacred Mandala Rings */}
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[340px] sm:w-[540px] md:w-[680px] h-[340px] sm:h-[540px] md:h-[680px] rounded-full border border-saffron-500/15 dark:border-amber-400/10 pointer-events-none" />
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[280px] sm:w-[460px] md:w-[580px] h-[280px] sm:h-[460px] md:h-[580px] rounded-full border border-dashed border-saffron-600/20 dark:border-amber-500/15 pointer-events-none animate-[spin_120s_linear_infinite]" />
      </div>

      {/* 2. TOP HUD (Navigation, Chapter Selector, Language, Theme Toggle) */}
      <header 
        className={`relative z-20 w-full px-3 sm:px-6 md:px-8 py-3 transition-all duration-300 flex items-center justify-between gap-3 ${
          isHudVisible ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-4 pointer-events-none'
        }`}
      >
        {/* Left: Exit & Chapter Dropdown */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => router.push('/')}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/80 dark:bg-stone-900/80 hover:bg-white dark:hover:bg-stone-800 backdrop-blur-md border border-cream-400 dark:border-white/15 text-stone-700 dark:text-stone-200 text-xs sm:text-sm font-medium transition-all cursor-pointer shadow-xs"
            title="Exit Story Mode and return to DharmaPragya"
          >
            <ArrowLeft className="w-4 h-4" />
            <span className="hidden sm:inline">Exit</span>
          </button>

          {/* Chapter Selector Dropdown */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setIsChapterMenuOpen(prev => !prev)}
              className="flex items-center gap-1.5 sm:gap-2 px-3 py-1.5 rounded-xl bg-saffron-100/90 dark:bg-amber-950/60 hover:bg-saffron-200 dark:hover:bg-amber-900/80 backdrop-blur-md border border-saffron-400/50 dark:border-amber-500/30 text-saffron-950 dark:text-amber-200 text-xs sm:text-sm font-bold transition-all cursor-pointer shadow-xs font-cinzel"
            >
              <span className="truncate max-w-[130px] sm:max-w-[200px] md:max-w-none">
                Ch {chapterInfo.number}: {chapterInfo.nameEnglish}
              </span>
            </button>

            {/* Chapter Selection Drawer */}
            {isChapterMenuOpen && (
              <div className="absolute left-0 mt-2 w-72 sm:w-80 max-h-96 overflow-y-auto bg-white/95 dark:bg-stone-950/95 backdrop-blur-xl border border-cream-300 dark:border-amber-500/30 rounded-2xl p-2 shadow-2xl z-50 text-xs animate-scale-up">
                <div className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-saffron-800 dark:text-amber-400 border-b border-cream-300 dark:border-white/10 mb-1 font-cinzel">
                  Select Bhagavad Gita Chapter
                </div>
                {GITA_CHAPTERS.map(ch => (
                  <button
                    key={ch.number}
                    type="button"
                    onClick={() => {
                      setIsChapterMenuOpen(false);
                      if (onSelectChapter) {
                        onSelectChapter(ch.number);
                      } else {
                        setCurrentChapter(ch.number);
                        router.push(`/story/gita?chapter=${ch.number}&verse=1&lang=${displayLanguage}`);
                      }
                    }}
                    className={`w-full text-left px-3 py-2 rounded-xl transition-all cursor-pointer flex items-center justify-between ${
                      ch.number === currentChapter
                        ? 'bg-saffron-100 dark:bg-amber-500/20 text-saffron-950 dark:text-amber-300 font-bold border border-saffron-400/50 dark:border-amber-500/30'
                        : 'text-stone-700 dark:text-stone-300 hover:bg-cream-200/70 dark:hover:bg-white/10'
                    }`}
                  >
                    <span>Ch {ch.number}: {ch.nameEnglish}</span>
                    <span className="text-[10px] text-stone-500 dark:text-stone-400">{ch.verseCount}v</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Center: Verse Title & Recitation Waveform */}
        <div className="hidden md:flex items-center gap-3 px-4 py-1.5 rounded-full bg-white/80 dark:bg-black/60 backdrop-blur-md border border-cream-400 dark:border-amber-500/30 text-xs font-semibold text-saffron-900 dark:text-amber-300 shadow-xs font-cinzel">
          <span>{chapterInfo.nameSanskrit}</span>
          <span className="opacity-40">•</span>
          <span>Verse {currentVerse ? currentVerse.verse_number : (activeVerseIndex + 1)} of {verses?.length || chapterInfo.verseCount}</span>

          {/* Animated Waveform Equalizer when Chanting is Active */}
          <div className="flex items-center gap-0.5 ml-2 h-4 px-1" title={isPlaying ? "Reciting sacred shloka" : "Audio paused"}>
            <span className={`w-0.5 bg-saffron-600 dark:bg-amber-400 rounded-full transition-all duration-200 ${isPlaying ? 'h-3.5 animate-pulse' : 'h-1.5 opacity-40'}`} />
            <span className={`w-0.5 bg-saffron-600 dark:bg-amber-400 rounded-full transition-all duration-300 ${isPlaying ? 'h-4 animate-bounce' : 'h-1.5 opacity-40'}`} style={{ animationDelay: '150ms' }} />
            <span className={`w-0.5 bg-saffron-600 dark:bg-amber-400 rounded-full transition-all duration-200 ${isPlaying ? 'h-2.5 animate-pulse' : 'h-1.5 opacity-40'}`} style={{ animationDelay: '300ms' }} />
            <span className={`w-0.5 bg-saffron-600 dark:bg-amber-400 rounded-full transition-all duration-300 ${isPlaying ? 'h-4 animate-bounce' : 'h-1.5 opacity-40'}`} style={{ animationDelay: '100ms' }} />
          </div>
        </div>

        {/* Right Controls: Setup, Language, Theme Toggle, Fullscreen */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          
          {/* Quick Display Language Switcher */}
          <div className="flex items-center bg-white/80 dark:bg-black/50 backdrop-blur-md border border-cream-400 dark:border-white/15 rounded-xl p-0.5 shadow-2xs">
            <button
              type="button"
              onClick={() => handleLanguageSelect('sanskrit')}
              className={`px-2 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                displayLanguage === 'sanskrit'
                  ? 'bg-saffron-600 dark:bg-amber-500 text-white dark:text-stone-950 shadow-xs'
                  : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-white'
              }`}
              title="Only Sanskrit Shloka"
            >
              संस्कृत
            </button>
            <button
              type="button"
              onClick={() => handleLanguageSelect('english')}
              className={`px-2 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                displayLanguage === 'english'
                  ? 'bg-saffron-600 dark:bg-amber-500 text-white dark:text-stone-950 shadow-xs'
                  : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-white'
              }`}
              title="Sanskrit + English Meaning"
            >
              EN
            </button>
            <button
              type="button"
              onClick={() => handleLanguageSelect('hindi')}
              className={`px-2 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                displayLanguage === 'hindi'
                  ? 'bg-saffron-600 dark:bg-amber-500 text-white dark:text-stone-950 shadow-xs'
                  : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-white'
              }`}
              title="Sanskrit + Hindi Translation"
            >
              हिन्दी
            </button>
          </div>

          {/* Setup / Settings Button */}
          <button
            type="button"
            onClick={() => setIsSetupModalOpen(true)}
            className="p-2 rounded-xl bg-white/80 dark:bg-black/50 hover:bg-white dark:hover:bg-black/80 backdrop-blur-md border border-cream-400 dark:border-white/20 text-stone-700 dark:text-stone-300 hover:text-stone-900 dark:hover:text-white transition-all cursor-pointer shadow-2xs"
            title="Configure Gita Darshan (Chapter, Verse & Mode)"
          >
            <Settings2 className="w-4 h-4" />
          </button>

          {/* Theme Toggle (Light & Dark Mode) */}
          <ThemeToggle className="w-8 h-8 shrink-0" />

          {/* Fullscreen Button */}
          <button
            type="button"
            onClick={toggleFullscreen}
            className="p-2 rounded-xl bg-white/80 dark:bg-black/50 hover:bg-white dark:hover:bg-black/80 backdrop-blur-md border border-cream-400 dark:border-white/20 text-stone-700 dark:text-stone-300 hover:text-stone-900 dark:hover:text-white transition-all cursor-pointer shadow-2xs"
            title="Toggle Fullscreen"
          >
            {isFullscreen ? <Minimize className="w-4 h-4" /> : <Maximize className="w-4 h-4" />}
          </button>

          {/* Hide HUD Button */}
          <button
            type="button"
            onClick={() => setIsHudVisible(false)}
            className="p-2 rounded-xl bg-white/80 dark:bg-black/50 hover:bg-white dark:hover:bg-black/80 backdrop-blur-md border border-cream-400 dark:border-white/20 text-stone-700 dark:text-stone-300 hover:text-stone-900 dark:hover:text-white transition-all cursor-pointer shadow-2xs"
            title="Hide UI for pure darshan (Tap screen to restore)"
          >
            <EyeOff className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* 3. CENTER SACRED STAGE (The Verse & Single Translation Display) */}
      <main 
        onClick={() => setIsHudVisible(prev => !prev)}
        className="relative z-10 flex-1 flex flex-col items-center justify-center px-4 sm:px-8 md:px-12 max-w-4xl mx-auto w-full text-center overflow-y-auto cursor-pointer py-4"
      >
        {isLoading ? (
          <div className="flex flex-col items-center gap-3 py-12 animate-fade-in">
            <div className="w-10 h-10 border-3 border-amber-500/30 border-t-saffron-600 dark:border-t-amber-400 rounded-full animate-spin" />
            <span className="text-sm font-cinzel text-saffron-900 dark:text-amber-200 tracking-wider font-bold">
              Summoning Sacred Shlokas...
            </span>
          </div>
        ) : error ? (
          <div className="p-6 bg-red-50 dark:bg-red-950/60 border border-red-300 dark:border-red-500/40 rounded-3xl max-w-md text-center space-y-3 backdrop-blur-md">
            <span className="text-sm text-red-700 dark:text-red-200 font-semibold">{error}</span>
            <button
              type="button"
              onClick={() => router.push('/')}
              className="px-4 py-2 bg-saffron-700 hover:bg-saffron-800 text-white rounded-xl text-xs font-bold transition-all cursor-pointer"
            >
              Return Home
            </button>
          </div>
        ) : currentVerse ? (
          <div 
            onClick={(e) => e.stopPropagation()} 
            className="space-y-4 sm:space-y-6 md:space-y-7 animate-fade-in w-full py-2"
          >
            
            {/* Top Sacred Om & Coordinate Badge */}
            <div className="flex flex-col items-center gap-1.5">
              <span className="text-2xl sm:text-3xl font-serif text-saffron-600 dark:text-amber-400 font-bold drop-shadow-[0_2px_8px_rgba(245,158,11,0.3)]">
                ॐ
              </span>
              <div className="flex items-center gap-2 text-[11px] sm:text-xs font-bold uppercase tracking-widest text-saffron-900 dark:text-amber-200 bg-white/70 dark:bg-black/40 backdrop-blur-md px-4 py-1 rounded-full border border-cream-300 dark:border-amber-500/30 shadow-xs font-cinzel">
                <span>Chapter {currentVerse.chapter_number}</span>
                <span>•</span>
                <span>Verse {currentVerse.verse_number}</span>
              </div>
            </div>

            {/* Divine Speaker Tag Badge */}
            {speakerMeta && (
              <div className="flex justify-center animate-fade-in">
                <div className={`inline-flex items-center gap-2 px-3.5 py-1 rounded-full border text-xs sm:text-sm font-semibold tracking-wide font-cinzel shadow-2xs backdrop-blur-sm ${speakerMeta.badgeClass}`}>
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{speakerMeta.title}</span>
                  <span className="opacity-40">•</span>
                  <span className="text-[11px] opacity-90">{speakerMeta.subtitle}</span>
                </div>
              </div>
            )}

            {/* Main Sanskrit Shloka (Devanagari) */}
            <div className="space-y-2.5">
              {sanskritLines.map((line, idx) => (
                <p 
                  key={idx}
                  className="font-sanskrit text-xl sm:text-2xl md:text-3xl lg:text-4xl font-semibold leading-relaxed tracking-wide text-saffron-950 dark:text-amber-100 drop-shadow-[0_2px_12px_rgba(217,119,6,0.15)] dark:drop-shadow-[0_4px_16px_rgba(0,0,0,0.9)]"
                >
                  {line}
                </p>
              ))}
            </div>

            {/* Optional IAST Transliteration */}
            {showTransliteration && currentVerse.transliteration && (
              <p className="text-xs sm:text-sm md:text-base text-stone-600 dark:text-amber-200/80 italic font-serif max-w-2xl mx-auto leading-relaxed">
                {currentVerse.transliteration}
              </p>
            )}

            {/* SINGLE CLEAN TRANSLATION DISPLAY */}
            {singleTranslation && (
              <div className="max-w-2xl mx-auto p-4 sm:p-5 md:p-6 rounded-3xl bg-white/90 dark:bg-black/60 backdrop-blur-xl border border-cream-300 dark:border-amber-500/25 shadow-lg dark:shadow-2xl text-left sm:text-center space-y-2 transition-all">
                <p className="text-xs sm:text-sm md:text-base text-stone-800 dark:text-stone-100 font-normal leading-relaxed">
                  &ldquo;{singleTranslation.text}&rdquo;
                </p>
                {singleTranslation.author && (
                  <div className="text-[10px] sm:text-[11px] font-semibold text-saffron-800 dark:text-amber-300/90 tracking-wide font-cinzel uppercase">
                    — {singleTranslation.author}
                  </div>
                )}
              </div>
            )}

            {/* Subtle Auto-Advance Contemplation Toast */}
            {isAdvancing && (
              <div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-saffron-100 dark:bg-amber-950/80 border border-saffron-400 dark:border-amber-400/50 text-xs font-bold text-saffron-900 dark:text-amber-300 animate-pulse shadow-sm">
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                <span>Contemplating sacred verse... next shloka beginning</span>
              </div>
            )}

            {/* Audio Error Alert (Non-blocking with retry) */}
            {audioError && (
              <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-amber-100 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-500/30 text-[11px] text-amber-900 dark:text-amber-300 backdrop-blur-md">
                <Info className="w-3.5 h-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                <span>Audio stream reconnecting...</span>
                <button
                  type="button"
                  onClick={() => playVerseAudio(currentVerse.chapter_number, currentVerse.verse_number, true)}
                  className="underline font-bold hover:text-amber-700 cursor-pointer ml-1"
                >
                  Retry
                </button>
              </div>
            )}

          </div>
        ) : null}
      </main>

      {/* 4. BOTTOM FLOATING CONTROL DOCK & VERSE RIBBON */}
      <footer 
        className={`relative z-20 w-full px-3 sm:px-6 md:px-8 pb-3 sm:pb-5 pt-1 transition-all duration-300 ${
          isHudVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-6 pointer-events-none'
        }`}
      >
        <div className="max-w-3xl mx-auto bg-white/95 dark:bg-stone-950/90 backdrop-blur-2xl border border-cream-300 dark:border-amber-500/25 rounded-3xl p-3 sm:p-4 shadow-xl space-y-2.5">
          
          {/* Audio Seekbar Slider & Timestamps */}
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[10px] sm:text-[11px] text-stone-500 dark:text-stone-400 font-medium px-1">
              <span>{formatTime(currentTime)}</span>
              <span className="text-saffron-800 dark:text-amber-300 font-bold font-cinzel">
                Verse {currentVerse ? currentVerse.verse_number : (activeVerseIndex + 1)} of {verses?.length || chapterInfo.verseCount}
              </span>
              <span>{formatTime(duration)}</span>
            </div>

            <div className="relative w-full flex items-center">
              <input
                type="range"
                min={0}
                max={duration || 100}
                value={currentTime}
                onChange={handleSeek}
                className="w-full h-1.5 sm:h-2 bg-cream-200 dark:bg-stone-800 rounded-lg appearance-none cursor-pointer accent-saffron-600 dark:accent-amber-500 focus:outline-hidden"
              />
            </div>
          </div>

          {/* Interactive Chapter Verse Ribbon Scrubber */}
          {verses && verses.length > 0 && (
            <div className="relative flex items-center gap-1 overflow-x-auto py-1 scrollbar-none scroll-smooth">
              <div className="flex items-center gap-1 mx-auto">
                {verses.map((v, vIdx) => {
                  const isCurrent = vIdx === activeVerseIndex;
                  return (
                    <button
                      key={v.verse_number}
                      type="button"
                      onClick={() => handleJumpToVerseIndex(vIdx)}
                      className={`h-6 min-w-[24px] px-1 text-[10px] font-bold rounded-md transition-all cursor-pointer shrink-0 ${
                        isCurrent
                          ? 'bg-gradient-to-r from-saffron-600 to-terracotta-600 dark:from-amber-500 dark:to-saffron-600 text-white shadow-xs scale-105'
                          : 'bg-cream-100 dark:bg-stone-900 text-stone-600 dark:text-stone-400 hover:bg-cream-200 dark:hover:bg-stone-800 border border-cream-300/60 dark:border-white/10'
                      }`}
                      title={`Jump to Verse ${v.verse_number}`}
                    >
                      {v.verse_number}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Action & Playback Controls */}
          <div className="flex items-center justify-between gap-2 pt-1 border-t border-cream-200 dark:border-white/10">
            
            {/* Left Controls: Autoplay, Transliteration, Share, Study */}
            <div className="flex items-center gap-1 sm:gap-1.5">
              <button
                type="button"
                onClick={() => setAutoAdvance(prev => !prev)}
                className={`px-2 sm:px-2.5 py-1.5 rounded-xl text-[10px] sm:text-xs font-bold border transition-all cursor-pointer flex items-center gap-1 ${
                  autoAdvance 
                    ? 'bg-saffron-100 dark:bg-amber-500/20 border-saffron-400 dark:border-amber-500/50 text-saffron-900 dark:text-amber-300' 
                    : 'bg-cream-100 dark:bg-black/40 border-cream-300 dark:border-white/10 text-stone-500'
                }`}
                title="Automatically advance to next verse when chanting completes"
              >
                <RefreshCw className={`w-3 h-3 ${autoAdvance && isPlaying ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">Auto-Next</span>
              </button>

              <button
                type="button"
                onClick={() => setShowTransliteration(prev => !prev)}
                className={`px-2 sm:px-2.5 py-1.5 rounded-xl text-[10px] sm:text-xs font-bold border transition-all cursor-pointer ${
                  showTransliteration 
                    ? 'bg-saffron-100 dark:bg-amber-500/20 border-saffron-400 dark:border-amber-500/50 text-saffron-900 dark:text-amber-300' 
                    : 'bg-cream-100 dark:bg-black/40 border-cream-300 dark:border-white/10 text-stone-500'
                }`}
                title="Toggle Roman / IAST transliteration"
              >
                IAST
              </button>

              {/* Study in Read Mode Link */}
              {currentVerse && (
                <Link
                  href={`/?mode=read&source=${encodeURIComponent('Bhagavad Gita')}&chapter=${currentVerse.chapter_number}&verse=${currentVerse.verse_number}`}
                  className="px-2 py-1.5 rounded-xl text-[10px] sm:text-xs font-bold text-stone-600 dark:text-stone-300 hover:text-saffron-800 dark:hover:text-amber-300 bg-cream-100 dark:bg-black/40 hover:bg-cream-200 dark:hover:bg-stone-800 border border-cream-300 dark:border-white/10 transition-all flex items-center gap-1"
                  title="Study this verse in Read Mode with full commentaries and Sanskrit lexicon"
                >
                  <BookOpen className="w-3 h-3" />
                  <span className="hidden md:inline">Read Bhashyas</span>
                </Link>
              )}

              {/* Share Shloka Button */}
              {currentVerse && (
                <button
                  type="button"
                  onClick={() => setIsShareModalOpen(true)}
                  className="p-1.5 rounded-xl text-stone-600 dark:text-stone-300 hover:text-saffron-800 dark:hover:text-amber-300 bg-cream-100 dark:bg-black/40 hover:bg-cream-200 dark:hover:bg-stone-800 border border-cream-300 dark:border-white/10 transition-all cursor-pointer"
                  title="Share or Export Shloka Card"
                >
                  <Share2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Center Controls: Prev, Play/Pause, Next */}
            <div className="flex items-center gap-2 sm:gap-3">
              
              {/* Previous Verse */}
              <button
                type="button"
                onClick={handlePrevVerse}
                disabled={activeVerseIndex === 0}
                className="p-2 sm:p-2.5 rounded-full text-stone-600 dark:text-stone-300 hover:text-stone-900 dark:hover:text-white hover:bg-cream-200 dark:hover:bg-white/10 disabled:opacity-30 disabled:hover:bg-transparent transition-all cursor-pointer"
                title="Previous Verse (Left Arrow)"
              >
                <SkipBack className="w-5 h-5" />
              </button>

              {/* Big Play / Pause Button */}
              <button
                type="button"
                onClick={togglePlayPause}
                className="w-12 h-12 sm:w-13 sm:h-13 rounded-full bg-gradient-to-tr from-saffron-600 via-amber-500 to-terracotta-600 hover:from-saffron-500 hover:to-terracotta-500 text-white flex items-center justify-center shadow-lg shadow-saffron-500/25 hover:scale-105 active:scale-95 transition-all cursor-pointer ring-2 ring-amber-400/40"
                title={isPlaying ? "Pause Recitation (Space)" : "Play Sacred Chanting (Space)"}
              >
                {isAudioLoading ? (
                  <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                ) : isPlaying ? (
                  <Pause className="w-5 h-5 fill-current" />
                ) : (
                  <Play className="w-5 h-5 fill-current translate-x-0.5" />
                )}
              </button>

              {/* Next Verse */}
              <button
                type="button"
                onClick={handleNextVerse}
                disabled={activeVerseIndex >= (verses?.length || 0) - 1}
                className="p-2 sm:p-2.5 rounded-full text-stone-600 dark:text-stone-300 hover:text-stone-900 dark:hover:text-white hover:bg-cream-200 dark:hover:bg-white/10 disabled:opacity-30 disabled:hover:bg-transparent transition-all cursor-pointer"
                title="Next Verse (Right Arrow)"
              >
                <SkipForward className="w-5 h-5" />
              </button>
            </div>

            {/* Right Controls: Playback Speed */}
            <div className="flex items-center gap-1.5">
              <select
                value={playbackSpeed}
                onChange={(e) => {
                  const speed = parseFloat(e.target.value);
                  setPlaybackSpeed(speed);
                  playbackSpeedRef.current = speed;
                  if (audioRef.current) {
                    audioRef.current.playbackRate = speed;
                  }
                }}
                className="p-1 sm:p-1.5 bg-cream-100 dark:bg-black/60 border border-cream-300 dark:border-white/15 rounded-xl text-[10px] sm:text-xs font-semibold text-stone-700 dark:text-stone-300 focus:outline-hidden cursor-pointer"
                title="Audio recitation speed"
              >
                <option value={0.8}>0.8x</option>
                <option value={1.0}>1.0x</option>
                <option value={1.2}>1.2x</option>
              </select>
            </div>

          </div>
        </div>
      </footer>

      {/* Floating Reveal HUD button when HUD is hidden */}
      {!isHudVisible && (
        <button
          type="button"
          onClick={() => setIsHudVisible(true)}
          className="fixed bottom-4 right-4 z-30 p-3 rounded-full bg-white/80 dark:bg-black/60 hover:bg-white dark:hover:bg-black/90 backdrop-blur-md border border-cream-400 dark:border-amber-500/30 text-saffron-800 dark:text-amber-300 shadow-xl transition-all cursor-pointer animate-fade-in"
          title="Show UI Controls"
        >
          <Eye className="w-5 h-5" />
        </button>
      )}

      {/* In-Player Gita Darshan Setup Modal */}
      <GitaStorySetupModal
        isOpen={isSetupModalOpen}
        onClose={() => setIsSetupModalOpen(false)}
        initialChapter={currentChapter}
        initialVerse={currentVerse?.verse_number || 1}
        initialLang={displayLanguage}
        onConfirm={(newCh, newVerse, newLang) => {
          setIsSetupModalOpen(false);
          setDisplayLanguage(newLang);
          if (newCh !== currentChapter) {
            if (onSelectChapter) {
              onSelectChapter(newCh);
            } else {
              router.push(`/story/gita?chapter=${newCh}&verse=${newVerse}&lang=${newLang}`);
            }
          } else {
            const idx = verses?.findIndex(v => v.verse_number === newVerse);
            if (idx !== undefined && idx >= 0) {
              handleJumpToVerseIndex(idx);
            }
          }
        }}
      />

      {/* Share Card Modal */}
      {currentVerse && (
        <ShareCardModal
          isOpen={isShareModalOpen}
          onClose={() => setIsShareModalOpen(false)}
          verseDetails={{
            sourceName: 'Bhagavad Gita',
            chapterNumber: currentVerse.chapter_number,
            verseNumber: currentVerse.verse_number,
            sanskritText: currentVerse.sanskrit_text,
            transliteration: currentVerse.transliteration,
            translationText: singleTranslation?.text || currentVerse.translations?.[0]?.text || '',
          }}
        />
      )}

    </div>
  );
}
