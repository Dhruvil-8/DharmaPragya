'use client';

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { VerseData, SectionData, SourceData, VedaInfo, VedaSection, VedaMantra } from '../types';
import VerseBlock, { SanskritFontSize } from './VerseBlock';
import VedicVerseBlock from './VedicVerseBlock';
import UniversalSearchModal from './reader/UniversalSearchModal';
import ReaderTOCDrawer from './reader/ReaderTOCDrawer';
import ReaderSettingsBar, { GlobalLayersState } from './reader/ReaderSettingsBar';
import { 
  ChevronRight, 
  ChevronLeft,
  Compass,
  Menu,
  ChevronDown,
  ScrollText,
  BookOpen,
  BookAudio,
} from 'lucide-react';
import Link from 'next/link';
import { getUpanishadByDbName, VedicTradition } from '../data/canonicalUpanishads';

interface ReadModeProps {
  apiBaseUrl: string;
  isActive?: boolean;
  onOpenShareModal?: (details: {
    sourceName: string;
    chapterNumber: number;
    verseNumber: number;
    sanskritText: string;
    transliteration?: string;
    translationText: string;
  }) => void;
  onAskAboutVerse?: (verse: VerseData) => void;
  onOpenGitaStory?: (chapter?: number, verse?: number) => void;
  targetCoordinate?: {
    sourceName: string;
    chapterNumber: number;
    division2?: number;
    verseNumber?: number;
  } | null;
}

const DEFAULT_GLOBAL_LAYERS: GlobalLayersState = {
  showTransliteration: true,
  showWordMeanings: true,
  showTranslation: true,
  showCommentaries: true,
  showSvara: true,
  showIAST: false,
  showPadapatha: true,
  showAnvaya: true,
  showBhavartha: true,
  showBhashyas: true,
};

export default function ReadMode({
  apiBaseUrl,
  isActive = true,
  onOpenShareModal,
  onAskAboutVerse,
  onOpenGitaStory,
  targetCoordinate,
}: ReadModeProps) {
  const [sources, setSources] = useState<SourceData[]>([]);
  const [currentCategory, setCurrentCategory] = useState<string | null>(null);
  const [currentSource, setCurrentSource] = useState<string | null>(null);
  const [sectionList, setSectionList] = useState<SectionData[]>([]);
  const [currentSection, setCurrentSection] = useState<number | null>(null);
  const [chapterData, setChapterData] = useState<VerseData[]>([]);
  const [currentVerseIndex, setCurrentVerseIndex] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);

  // Dedicated Vedas State
  const [vedas, setVedas] = useState<VedaInfo[]>([]);
  const [currentVeda, setCurrentVeda] = useState<VedaInfo | null>(null);
  const [vedaSections, setVedaSections] = useState<VedaSection[]>([]);
  const [currentVedaSection, setCurrentVedaSection] = useState<number | null>(null);
  const [vedaMantras, setVedaMantras] = useState<VedaMantra[]>([]);
  const [currentMantraIndex, setCurrentMantraIndex] = useState<number>(0);

  // Navigation refs for global keyboard shortcuts
  const goToNextChapterRef = useRef<() => void>(() => {});
  const goToPrevChapterRef = useRef<() => void>(() => {});

  // Reader Global View Settings (Persisted in localStorage with lazy init)
  const [fontSize, setFontSize] = useState<SanskritFontSize>(() => {
    if (typeof window !== 'undefined') {
      try {
        const savedFontSize = localStorage.getItem('dharmapragya_font_size') as SanskritFontSize;
        if (savedFontSize && ['sm', 'md', 'lg', 'xl'].includes(savedFontSize)) return savedFontSize;
      } catch {}
    }
    return 'md';
  });

  const [autoPlayChant, setAutoPlayChant] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      try {
        const savedAutoPlay = localStorage.getItem('autoPlayChant');
        if (savedAutoPlay !== null) return savedAutoPlay === 'true';
      } catch {}
    }
    return true;
  });

  const [preferredLanguage, setPreferredLanguage] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      try {
        const savedLang = localStorage.getItem('preferredLanguage');
        if (savedLang) return savedLang;
      } catch {}
    }
    return 'english';
  });

  const [isTocDrawerOpen, setIsTocDrawerOpen] = useState<boolean>(false);
  const [tocFilterQuery, setTocFilterQuery] = useState<string>('');
  const [verseJumpInput, setVerseJumpInput] = useState<string>('');

  // Global Unified Layer Visibility State (Persisted in localStorage with lazy init)
  const [globalLayers, setGlobalLayers] = useState<GlobalLayersState>(() => {
    if (typeof window !== 'undefined') {
      try {
        const savedLayers = localStorage.getItem('dharmapragya_global_layers');
        if (savedLayers) return { ...DEFAULT_GLOBAL_LAYERS, ...JSON.parse(savedLayers) };
      } catch {}
    }
    return DEFAULT_GLOBAL_LAYERS;
  });

  const handleToggleGlobalLayer = useCallback((layerKey: string) => {
    setGlobalLayers(prev => {
      const updated = { ...prev };
      if (layerKey === 'transliteration' || layerKey === 'iast') {
        const nextVal = !prev.showTransliteration;
        updated.showTransliteration = nextVal;
        updated.showIAST = nextVal;
      } else if (layerKey === 'wordMeanings' || layerKey === 'padapatha' || layerKey === 'anvaya') {
        const nextVal = !prev.showWordMeanings;
        updated.showWordMeanings = nextVal;
        updated.showPadapatha = nextVal;
        updated.showAnvaya = nextVal;
      } else if (layerKey === 'translation') {
        updated.showTranslation = !prev.showTranslation;
      } else if (layerKey === 'commentaries' || layerKey === 'bhashyas') {
        const nextVal = !prev.showCommentaries;
        updated.showCommentaries = nextVal;
        updated.showBhashyas = nextVal;
      } else if (layerKey === 'svara') {
        updated.showSvara = !prev.showSvara;
      } else if (layerKey === 'bhavartha') {
        updated.showBhavartha = !prev.showBhavartha;
      }
      if (typeof window !== 'undefined') {
        localStorage.setItem('dharmapragya_global_layers', JSON.stringify(updated));
      }
      return updated;
    });
  }, []);

  const handleFontSizeChange = useCallback((newSize: SanskritFontSize) => {
    setFontSize(newSize);
    if (typeof window !== 'undefined') {
      localStorage.setItem('dharmapragya_font_size', newSize);
    }
  }, []);

  // Progressive Lazy Rendering State for 60fps Continuous Mode
  const [visibleCount, setVisibleCount] = useState<number>(25);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);

  // 2-Tab Chapter Reader for prose/chapter-wise epics & Puranas (Sanskrit-first default)
  const [readerTab, setReaderTab] = useState<'sanskrit' | 'prose'>('sanskrit');
  const PROSE_PD_SOURCES: Record<string, { translator: string; note: string }> = {
    Mahabharata: {
      translator: 'K.M. Ganguli (1883–1896, Public Domain)',
      note: 'Ganguli uses per-Parva section numbering while the Sanskrit DB uses continuous BORI numbering (1–1995). Search this chapter inside Ask AI to jump straight to relevant prose passages.',
    },
    'Valmiki Ramayana': {
      translator: 'Ralph T.H. Griffith (1870–1874, Public Domain)',
      note: 'Griffith translates Valmiki Ramayana in English poetic prose sections (not 1:1 verse-aligned with the Sanskrit critical edition). Use Ask AI to query any episode or teaching directly.',
    },
    'Devi Bhagavata Purana': {
      translator: 'Swami Vijnanananda (1921–1923, Public Domain)',
      note: 'Section-level public-domain English translation linked by chapter number (not 1:1 verse-aligned). Use Ask AI for instant semantic search across all 12 Skandhas.',
    },
    'Garuda Purana': {
      translator: 'Ernest Wood & S.V. Subrahmanyam (1911, Public Domain)',
      note: 'Section-level public-domain English translation (not 1:1 verse-aligned). Use Ask AI for semantic search across the Garuda Purana.',
    },
  };
  const proseMeta = currentSource ? PROSE_PD_SOURCES[currentSource] : undefined;
  const [proseTOC, setProseTOC] = useState<{ index: number; chapter: string; author: string; chunk_count: number }[]>([]);
  const [proseSectionIdx, setProseSectionIdx] = useState<number>(0);
  const [proseContent, setProseContent] = useState<{ chapter: string; author: string; paragraphs: string[]; total_sections: number } | null>(null);
  const [proseSectionLoading, setProseSectionLoading] = useState<boolean>(false);
  const [proseError, setProseError] = useState<string | null>(null);
  const proseCacheRef = useRef<Record<string, { chapter: string; author: string; paragraphs: string[]; total_sections: number }>>({});

  // Reset prose state when source changes
  useEffect(() => {
    setProseTOC([]);
    setProseContent(null);
    setProseSectionIdx(0);
    setProseError(null);
  }, [currentSource]);

  // Fetch Table of Contents once when user opens the English Prose (PD) tab
  useEffect(() => {
    if (!proseMeta || readerTab !== 'prose' || !currentSource || proseTOC.length > 0) return;
    let cancelled = false;
    fetch(`${apiBaseUrl}/api/prose?source=${encodeURIComponent(currentSource)}&list=1`)
      .then(r => {
        if (!r.ok) throw new Error('Could not load English prose index');
        return r.json();
      })
      .then(data => {
        if (!cancelled) {
          setProseTOC(Array.isArray(data.sections) ? data.sections : []);
        }
      })
      .catch(err => {
        if (!cancelled) setProseError(err.message || 'English prose unavailable');
      });
    return () => { cancelled = true; };
  }, [apiBaseUrl, currentSource, proseMeta, proseTOC.length, readerTab]);

  // Fetch selected section's seamless prose paragraphs (cached + no blank flicker)
  useEffect(() => {
    if (!proseMeta || readerTab !== 'prose' || !currentSource) return;
    const cacheKey = `${currentSource}::${proseSectionIdx}`;
    const cached = proseCacheRef.current[cacheKey];
    if (cached) {
      setProseContent(cached);
      setProseError(null);
      setProseSectionLoading(false);
      return;
    }
    let cancelled = false;
    setProseSectionLoading(true);
    setProseError(null);
    fetch(`${apiBaseUrl}/api/prose?source=${encodeURIComponent(currentSource)}&section=${proseSectionIdx}`)
      .then(r => {
        if (!r.ok) throw new Error('Could not load English prose section');
        return r.json();
      })
      .then(data => {
        if (!cancelled) {
          const item = {
            chapter: data.chapter || currentSource,
            author: data.author || proseMeta.translator,
            paragraphs: Array.isArray(data.paragraphs) ? data.paragraphs : [],
            total_sections: Number(data.total_sections || 0),
          };
          proseCacheRef.current[cacheKey] = item;
          setProseContent(item);
        }
      })
      .catch(err => {
        if (!cancelled) setProseError(err.message || 'English prose unavailable');
      })
      .finally(() => {
        if (!cancelled) setProseSectionLoading(false);
      });
    return () => { cancelled = true; };
  }, [apiBaseUrl, currentSource, proseMeta, proseSectionIdx, readerTab]);

  // React Query client for cached, deduplicated navigation across chapters & Vedas
  const queryClient = useQueryClient();

  const fetchJson = useCallback(async <T,>(url: string): Promise<T> => {
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Request failed (${res.status})`);
    }
    return res.json() as Promise<T>;
  }, []);

  // Direct Universal Search State
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<VerseData[]>([]);
  const [vedaSearchResults, setVedaSearchResults] = useState<VedaMantra[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchContainerRef = useRef<HTMLDivElement | null>(null);

  const [prevSearchQuery, setPrevSearchQuery] = useState(searchQuery);
  if (searchQuery !== prevSearchQuery) {
    setPrevSearchQuery(searchQuery);
    if (!searchQuery.trim() || searchQuery.trim().length < 2) {
      setSearchResults([]);
      setVedaSearchResults([]);
      setIsSearching(false);
    }
  }

  // Progressive Lazy Loading Observer (Batches 25 verses at a time when scrolling near bottom)
  useEffect(() => {
    const currentRef = loadMoreRef.current;
    if (!currentRef) return;

    const observer = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting) {
        setVisibleCount(prev => prev + 25);
      }
    }, { rootMargin: '800px' });

    observer.observe(currentRef);
    return () => {
      observer.disconnect();
    };
  }, [chapterData.length, vedaMantras.length, visibleCount]);

  // Debounced search effect with AbortController to cancel stale in-flight queries
  useEffect(() => {
    if (!searchQuery.trim() || searchQuery.trim().length < 2) {
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setIsSearching(true);
      try {
        const [scripRes, vedaRes] = await Promise.all([
          fetch(`${apiBaseUrl}/api/search?q=${encodeURIComponent(searchQuery.trim())}`, { signal: controller.signal }).catch(() => null),
          fetch(`${apiBaseUrl}/api/veda/search?q=${encodeURIComponent(searchQuery.trim())}`, { signal: controller.signal }).catch(() => null),
        ]);

        if (scripRes && scripRes.ok) {
          const sData = await scripRes.json();
          setSearchResults(Array.isArray(sData) ? sData : []);
        } else {
          setSearchResults([]);
        }

        if (vedaRes && vedaRes.ok) {
          const vData = await vedaRes.json();
          setVedaSearchResults(Array.isArray(vData) ? vData : []);
        } else {
          setVedaSearchResults([]);
        }
      } catch (err: unknown) {
        if ((err as Error)?.name !== 'AbortError') {
          console.error('Search error:', err);
        }
      } finally {
        setIsSearching(false);
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [searchQuery, apiBaseUrl]);

  // Global Keyboard Shortcuts (Ctrl+K, Esc, [ and ] for chapters)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as HTMLElement)?.tagName)) {
        if (e.key === 'Escape') {
          setIsSearchOpen(false);
          setIsTocDrawerOpen(false);
          (e.target as HTMLElement).blur();
        }
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
        setIsSearchOpen(true);
        return;
      }
      if (e.key === 'Escape') {
        setIsSearchOpen(false);
        setIsTocDrawerOpen(false);
        return;
      }
      if (e.key === ']' || (e.altKey && e.key === 'ArrowRight')) {
        goToNextChapterRef.current?.();
      } else if (e.key === '[' || (e.altKey && e.key === 'ArrowLeft')) {
        goToPrevChapterRef.current?.();
      }
    };

    const handleClickOutside = (e: MouseEvent) => {
      if (searchContainerRef.current && !searchContainerRef.current.contains(e.target as Node)) {
        setIsSearchOpen(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  // Fetch sources and vedas on mount (cached via React Query)
  useEffect(() => {
    async function fetchSourcesAndVedas() {
      try {
        setIsLoading(true);
        const [sData, vData] = await Promise.all([
          queryClient
            .fetchQuery({
              queryKey: ['sources', apiBaseUrl],
              queryFn: () => fetchJson<SourceData[]>(`${apiBaseUrl}/api/read`),
            })
            .catch(() => null),
          queryClient
            .fetchQuery({
              queryKey: ['vedas', apiBaseUrl],
              queryFn: () => fetchJson<VedaInfo[]>(`${apiBaseUrl}/api/veda/read`),
            })
            .catch(() => null),
        ]);

        if (Array.isArray(sData)) {
          const nonVedaSources = sData.filter(
            s => !['Rigveda', 'Yajurveda', 'Samaveda', 'Atharva Veda', 'Yajur Veda'].includes(s.name)
          );
          setSources(nonVedaSources);
        }

        if (Array.isArray(vData)) {
          setVedas(vData);
        }
      } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : 'Failed to load scriptures.';
        setError(errMsg);
      } finally {
        setIsLoading(false);
      }
    }
    fetchSourcesAndVedas();
  }, [apiBaseUrl, queryClient, fetchJson]);

  // Helper for rock-solid smooth scrolling to target verse/mantra with visual pulse
  const scrollToTargetElement = (selectors: string[]) => {
    let attempts = 0;
    const tryScroll = () => {
      attempts++;
      for (const sel of selectors) {
        const el = document.getElementById(sel) || document.querySelector(sel);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'start' });
          el.classList.add('ring-2', 'ring-saffron-500', 'dark:ring-amber-400', 'ring-offset-2', 'rounded-3xl', 'transition-all');
          setTimeout(() => {
            el.classList.remove('ring-2', 'ring-saffron-500', 'dark:ring-amber-400', 'ring-offset-2', 'rounded-3xl');
          }, 3500);
          return;
        }
      }
      if (attempts < 15) {
        setTimeout(tryScroll, 100);
      }
    };
    setTimeout(tryScroll, 80);
  };

  // ---------------- Veda Handlers ----------------
  const loadVedaSource = async (veda: VedaInfo, targetDivision?: number, targetDivision2?: number, targetMantraNum?: number) => {
    setIsLoading(true);
    setError(null);
    setCurrentVeda(veda);
    setCurrentSource(null);
    setCurrentCategory('VEDAS');
    setCurrentVedaSection(null);
    setVedaMantras([]);
    try {
      const data = await queryClient.fetchQuery({
        queryKey: ['veda-sections', apiBaseUrl, veda.id],
        queryFn: () => fetchJson<VedaSection[]>(`${apiBaseUrl}/api/veda/read?veda=${veda.id}`),
      });
      setVedaSections(Array.isArray(data) ? data : []);
      if (targetDivision) {
        await loadVedaChapter(veda.id, targetDivision, targetDivision2, targetMantraNum);
      } else if (Array.isArray(data) && data.length > 0) {
        await loadVedaChapter(veda.id, data[0].section_number);
      }
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : 'Failed to load Veda divisions';
      setError(errMsg);
    } finally {
      setIsLoading(false);
    }
  };

  const loadVedaChapter = async (vedaID: string, division1: number, targetDivision2?: number, targetMantraNum?: number) => {
    setIsLoading(true);
    setError(null);
    setCurrentVedaSection(division1);
    setCurrentMantraIndex(0);
    setVisibleCount(30);
    try {
      const queryParams = new URLSearchParams();
      queryParams.set('veda', vedaID);
      queryParams.set('div1', String(division1));
      if (targetDivision2) queryParams.set('div2', String(targetDivision2));
      queryParams.set('v', '2');
      const data = await queryClient.fetchQuery({
        queryKey: ['veda-mantras', apiBaseUrl, vedaID, division1, targetDivision2 ?? null],
        queryFn: () => fetchJson<VedaMantra[]>(`${apiBaseUrl}/api/veda/read?${queryParams.toString()}`),
      });
      const mantrasArray = Array.isArray(data) ? data : [];
      setVedaMantras(mantrasArray);
      setIsTocDrawerOpen(false);

      if (mantrasArray.length > 0) {
        let mIdx = -1;
        if (targetDivision2 && targetMantraNum) {
          mIdx = mantrasArray.findIndex((m: VedaMantra) => m.division_2 === targetDivision2 && (m.division_3 === targetMantraNum || m.krama_number === targetMantraNum));
        }
        if (mIdx < 0 && targetMantraNum) {
          mIdx = mantrasArray.findIndex((m: VedaMantra) => m.division_3 === targetMantraNum || m.krama_number === targetMantraNum);
        }
        if (mIdx < 0 && targetDivision2) {
          mIdx = mantrasArray.findIndex((m: VedaMantra) => m.division_2 === targetDivision2);
        }

        if (mIdx >= 0) {
          setCurrentMantraIndex(mIdx);
          setVisibleCount(prev => Math.max(prev, mIdx + 30));
          scrollToTargetElement([
            `veda-mantra-${mIdx}`,
            `mantra-anchor-${targetMantraNum}`,
            `[data-mantra-anchor="mantra-anchor-${targetMantraNum}"]`,
            `mantra-anchor-${mIdx + 1}`,
          ]);
        } else if (typeof window !== 'undefined') {
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      }
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : 'Failed to load Veda mantras';
      setError(errMsg);
    } finally {
      setIsLoading(false);
    }
  };

  // ---------------- Standard Scripture Handlers ----------------
  const loadSourceAndSection = async (
    sourceName: string,
    chapterNum: number,
    targetVerseNum?: number,
    categoryOverride?: string | null
  ) => {
    setIsLoading(true);
    setError(null);
    setCurrentVeda(null);
    setCurrentSource(sourceName);
    if (categoryOverride !== undefined) {
      setCurrentCategory(categoryOverride);
    }
    try {
      const [secData, chData] = await Promise.all([
        queryClient.fetchQuery({
          queryKey: ['sections', apiBaseUrl, sourceName],
          queryFn: () =>
            fetchJson<SectionData[]>(`${apiBaseUrl}/api/read?source=${encodeURIComponent(sourceName)}`),
        }),
        queryClient.fetchQuery({
          queryKey: ['chapter', apiBaseUrl, sourceName, chapterNum],
          queryFn: () =>
            fetchJson<VerseData[]>(
              `${apiBaseUrl}/api/read?source=${encodeURIComponent(sourceName)}&chapter=${chapterNum}&v=2`
            ),
        }),
      ]);
      setSectionList(Array.isArray(secData) ? secData : []);
      const versesArray = Array.isArray(chData) ? chData : [];
      setChapterData(versesArray);
      setCurrentSection(chapterNum);
      setIsTocDrawerOpen(false);

      if (targetVerseNum && versesArray.length > 0) {
        const vIdx = versesArray.findIndex((v: VerseData) => v.verse_number === targetVerseNum);
        setCurrentVerseIndex(vIdx >= 0 ? vIdx : 0);
        if (vIdx >= 0) {
          setVisibleCount(prev => Math.max(prev, vIdx + 30));
        }
        scrollToTargetElement([
          `verse-anchor-${targetVerseNum}`,
          `[data-verse-number="${targetVerseNum}"]`,
        ]);
      } else {
        setCurrentVerseIndex(0);
        if (typeof window !== 'undefined') {
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      }
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : 'Error loading scripture coordinate';
      setError(errMsg);
    } finally {
      setIsLoading(false);
    }
  };

  const navHandlersRef = useRef({ loadVedaSource, loadSourceAndSection });
  useEffect(() => {
    navHandlersRef.current = { loadVedaSource, loadSourceAndSection };
  });

  // Deep-linking navigation
  useEffect(() => {
    if (!targetCoordinate) return;
    if (vedas.length === 0 && sources.length === 0) return;

    const reqSource = targetCoordinate.sourceName.trim().toLowerCase();
    const normReq = reqSource.replace(/[\s_-]+/g, '');

    const timer = setTimeout(() => {
      // 1. Precise Veda Match (supports 'Rigveda', 'Yajur Veda' -> 'yajurveda', 'Atharva Veda' -> 'atharvaveda')
      const matchedVeda = vedas.find(v => {
        const vIdNorm = v.id.toLowerCase().replace(/[\s_-]+/g, '');
        const vEngNorm = v.name_english.toLowerCase().replace(/[\s_-]+/g, '');
        return (
          vIdNorm === normReq ||
          vEngNorm === normReq ||
          vEngNorm.startsWith(normReq) ||
          normReq.startsWith(vIdNorm) ||
          v.name_sanskrit.toLowerCase() === reqSource
        );
      });

      if (matchedVeda) {
        navHandlersRef.current.loadVedaSource(
          matchedVeda,
          targetCoordinate.chapterNumber,
          targetCoordinate.division2,
          targetCoordinate.verseNumber
        );
        return;
      }

      // 2. Exact Scripture Match first (to prevent partial matches like 'Ashtavakra Gita' -> 'Bhagavad Gita')
      let matchedSource = sources.find(s => {
        const sNorm = s.name.toLowerCase().replace(/[\s_-]+/g, '');
        return sNorm === normReq || s.name.toLowerCase() === reqSource;
      });

      // 3. Fallback Scripture Match (prefix or includes)
      if (!matchedSource) {
        matchedSource = sources.find(s => {
          const sNorm = s.name.toLowerCase().replace(/[\s_-]+/g, '');
          return sNorm.startsWith(normReq) || normReq.startsWith(sNorm);
        });
      }

      if (matchedSource) {
        const isGitaText = matchedSource.name === 'Bhagavad Gita' || matchedSource.name.toLowerCase().includes('gita');
        navHandlersRef.current.loadSourceAndSection(
          matchedSource.name,
          targetCoordinate.chapterNumber,
          targetCoordinate.verseNumber,
          isGitaText ? 'Gita' : matchedSource.type
        );
      }
    }, 40);

    return () => clearTimeout(timer);
  }, [targetCoordinate, sources, vedas]);

  const loadSource = async (sourceName: string, initialChapter?: number) => {
    setIsLoading(true);
    setError(null);
    setCurrentSource(sourceName);
    setCurrentVeda(null);
    setCurrentSection(null);
    setChapterData([]);
    const isGitaText = sourceName === 'Bhagavad Gita' || sourceName.toLowerCase().includes('gita');
    setCurrentCategory(isGitaText ? 'Gita' : (sources.find(s => s.name === sourceName)?.type || null));
    try {
      const data = await queryClient.fetchQuery({
        queryKey: ['sections', apiBaseUrl, sourceName],
        queryFn: () =>
          fetchJson<SectionData[]>(`${apiBaseUrl}/api/read?source=${encodeURIComponent(sourceName)}`),
      });
      setSectionList(Array.isArray(data) ? data : []);
      if (Array.isArray(data) && data.length > 0) {
        const chapToLoad = initialChapter || data[0].chapter_number;
        await loadChapter(sourceName, chapToLoad);
      }
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : 'Failed to load chapters';
      setError(errMsg);
    } finally {
      setIsLoading(false);
    }
  };

  const loadChapter = async (sourceName: string, chapterNumber: number) => {
    setIsLoading(true);
    setError(null);
    setCurrentSection(chapterNumber);
    setCurrentVerseIndex(0);
    setVisibleCount(30);
    try {
      const data = await queryClient.fetchQuery({
        queryKey: ['chapter', apiBaseUrl, sourceName, chapterNumber],
        queryFn: () =>
          fetchJson<VerseData[]>(
            `${apiBaseUrl}/api/read?source=${encodeURIComponent(sourceName)}&chapter=${chapterNumber}&v=2`
          ),
      });
      setChapterData(Array.isArray(data) ? data : []);
      setIsTocDrawerOpen(false);
      if (typeof window !== 'undefined') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : 'Failed to load chapter verses';
      setError(errMsg);
    } finally {
      setIsLoading(false);
    }
  };

  const handleSelectSearchResult = async (verse: VerseData) => {
    setIsSearchOpen(false);
    setSearchQuery('');
    setSearchResults([]);
    setVedaSearchResults([]);

    const isGitaText = verse.source_name === 'Bhagavad Gita' || verse.source_name.toLowerCase().includes('gita');
    const matchedSource = sources.find(s => s.name.toLowerCase() === verse.source_name.toLowerCase());
    if (matchedSource || isGitaText) {
      const srcName = matchedSource ? matchedSource.name : verse.source_name;
      setCurrentCategory(isGitaText ? 'Gita' : (matchedSource?.type || 'Itihasa/Smriti'));
      setCurrentSource(srcName);
      await loadSourceAndSection(srcName, verse.chapter_number, verse.verse_number);
    }
  };

  const handleSelectVedaSearchResult = async (mantra: VedaMantra) => {
    setIsSearchOpen(false);
    setSearchQuery('');
    setSearchResults([]);
    setVedaSearchResults([]);

    const matchedVeda = vedas.find(v => v.id === mantra.veda_id);
    if (matchedVeda) {
      setCurrentCategory('VEDAS');
      setCurrentVeda(matchedVeda);
      await loadVedaChapter(matchedVeda.id, mantra.division_1);
    }
  };

  // Chapter Navigation (Previous / Next)
  const goToNextChapter = () => {
    if (currentVeda && currentVedaSection !== null) {
      const currentIdx = vedaSections.findIndex(s => s.section_number === currentVedaSection);
      if (currentIdx >= 0 && currentIdx < vedaSections.length - 1) {
        loadVedaChapter(currentVeda.id, vedaSections[currentIdx + 1].section_number);
      }
    } else if (currentSource && currentSection !== null) {
      const currentIdx = sectionList.findIndex(s => s.chapter_number === currentSection);
      if (currentIdx >= 0 && currentIdx < sectionList.length - 1) {
        loadChapter(currentSource, sectionList[currentIdx + 1].chapter_number);
      }
    }
  };

  const goToPrevChapter = () => {
    if (currentVeda && currentVedaSection !== null) {
      const currentIdx = vedaSections.findIndex(s => s.section_number === currentVedaSection);
      if (currentIdx > 0) {
        loadVedaChapter(currentVeda.id, vedaSections[currentIdx - 1].section_number);
      }
    } else if (currentSource && currentSection !== null) {
      const currentIdx = sectionList.findIndex(s => s.chapter_number === currentSection);
      if (currentIdx > 0) {
        loadChapter(currentSource, sectionList[currentIdx - 1].chapter_number);
      }
    }
  };

  useEffect(() => {
    goToNextChapterRef.current = goToNextChapter;
    goToPrevChapterRef.current = goToPrevChapter;
  });

  const goToVerseIndex = (idx: number) => {
    setVisibleCount(prev => Math.max(prev, idx + 30));
    if (currentVeda) {
      setCurrentMantraIndex(idx);
    } else {
      setCurrentVerseIndex(idx);
    }
    setTimeout(() => {
      const element = currentVeda
        ? (document.getElementById(`mantra-anchor-${vedaMantras[idx]?.division_3}`) || 
           document.getElementById(`verse-anchor-${idx + 1}`) ||
           document.getElementById(`mantra-anchor-${idx + 1}`))
        : document.getElementById(`verse-anchor-${chapterData[idx]?.verse_number}`);
      if (element) {
        element.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 80);
  };

  const handleDirectVerseJump = (e: React.FormEvent) => {
    e.preventDefault();
    const num = parseInt(verseJumpInput.trim(), 10);
    if (isNaN(num) || num <= 0) return;
    if (currentVeda) {
      if (num <= vedaMantras.length) {
        goToVerseIndex(num - 1);
      }
    } else {
      const idx = chapterData.findIndex(v => v.verse_number === num);
      if (idx >= 0) {
        goToVerseIndex(idx);
      }
    }
    setVerseJumpInput('');
  };

  // Group Sources by Type Category (Dedicated Gitas section: Bhagavad Gita, Ashtavakra Gita, Avadhuta Gita)
  const gitaSources = useMemo(() => {
    return sources.filter(s => s.name === 'Bhagavad Gita' || s.name.toLowerCase().includes('gita') || s.type === 'gita');
  }, [sources]);

  const epicsSources = useMemo(() => {
    return sources.filter(s => s.type === 'Itihasa/Smriti' && s.name !== 'Bhagavad Gita' && !s.name.toLowerCase().includes('gita'));
  }, [sources]);

  const puranaSources = useMemo(() => {
    return sources.filter(s => (s.type === 'Purana' || s.type === 'purana') && !s.name.toLowerCase().includes('gita'));
  }, [sources]);

  const upanishadSources = useMemo(() => {
    return sources.filter(s => s.type === 'Shruti' && !s.name.toLowerCase().includes('gita'));
  }, [sources]);

  const upanishadsByVeda = useMemo(() => {
    const groups: Record<VedicTradition, SourceData[]> = {
      'Rigveda': [],
      'Shukla Yajurveda': [],
      'Krishna Yajurveda': [],
      'Samaveda': [],
      'Atharvaveda': []
    };
    upanishadSources.forEach(s => {
      const canon = getUpanishadByDbName(s.name);
      if (canon && groups[canon.veda]) {
        groups[canon.veda].push(s);
      } else {
        groups['Shukla Yajurveda'].push(s);
      }
    });
    return groups;
  }, [upanishadSources]);

  const currentUpanishadCanon = useMemo(() => {
    return currentSource ? getUpanishadByDbName(currentSource) : undefined;
  }, [currentSource]);

  const sutraSources = useMemo(() => {
    return sources.filter(s => s.type === 'Sutra' && !s.name.toLowerCase().includes('gita'));
  }, [sources]);

  // Group Multi-Division Chapters (Skandhas, Parvas, Kandas, Samhitas)
  const sectionSubdivisionMap = useMemo(() => {
    if (!currentSource || sectionList.length <= 15) return null;
    const hasSubdivisions = sectionList.some(sec => sec.chapter_name.includes(','));
    if (hasSubdivisions) {
      const groups: Record<string, SectionData[]> = {};
      sectionList.forEach(sec => {
        const groupKey = sec.chapter_name.split(',')[0].trim();
        if (!groups[groupKey]) groups[groupKey] = [];
        groups[groupKey].push(sec);
      });
      return groups;
    }
    return null;
  }, [currentSource, sectionList]);

  // Group Veda Divisions (Purvarchika, Mahanamyarchika, Uttararchika, Mandalas, Adhyayas, Kandas)
  const vedaSectionSubdivisionMap = useMemo(() => {
    if (!currentVeda || vedaSections.length === 0) return null;
    if (currentVeda.id === 'samaveda') {
      const groups: Record<string, VedaSection[]> = {
        'पूर्वार्चिकः (Purvarchika - 6 Prapathakas)': [],
        'महानाम्न्यार्चिकः (Mahanamyarchika)': [],
        'उत्तरार्चिकः (Uttararchika - 9 Prapathakas)': [],
      };
      vedaSections.forEach(sec => {
        if (sec.section_number <= 6) {
          groups['पूर्वार्चिकः (Purvarchika - 6 Prapathakas)'].push(sec);
        } else if (sec.section_number === 7) {
          groups['महानाम्न्यार्चिकः (Mahanamyarchika)'].push(sec);
        } else {
          groups['उत्तरार्चिकः (Uttararchika - 9 Prapathakas)'].push(sec);
        }
      });
      return groups;
    }
    return null;
  }, [currentVeda, vedaSections]);

  // Active Chapter Title & Sub-division
  const activeChapterInfo = useMemo(() => {
    if (currentVeda) {
      const sec = vedaSections.find(s => s.section_number === currentVedaSection);
      return {
        title: sec ? sec.section_name : 'Vedic Chanting',
        subtitle: currentVeda.name_sanskrit,
        total: vedaMantras.length,
      };
    }
    if (currentSource && chapterData.length > 0) {
      const chName = chapterData[0]?.chapter_name || `Chapter ${currentSection}`;
      return {
        title: chName === currentSource ? 'Complete Scripture' : chName,
        subtitle: currentSource,
        total: chapterData.length,
      };
    }
    return null;
  }, [currentVeda, currentVedaSection, vedaSections, vedaMantras, currentSource, chapterData, currentSection]);

  // Filtered TOC Chapter List
  const filteredSections = useMemo(() => {
    if (!tocFilterQuery.trim()) return sectionList;
    const q = tocFilterQuery.toLowerCase();
    return sectionList.filter(s => 
      s.chapter_name.toLowerCase().includes(q) || 
      String(s.chapter_number).includes(q)
    );
  }, [sectionList, tocFilterQuery]);

  const filteredVedaSections = useMemo(() => {
    if (!tocFilterQuery.trim()) return vedaSections;
    const q = tocFilterQuery.toLowerCase();
    return vedaSections.filter(s => 
      s.section_name.toLowerCase().includes(q) || 
      String(s.section_number).includes(q)
    );
  }, [vedaSections, tocFilterQuery]);

  const isReading = Boolean((currentSource && currentSection) || (currentVeda && currentVedaSection));

  // Dynamically detect which languages actually exist for the current text / Veda
  const availableTextLanguages = useMemo(() => {
    if (currentVeda) {
      if (currentVeda.id === 'rigveda' || currentVeda.id === 'yajurveda') return ['english', 'hindi'];
      return ['hindi'];
    }
    if (chapterData && chapterData.length > 0) {
      const langs = new Set<string>();
      chapterData.forEach(v => {
        v.translations?.forEach(t => {
          if (t.language) langs.add(t.language.toLowerCase());
        });
        v.commentaries?.forEach(c => {
          if (c.language) langs.add(c.language.toLowerCase());
        });
      });
      const res: string[] = [];
      if (langs.has('english')) res.push('english');
      if (langs.has('hindi')) res.push('hindi');
      return res.length > 0 ? res : ['english', 'hindi'];
    }
    return ['english', 'hindi'];
  }, [currentVeda, chapterData]);

  const effectiveLanguage = useMemo(() => {
    if (availableTextLanguages.includes(preferredLanguage)) {
      return preferredLanguage;
    }
    return availableTextLanguages[0] || 'english';
  }, [availableTextLanguages, preferredLanguage]);

  const resetToLibrary = () => {
    setCurrentCategory(null);
    setCurrentSource(null);
    setCurrentVeda(null);
    setCurrentSection(null);
    setCurrentVedaSection(null);
    setChapterData([]);
    setVedaMantras([]);
  };

  const handleAskAboutMantra = useCallback((m: VedaMantra) => {
    if (onAskAboutVerse) {
      onAskAboutVerse({
        id: m.krama_number,
        section_id: m.division_1,
        verse_number: m.division_3,
        sanskrit_text: m.sanskrit_svara || m.sanskrit_plain,
        transliteration: m.transliteration_iast || '',
        word_meanings: m.word_meanings?.[0]?.padartha_text || '',
        source_name: m.veda_name,
        chapter_name: m.coordinate_str,
        chapter_number: m.division_1,
        translations: m.bhashyas?.filter(b => b.bhavartha).map(b => ({
          language: b.language || 'hindi',
          text: b.bhavartha || '',
          author: b.author || '',
        })) || [],
        commentaries: [],
      });
    }
  }, [onAskAboutVerse]);

  return (
    <div className="space-y-4 max-w-5xl mx-auto pb-24 px-2 sm:px-4">
      {/* 1. UNIVERSAL TOP BAR (Sticky Search & Quick Navigation Bar) */}
      <div className="sticky top-[52px] sm:top-[58px] z-30 space-y-2 transition-all">
        {/* Universal Search Bar */}
        <UniversalSearchModal
          searchQuery={searchQuery}
          setSearchQuery={setSearchQuery}
          isSearchOpen={isSearchOpen}
          setIsSearchOpen={setIsSearchOpen}
          isSearching={isSearching}
          searchResults={searchResults}
          vedaSearchResults={vedaSearchResults}
          onSelectSearchResult={handleSelectSearchResult}
          onSelectVedaSearchResult={handleSelectVedaSearchResult}
          searchInputRef={searchInputRef}
          searchContainerRef={searchContainerRef}
        />

        {/* 1-Click Fast Scripture & Navigation Bar */}
        <div className="bg-white/95 dark:bg-[#0d121d]/95 backdrop-blur-md p-2 sm:p-2.5 rounded-2xl border border-cream-400 dark:border-amber-500/20 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-2.5">
          {/* Left: Breadcrumbs & Instant Scripture Switcher */}
          <div className="flex items-center gap-1.5 sm:gap-2 text-xs flex-1 min-w-0 w-full sm:w-auto">
            {/* Library Home Button */}
            <button
              type="button"
              onClick={resetToLibrary}
              className="flex items-center gap-1 px-2.5 py-1.5 bg-cream-100 dark:bg-slate-900 hover:bg-cream-200 dark:hover:bg-slate-800 rounded-xl border border-cream-400/80 dark:border-amber-500/30 text-xs font-bold text-stone-700 dark:text-slate-300 hover:text-saffron-800 dark:hover:text-amber-300 transition-colors cursor-pointer shadow-2xs shrink-0"
              title="Return to Sacred Library Home"
            >
              <Compass className="w-3.5 h-3.5 text-saffron-600 dark:text-amber-400" />
              <span className="hidden xs:inline sm:inline">Library</span>
            </button>

            {/* Quick Scripture Dropdown */}
            <div className="relative flex-1 min-w-0 max-w-[170px] sm:max-w-[220px] md:max-w-[260px] flex items-center">
              <select
                value={currentVeda ? currentVeda.id : (currentSource || '')}
                onChange={(e) => {
                  const val = e.target.value;
                  if (!val) {
                    resetToLibrary();
                    return;
                  }
                  const matchedVeda = vedas.find(v => v.id === val);
                  if (matchedVeda) {
                    loadVedaSource(matchedVeda);
                  } else {
                    const matchedSrc = sources.find(s => s.name === val);
                    if (matchedSrc) {
                      loadSource(matchedSrc.name);
                    }
                  }
                }}
                className="w-full bg-cream-100 dark:bg-slate-900 text-saffron-950 dark:text-amber-300 font-bold px-2.5 sm:px-3 py-1.5 rounded-xl border border-cream-400/80 dark:border-amber-500/30 text-xs focus:outline-none cursor-pointer pr-6 appearance-none font-cinzel shadow-2xs truncate"
              >
                <option value="">Select Scripture...</option>

                {/* 1. Dedicated Gitas Section */}
                <optgroup label="Gitas (गीता)" className="font-bold dark:bg-slate-900">
                  {gitaSources.length > 0 ? (
                    gitaSources.map(s => (
                      <option key={s.id} value={s.name}>{s.name}</option>
                    ))
                  ) : (
                    <option value="Bhagavad Gita">Bhagavad Gita</option>
                  )}
                </optgroup>

                {/* 2. The Four Vedas */}
                <optgroup label="The Four Vedas (वेद संहिता)" className="font-bold dark:bg-slate-900">
                  {vedas.map(v => (
                    <option key={v.id} value={v.id}>{v.name_sanskrit} ({v.name_english})</option>
                  ))}
                </optgroup>
                
                {/* 3. The Puranas */}
                <optgroup label="The Puranas (पुराण)" className="font-bold dark:bg-slate-900">
                  {puranaSources.map(s => (
                    <option key={s.id} value={s.name}>{s.name}</option>
                  ))}
                </optgroup>

                {/* 4. Epics & Smriti (Mahabharata, Ramayana) */}
                <optgroup label="Epics & Smriti (इतिहास)" className="font-bold dark:bg-slate-900">
                  {epicsSources.map(s => (
                    <option key={s.id} value={s.name}>{s.name}</option>
                  ))}
                </optgroup>

                {/* 5. Upanishads by Vedic Tradition */}
                {upanishadsByVeda['Rigveda'].length > 0 && (
                  <optgroup label="Upanishads — Rigveda (ऋग्वेद)" className="font-bold dark:bg-slate-900">
                    {upanishadsByVeda['Rigveda'].map(s => (
                      <option key={s.id} value={s.name}>{s.name}</option>
                    ))}
                  </optgroup>
                )}
                {upanishadsByVeda['Shukla Yajurveda'].length > 0 && (
                  <optgroup label="Upanishads — Shukla Yajur (शुक्ल यजुर्वेद)" className="font-bold dark:bg-slate-900">
                    {upanishadsByVeda['Shukla Yajurveda'].map(s => (
                      <option key={s.id} value={s.name}>{s.name}</option>
                    ))}
                  </optgroup>
                )}
                {upanishadsByVeda['Krishna Yajurveda'].length > 0 && (
                  <optgroup label="Upanishads — Krishna Yajur (कृष्ण यजुर्वेद)" className="font-bold dark:bg-slate-900">
                    {upanishadsByVeda['Krishna Yajurveda'].map(s => (
                      <option key={s.id} value={s.name}>{s.name}</option>
                    ))}
                  </optgroup>
                )}
                {upanishadsByVeda['Samaveda'].length > 0 && (
                  <optgroup label="Upanishads — Samaveda (सामवेद)" className="font-bold dark:bg-slate-900">
                    {upanishadsByVeda['Samaveda'].map(s => (
                      <option key={s.id} value={s.name}>{s.name}</option>
                    ))}
                  </optgroup>
                )}
                {upanishadsByVeda['Atharvaveda'].length > 0 && (
                  <optgroup label="Upanishads — Atharvaveda (अथर्ववेद)" className="font-bold dark:bg-slate-900">
                    {upanishadsByVeda['Atharvaveda'].map(s => (
                      <option key={s.id} value={s.name}>{s.name}</option>
                    ))}
                  </optgroup>
                )}

                {/* 6. Sutras */}
                <optgroup label="Sutras (दर्शन सूत्र)" className="font-bold dark:bg-slate-900">
                  {sutraSources.map(s => (
                    <option key={s.id} value={s.name}>{s.name}</option>
                  ))}
                </optgroup>
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-saffron-700 dark:text-amber-400 absolute right-2 pointer-events-none" />
            </div>

            {/* Quick Chapter Selector Dropdown with Sub-Division Groups */}
            {isReading && (
              <div className="relative flex-1 min-w-0 max-w-[150px] sm:max-w-[200px] md:max-w-[240px] flex items-center">
                <select
                  value={currentVeda ? (currentVedaSection || '') : (currentSection || '')}
                  onChange={(e) => {
                    const num = Number(e.target.value);
                    if (currentVeda) {
                      loadVedaChapter(currentVeda.id, num);
                    } else if (currentSource) {
                      loadChapter(currentSource, num);
                    }
                  }}
                  className="w-full bg-cream-100 dark:bg-slate-900 text-stone-900 dark:text-slate-100 font-semibold px-2.5 sm:px-3 py-1.5 rounded-xl border border-cream-400/80 dark:border-amber-500/30 text-xs focus:outline-none cursor-pointer pr-6 appearance-none shadow-2xs truncate"
                >
                  {currentVeda ? (
                    vedaSectionSubdivisionMap ? (
                      Object.keys(vedaSectionSubdivisionMap).map(groupName => (
                        <optgroup key={groupName} label={groupName} className="font-bold dark:bg-slate-900">
                          {vedaSectionSubdivisionMap[groupName].map(sec => (
                            <option key={sec.id} value={sec.section_number}>
                              {sec.section_name} ({sec.total_mantras} Mantras)
                            </option>
                          ))}
                        </optgroup>
                      ))
                    ) : (
                      vedaSections.map(sec => (
                        <option key={sec.id} value={sec.section_number}>
                          {sec.section_name} ({sec.total_mantras} Mantras)
                        </option>
                      ))
                    )
                  ) : sectionSubdivisionMap ? (
                    Object.keys(sectionSubdivisionMap).map(groupName => (
                      <optgroup key={groupName} label={groupName} className="font-bold dark:bg-slate-900">
                        {sectionSubdivisionMap[groupName].map(sec => (
                          <option key={sec.id} value={sec.chapter_number}>
                            {sec.chapter_name.includes(',') ? sec.chapter_name.split(',')[1].trim() : sec.chapter_name}
                          </option>
                        ))}
                      </optgroup>
                    ))
                  ) : (
                    sectionList.map(sec => (
                      <option key={sec.id} value={sec.chapter_number}>
                        {sec.chapter_name === currentSource ? 'Complete Text' : sec.chapter_name}
                      </option>
                    ))
                  )}
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-stone-500 dark:text-slate-400 absolute right-2 pointer-events-none" />
              </div>
            )}
          </div>

          {/* Right: Usability Toolset (Chapter Flippers, TOC Drawer) */}
          {isReading && (
            <div className="flex items-center justify-between sm:justify-end gap-1.5 w-full sm:w-auto pt-1 sm:pt-0 border-t sm:border-t-0 border-cream-200/80 dark:border-slate-800/80 shrink-0">
              <div className="flex items-center gap-1">
                {/* Quick Chapter Flippers */}
                <button
                  type="button"
                  onClick={goToPrevChapter}
                  title="Previous Chapter ([)"
                  className="p-1.5 bg-cream-100 dark:bg-slate-900 hover:bg-cream-200 dark:hover:bg-slate-800 rounded-xl border border-cream-400/80 dark:border-amber-500/30 text-stone-700 dark:text-slate-300 hover:text-saffron-800 dark:hover:text-amber-300 transition-colors cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>

                <button
                  type="button"
                  onClick={goToNextChapter}
                  title="Next Chapter (])"
                  className="p-1.5 bg-cream-100 dark:bg-slate-900 hover:bg-cream-200 dark:hover:bg-slate-800 rounded-xl border border-cream-400/80 dark:border-amber-500/30 text-stone-700 dark:text-slate-300 hover:text-saffron-800 dark:hover:text-amber-300 transition-colors cursor-pointer"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex items-center gap-1.5 ml-auto sm:ml-0">
                {/* Upanishad 108 Canon Shortcut Badge */}
                {currentUpanishadCanon && (
                  <Link
                    href="/upanishads"
                    className="flex items-center gap-1.5 px-2.5 py-1.5 bg-gradient-to-r from-saffron-100 to-amber-100 dark:from-amber-950/60 dark:to-slate-900 text-saffron-950 dark:text-amber-300 font-bold rounded-xl border border-saffron-300 dark:border-amber-500/30 text-xs transition-all cursor-pointer shadow-2xs hover:scale-105"
                    title="Explore 108 Upanishads Canon"
                  >
                    <ScrollText className="w-3.5 h-3.5 text-saffron-700 dark:text-amber-400" />
                    <span className="hidden sm:inline">{currentUpanishadCanon.veda} • #{currentUpanishadCanon.muktikaNumber}</span>
                    <span className="sm:hidden">108 Canon</span>
                  </Link>
                )}

                {/* Table of Contents Drawer Toggle Button */}
                <button
                  type="button"
                  onClick={() => setIsTocDrawerOpen(true)}
                  className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 bg-saffron-100 dark:bg-amber-950/40 hover:bg-saffron-200 dark:hover:bg-amber-900/50 text-saffron-950 dark:text-amber-300 font-bold rounded-xl border border-saffron-300 dark:border-amber-500/30 text-xs transition-colors cursor-pointer shadow-2xs"
                >
                  <Menu className="w-3.5 h-3.5" />
                  <span>Index</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
      {/* 2. TABLE OF CONTENTS SLIDE-OVER DRAWER */}
      <ReaderTOCDrawer
        isOpen={isTocDrawerOpen}
        onClose={() => setIsTocDrawerOpen(false)}
        currentVeda={currentVeda}
        currentSource={currentSource}
        vedaSections={vedaSections}
        sectionList={sectionList}
        currentVedaSection={currentVedaSection}
        currentSection={currentSection}
        tocFilterQuery={tocFilterQuery}
        setTocFilterQuery={setTocFilterQuery}
        vedaSectionSubdivisionMap={vedaSectionSubdivisionMap}
        sectionSubdivisionMap={sectionSubdivisionMap}
        filteredVedaSections={filteredVedaSections}
        filteredSections={filteredSections}
        onSelectVedaChapter={(vId, secNum) => loadVedaChapter(vId, secNum)}
        onSelectChapter={(sName, chNum) => loadChapter(sName, chNum)}
      />

      {error && (
        <div className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/40 text-red-700 dark:text-red-300 px-5 py-4 rounded-2xl text-xs font-semibold">
          {error}
        </div>
      )}

      {isLoading && (
        <div className="flex flex-col items-center justify-center py-16 space-y-4">
          <div className="w-10 h-10 border-2 border-saffron-300 dark:border-amber-500/30 border-t-saffron-600 dark:border-t-amber-500 rounded-full animate-spin" />
          <div className="text-saffron-950 dark:text-amber-300 text-sm font-bold tracking-wide animate-pulse">
            Opening sacred scripture...
          </div>
        </div>
      )}

      {/* 3. SACRED LIBRARY VIEW (When no scripture is actively opened) */}
      {!isLoading && !isReading && (
        <div className="space-y-6 pt-2">
          {/* Category Filter Pills */}
          <div className="flex items-center justify-center flex-wrap gap-2">
            {[
              { id: 'ALL', label: 'All Sacred Library' },
              { id: 'Gita', label: 'Gita (गीता)' },
              { id: 'VEDAS', label: 'The Four Vedas (वेद)' },
              { id: 'Purana', label: 'Puranas (पुराण)' },
              { id: 'Itihasa/Smriti', label: 'Epics & Itihasa (इतिहास)' },
              { id: 'Shruti', label: 'Upanishads & Sutras (दर्शन)' },
            ].map(cat => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setCurrentCategory(cat.id === 'ALL' ? null : cat.id)}
                className={`px-3.5 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer ${
                  (cat.id === 'ALL' && !currentCategory) || currentCategory === cat.id
                    ? 'bg-saffron-500 text-white shadow-xs'
                    : 'bg-white dark:bg-slate-900 border border-cream-400 dark:border-amber-500/20 text-stone-700 dark:text-slate-300 hover:bg-cream-100 dark:hover:bg-slate-800'
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>

          {/* Scripture Cards Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
            
            {/* 1. Dedicated Gitas Cards */}
            {(!currentCategory || currentCategory === 'Gita') && gitaSources.map((src) => (
              <button 
                key={src.id} 
                onClick={() => loadSource(src.name)} 
                className="group p-5 bg-white dark:bg-[#0d121d] border border-cream-400 dark:border-amber-500/20 hover:border-saffron-400 dark:hover:border-amber-500/50 rounded-3xl shadow-xs hover:shadow-md transition-all duration-300 text-left flex flex-col justify-between h-40 cursor-pointer hover:-translate-y-0.5"
              >
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[10px] font-extrabold uppercase tracking-wider text-saffron-700 dark:text-amber-400 bg-saffron-50 dark:bg-slate-800 px-2 py-0.5 rounded border border-saffron-200 dark:border-amber-500/20">
                      Gita (गीता)
                    </span>
                    <span className="text-[11px] font-bold text-saffron-700 dark:text-amber-400 font-cinzel">
                      {src.name === 'Bhagavad Gita' ? '701 Verses' : src.name === 'Ashtavakra Gita' ? '298 Verses' : '271 Verses'}
                    </span>
                  </div>
                  <p className="text-base font-bold font-cinzel text-saffron-950 dark:text-amber-300 group-hover:text-saffron-700 dark:group-hover:text-amber-200 transition-colors">
                    {src.name}
                  </p>
                  <p className="text-[11px] text-stone-500 dark:text-slate-400 font-medium mt-0.5">
                    {src.name === 'Bhagavad Gita' ? '18 Adhyayas • Word-by-Word & Commentaries' : src.name === 'Ashtavakra Gita' ? '20 Prakaranas • English & Hindi Translations' : '8 Chapters • Authentic Sanskrit Text'}
                  </p>
                </div>
                <div className="flex justify-end items-center w-full pt-2">
                  <ChevronRight className="w-4 h-4 text-saffron-600 dark:text-amber-400 transform group-hover:translate-x-1 transition-transform" />
                </div>
              </button>
            ))}

            {/* 2. The Four Vedas Cards */}
            {(!currentCategory || currentCategory === 'VEDAS') && vedas.map((v) => (
              <button 
                key={v.id} 
                onClick={() => loadVedaSource(v)} 
                className="group p-5 bg-white dark:bg-[#0d121d] border border-cream-400 dark:border-amber-500/20 hover:border-saffron-400 dark:hover:border-amber-500/50 rounded-3xl shadow-xs hover:shadow-md transition-all duration-300 text-left flex flex-col justify-between h-40 cursor-pointer hover:-translate-y-0.5"
              >
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[10px] font-extrabold uppercase tracking-wider text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-slate-800 px-2 py-0.5 rounded border border-amber-200 dark:border-amber-500/20">
                      Veda Samhita
                    </span>
                  </div>
                  <p className="text-base font-bold font-cinzel text-saffron-950 dark:text-amber-300 group-hover:text-saffron-700 dark:group-hover:text-amber-200 transition-colors">
                    {v.name_sanskrit} ({v.name_english})
                  </p>
                  <p className="text-[11px] text-stone-500 dark:text-slate-400 font-medium">{v.total_mantras.toLocaleString()} Mantras &bull; Padapatha & Bhashyas</p>
                </div>
                <div className="flex justify-end items-center w-full pt-2">
                  <ChevronRight className="w-4 h-4 text-saffron-600 dark:text-amber-400 transform group-hover:translate-x-1 transition-transform" />
                </div>
              </button>
            ))}

            {/* 3. Puranas Cards */}
            {(!currentCategory || currentCategory === 'Purana') && puranaSources.map((src) => (
              <button 
                key={src.id} 
                onClick={() => loadSource(src.name)} 
                className="group p-5 bg-white dark:bg-[#0d121d] border border-cream-400 dark:border-amber-500/20 hover:border-saffron-400 dark:hover:border-amber-500/50 rounded-3xl shadow-xs hover:shadow-md transition-all duration-300 text-left flex flex-col justify-between h-40 cursor-pointer hover:-translate-y-0.5"
              >
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[10px] font-extrabold uppercase tracking-wider text-saffron-700 dark:text-amber-400 bg-saffron-50 dark:bg-slate-800 px-2 py-0.5 rounded border border-saffron-200 dark:border-amber-500/20">
                      Puran
                    </span>
                  </div>
                  <p className="text-base font-bold font-cinzel text-saffron-950 dark:text-amber-300 group-hover:text-saffron-700 dark:group-hover:text-amber-200 transition-colors">
                    {src.name}
                  </p>
                </div>
                <div className="flex justify-end items-center w-full pt-2">
                  <ChevronRight className="w-4 h-4 text-saffron-600 dark:text-amber-400 transform group-hover:translate-x-1 transition-transform" />
                </div>
              </button>
            ))}

            {/* 4. Epics / Itihasa Cards (Mahabharata, Ramayana) */}
            {(!currentCategory || currentCategory === 'Itihasa/Smriti') && epicsSources.map((src) => (
              <button 
                key={src.id} 
                onClick={() => loadSource(src.name)} 
                className="group p-5 bg-white dark:bg-[#0d121d] border border-cream-400 dark:border-amber-500/20 hover:border-saffron-400 dark:hover:border-amber-500/50 rounded-3xl shadow-xs hover:shadow-md transition-all duration-300 text-left flex flex-col justify-between h-40 cursor-pointer hover:-translate-y-0.5"
              >
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[10px] font-extrabold uppercase tracking-wider text-saffron-700 dark:text-amber-400 bg-saffron-50 dark:bg-slate-800 px-2 py-0.5 rounded border border-saffron-200 dark:border-amber-500/20">
                      Itihasa
                    </span>
                  </div>
                  <p className="text-base font-bold font-cinzel text-saffron-950 dark:text-amber-300 group-hover:text-saffron-700 dark:group-hover:text-amber-200 transition-colors">
                    {src.name}
                  </p>
                </div>
                <div className="flex justify-end items-center w-full pt-2">
                  <ChevronRight className="w-4 h-4 text-saffron-600 dark:text-amber-400 transform group-hover:translate-x-1 transition-transform" />
                </div>
              </button>
            ))}

            {/* Featured 108 Upanishads Canon Directory Banner */}
            {(!currentCategory || currentCategory === 'Shruti') && (
              <div className="col-span-full p-5 sm:p-6 bg-gradient-to-r from-saffron-50/90 via-amber-50/70 to-cream-100 dark:from-[#111726] dark:via-[#0F1424] dark:to-[#141C30] border border-saffron-300/80 dark:border-amber-500/30 rounded-3xl shadow-xs flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                  <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-saffron-600 to-terracotta-600 dark:from-amber-500 dark:to-saffron-700 flex items-center justify-center text-white shrink-0 shadow-md">
                    <ScrollText className="w-6 h-6" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-extrabold uppercase tracking-widest text-saffron-800 dark:text-amber-400">
                        Muktika Canon • 108 Upanishads
                      </span>
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-saffron-200 dark:bg-amber-900/60 text-saffron-900 dark:text-amber-200">
                        Vedic Classification
                      </span>
                    </div>
                    <h3 className="text-base sm:text-lg font-bold font-cinzel text-saffron-950 dark:text-amber-200 mt-0.5">
                      Explore the Canonical 108 Upanishads Index
                    </h3>
                    <p className="text-xs text-stone-600 dark:text-slate-400 mt-0.5 max-w-xl">
                      Rigveda (10), Shukla Yajurveda (19), Krishna Yajurveda (33), Samaveda (16), and Atharvaveda (31) with authentic Vedic Shanti Mantras.
                    </p>
                  </div>
                </div>
                <Link
                  href="/upanishads"
                  className="px-4 py-2.5 bg-saffron-600 hover:bg-saffron-700 dark:bg-amber-500 dark:hover:bg-amber-600 text-white dark:text-slate-950 font-bold text-xs rounded-xl shadow-2xs transition-all cursor-pointer flex items-center gap-1.5 shrink-0 hover:scale-105"
                >
                  <BookOpen className="w-4 h-4" />
                  <span>Browse 108 Canon</span>
                </Link>
              </div>
            )}

            {/* 5. Upanishads Cards */}
            {(!currentCategory || currentCategory === 'Shruti') && upanishadSources.map((src) => {
              const canon = getUpanishadByDbName(src.name);
              return (
                <button 
                  key={src.id} 
                  onClick={() => loadSource(src.name)} 
                  className="group p-5 bg-white dark:bg-[#0d121d] border border-cream-400 dark:border-amber-500/20 hover:border-saffron-400 dark:hover:border-amber-500/50 rounded-3xl shadow-xs hover:shadow-md transition-all duration-300 text-left flex flex-col justify-between h-44 cursor-pointer hover:-translate-y-0.5"
                >
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-[10px] font-extrabold uppercase tracking-wider text-saffron-700 dark:text-amber-400 bg-saffron-50 dark:bg-slate-800 px-2 py-0.5 rounded border border-saffron-200 dark:border-amber-500/20">
                        {canon ? canon.veda : 'Upanishad'}
                      </span>
                      {canon && (
                        <span className="text-[10px] font-bold text-stone-500 dark:text-slate-400">
                          Muktika #{canon.muktikaNumber}
                        </span>
                      )}
                    </div>
                    <p className="text-base font-bold font-cinzel text-saffron-950 dark:text-amber-300 group-hover:text-saffron-700 dark:group-hover:text-amber-200 transition-colors">
                      {src.name}
                    </p>
                    {canon?.sanskritName && (
                      <p className="font-sanskrit text-xs text-saffron-800 dark:text-amber-400 font-semibold mt-0.5">
                        {canon.sanskritName}
                      </p>
                    )}
                    <p className="text-[11px] text-stone-500 dark:text-slate-400 font-medium line-clamp-2 mt-1">
                      {canon?.summary || 'Authentic Upanishadic wisdom and non-dual realization.'}
                    </p>
                  </div>
                  <div className="flex justify-between items-center w-full pt-2 border-t border-cream-200/60 dark:border-slate-800/60">
                    <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400">
                      {canon?.verseCount ? `${canon.verseCount} Verses` : 'Authentic Sanskrit'}
                    </span>
                    <ChevronRight className="w-4 h-4 text-saffron-600 dark:text-amber-400 transform group-hover:translate-x-1 transition-transform" />
                  </div>
                </button>
              );
            })}

            {/* 6. Yoga Sutras */}
            {(!currentCategory || currentCategory === 'Shruti') && sutraSources.map((src) => (
              <button 
                key={src.id} 
                onClick={() => loadSource(src.name)} 
                className="group p-5 bg-white dark:bg-[#0d121d] border border-cream-400 dark:border-amber-500/20 hover:border-saffron-400 dark:hover:border-amber-500/50 rounded-3xl shadow-xs hover:shadow-md transition-all duration-300 text-left flex flex-col justify-between h-40 cursor-pointer hover:-translate-y-0.5"
              >
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[10px] font-extrabold uppercase tracking-wider text-saffron-700 dark:text-amber-400 bg-saffron-50 dark:bg-slate-800 px-2 py-0.5 rounded border border-saffron-200 dark:border-amber-500/20">
                      Sutra
                    </span>
                  </div>
                  <p className="text-base font-bold font-cinzel text-saffron-950 dark:text-amber-300 group-hover:text-saffron-700 dark:group-hover:text-amber-200 transition-colors">
                    {src.name}
                  </p>
                </div>
                <div className="flex justify-end items-center w-full pt-2">
                  <ChevronRight className="w-4 h-4 text-saffron-600 dark:text-amber-400 transform group-hover:translate-x-1 transition-transform" />
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 4. ACTIVE CHAPTER READING VIEW (Continuous Book View) */}
      {!isLoading && isReading && activeChapterInfo && (
        <div className="space-y-6">
          {/* Chapter Header Banner */}
          <div className="bg-white dark:bg-[#0d121d] p-5 rounded-3xl border border-cream-400 dark:border-amber-500/20 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors">
            <div>
              <span className="text-[11px] font-extrabold uppercase tracking-widest text-saffron-700 dark:text-amber-400">
                {activeChapterInfo.subtitle}
              </span>
              <h1 className="text-lg sm:text-xl font-bold font-cinzel text-saffron-950 dark:text-amber-300 mt-0.5">
                {activeChapterInfo.title}
              </h1>
              <p className="text-xs text-stone-500 dark:text-slate-400 mt-0.5">
                {activeChapterInfo.total} {currentVeda ? 'Mantras' : 'Shlokas / Verses'} in this chapter
              </p>
            </div>

            {/* Direct Verse Jump Input Form & Story Mode Button */}
            <div className="flex items-center gap-2.5 self-start sm:self-auto flex-wrap">
              {currentSource === 'Bhagavad Gita' && currentSection && onOpenGitaStory && (
                <button
                  type="button"
                  onClick={() => onOpenGitaStory(currentSection, targetCoordinate?.verseNumber || 1)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gradient-to-r from-amber-500 via-saffron-600 to-terracotta-600 hover:from-amber-600 hover:to-saffron-700 text-white text-xs font-bold shadow-xs hover:shadow-md transition-all cursor-pointer group"
                  title="Open this chapter in Gita Darshan (Story Mode)"
                >
                  <BookAudio className="w-3.5 h-3.5 text-amber-100 group-hover:scale-110 transition-transform" />
                  <span>Story Mode</span>
                </button>
              )}

              <form onSubmit={handleDirectVerseJump} className="flex items-center gap-1.5">
                <label htmlFor="verse-jump-input" className="text-[10px] font-bold uppercase tracking-wider text-stone-500 dark:text-slate-400">
                  Jump to #:
                </label>
                <input
                  id="verse-jump-input"
                  type="number"
                  min="1"
                  max={activeChapterInfo.total}
                  value={verseJumpInput}
                  onChange={e => setVerseJumpInput(e.target.value)}
                  placeholder={`1-${activeChapterInfo.total}`}
                  className="w-16 px-2 py-1 bg-cream-100 dark:bg-slate-900 border border-cream-400 dark:border-amber-500/30 rounded-xl text-xs text-center font-bold text-stone-900 dark:text-slate-100 focus:outline-none"
                />
                <button
                  type="submit"
                  className="px-2.5 py-1 bg-saffron-600 hover:bg-saffron-700 text-white rounded-xl text-xs font-bold transition-colors cursor-pointer shadow-2xs"
                >
                  Go
                </button>
              </form>
            </div>
          </div>

          {/* Unified Global View Settings & Layer Controls Bar */}
          <ReaderSettingsBar
            globalLayers={globalLayers}
            onToggleGlobalLayer={handleToggleGlobalLayer}
            isVeda={Boolean(currentVeda)}
            availableTextLanguages={availableTextLanguages}
            effectiveLanguage={effectiveLanguage}
            onSelectLanguage={(lang) => {
              setPreferredLanguage(lang);
              if (typeof window !== 'undefined') {
                localStorage.setItem('preferredLanguage', lang);
                window.dispatchEvent(new Event('dharmapragya:langchange'));
              }
            }}
            fontSize={fontSize}
            onChangeFontSize={handleFontSizeChange}
            autoPlayChant={autoPlayChant}
            onToggleAutoPlay={() => {
              setAutoPlayChant(prev => {
                const next = !prev;
                if (typeof window !== 'undefined') localStorage.setItem('autoPlayChant', String(next));
                return next;
              });
            }}
          />

          {/* Sanskrit Lexicon Tip Banner */}
          <div className="px-3.5 py-1.5 rounded-xl bg-cream-200/50 dark:bg-amber-950/20 border border-cream-300/60 dark:border-amber-500/10 flex items-center justify-between gap-2 text-[11px] text-stone-600 dark:text-amber-200/80">
            <div className="flex items-center gap-1.5 truncate">
              <span className="font-extrabold text-saffron-700 dark:text-amber-400">Lexicon:</span>
              <span className="truncate">Double-click or tap any Sanskrit word to inspect root derivations (dhātu) & Monier-Williams definitions.</span>
            </div>
          </div>

          {/* Quick Verse Jump Carousel Pill Bar */}
          {activeChapterInfo.total > 1 && (
            <div className="bg-white dark:bg-[#0d121d] p-3 rounded-2xl border border-cream-400 dark:border-amber-500/20 shadow-2xs">
              <div className="flex items-center gap-1.5 overflow-x-auto py-1 scrollbar-none">
                {(() => {
                  const total = activeChapterInfo.total;
                  const activeIdx = currentVeda ? currentMantraIndex : currentVerseIndex;
                  let pillIndices: (number | 'ellipsis-left' | 'ellipsis-right')[] = [];

                  if (total <= 100) {
                    pillIndices = Array.from({ length: total }, (_, i) => i);
                  } else {
                    const start = Math.max(0, Math.min(activeIdx - 25, total - 50));
                    const end = Math.min(total, start + 50);

                    if (start > 0) {
                      pillIndices.push(0);
                      if (start > 1) pillIndices.push('ellipsis-left');
                    }
                    for (let i = start; i < end; i++) {
                      if (i === 0 && start > 0) continue;
                      if (i === total - 1 && end < total) continue;
                      pillIndices.push(i);
                    }
                    if (end < total) {
                      if (end < total - 1) pillIndices.push('ellipsis-right');
                      pillIndices.push(total - 1);
                    }
                  }

                  return pillIndices.map((item, pIdx) => {
                    if (item === 'ellipsis-left' || item === 'ellipsis-right') {
                      return (
                        <span key={`ell-${pIdx}`} className="px-1 text-xs text-stone-400 select-none">
                          •••
                        </span>
                      );
                    }
                    const idx = item;
                    return (
                      <button 
                        key={idx} 
                        onClick={() => goToVerseIndex(idx)} 
                        title={`Go to Verse ${idx + 1}`}
                        className={`min-w-[32px] h-7 px-2 rounded-lg text-xs font-bold flex items-center justify-center border cursor-pointer transition-all duration-200 shrink-0 ${
                          idx === activeIdx
                            ? 'bg-gradient-to-br from-saffron-500 to-terracotta-600 dark:from-amber-500 dark:to-saffron-600 text-white border-saffron-600 dark:border-amber-400 shadow-sm scale-105' 
                            : 'bg-cream-50 dark:bg-slate-900 border-cream-300 dark:border-amber-500/20 text-stone-700 dark:text-slate-300 hover:bg-saffron-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        {idx + 1}
                      </button>
                    );
                  });
                })()}
              </div>
            </div>
          )}

          {/* Verses Content Rendering (Continuous Book View) */}
          {currentVeda ? (
            /* Continuous Book View for Vedas with Progressive Lazy Batching */
            <div className="space-y-6">
              {vedaMantras.slice(0, visibleCount).map((mantra, idx) => (
                <div key={mantra.id} id={`veda-mantra-${idx}`} className="scroll-mt-36">
                  <VedicVerseBlock
                    mantra={mantra}
                    index={idx}
                    preferredLanguage={effectiveLanguage}
                    fontSize={fontSize}
                    globalLayers={globalLayers}
                    onOpenShareModal={onOpenShareModal}
                    onAskAboutMantra={handleAskAboutMantra}
                  />
                </div>
              ))}

              {/* Progressive Lazy Sentinel */}
              {visibleCount < vedaMantras.length && (
                <div ref={loadMoreRef} className="py-6 flex flex-col items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => setVisibleCount(prev => prev + 30)}
                    className="px-5 py-2.5 bg-white dark:bg-slate-900 hover:bg-cream-100 dark:hover:bg-slate-800 rounded-2xl border border-cream-400 dark:border-amber-500/30 text-xs font-bold text-stone-700 dark:text-slate-300 transition-all cursor-pointer shadow-xs hover:scale-105"
                  >
                    Showing {Math.min(visibleCount, vedaMantras.length)} of {vedaMantras.length} — Load Next Batch
                  </button>
                </div>
              )}
            </div>
          ) : (
            /* Continuous Book View for Scriptures with Progressive Lazy Batching */
            <div className="space-y-6">
              {/* 2-Tab Chapter Reader for Epics & Puranas (Sanskrit-First Default) */}
              {proseMeta && (
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-cream-300 dark:border-amber-500/20">
                  <div className="inline-flex rounded-xl bg-cream-200/80 dark:bg-slate-900 p-1 border border-cream-400/60 dark:border-amber-500/20">
                    <button
                      type="button"
                      onClick={() => setReaderTab('sanskrit')}
                      className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                        readerTab === 'sanskrit'
                          ? 'bg-white dark:bg-slate-800 text-saffron-900 dark:text-amber-300 shadow-xs'
                          : 'text-stone-600 dark:text-slate-400 hover:text-stone-900 dark:hover:text-slate-200'
                      }`}
                    >
                      Sanskrit Verses
                    </button>
                    <button
                      type="button"
                      onClick={() => setReaderTab('prose')}
                      className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                        readerTab === 'prose'
                          ? 'bg-white dark:bg-slate-800 text-saffron-900 dark:text-amber-300 shadow-xs'
                          : 'text-stone-600 dark:text-slate-400 hover:text-stone-900 dark:hover:text-slate-200'
                      }`}
                    >
                      English Prose (PD)
                    </button>
                  </div>
                  <span className="text-[11px] font-medium text-stone-500 dark:text-slate-400">
                    Section-level public-domain translation · not 1:1 verse-aligned
                  </span>
                </div>
              )}

              {proseMeta && readerTab === 'prose' ? (
                <article className="mx-auto max-w-3xl rounded-2xl bg-white dark:bg-slate-900/90 border border-cream-300 dark:border-amber-500/25 shadow-xs overflow-hidden">
                  {/* Sticky-style Compact Reader Bar: Index Jump + Prev / Next */}
                  <div className="p-4 sm:p-5 bg-cream-50/90 dark:bg-slate-900 border-b border-cream-300/80 dark:border-amber-500/20 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-extrabold uppercase tracking-wider text-amber-800 dark:text-amber-400">
                        Public-Domain English Prose · {currentSource}
                      </span>
                      <span className="text-[11px] text-stone-500 dark:text-slate-400">
                        {proseContent?.author || proseMeta.translator}
                      </span>
                    </div>

                    {proseTOC.length > 0 && (
                      <div className="flex flex-wrap items-center gap-2">
                        <label htmlFor="prose-index-select" className="text-[11px] font-bold text-stone-600 dark:text-slate-300 shrink-0">
                          Index:
                        </label>
                        <select
                          id="prose-index-select"
                          value={proseSectionIdx}
                          onChange={e => setProseSectionIdx(Number(e.target.value))}
                          className="flex-1 min-w-[200px] px-3 py-1.5 rounded-xl bg-white dark:bg-slate-800 border border-cream-400 dark:border-amber-500/30 text-xs font-medium text-stone-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-400/50"
                        >
                          {proseTOC.map(item => (
                            <option key={item.index} value={item.index}>
                              {item.index + 1}. {item.chapter}
                            </option>
                          ))}
                        </select>
                        <div className="inline-flex gap-1.5">
                          <button
                            type="button"
                            disabled={proseSectionIdx <= 0}
                            onClick={() => setProseSectionIdx(i => Math.max(0, i - 1))}
                            className="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-800 border border-cream-400 dark:border-amber-500/30 text-xs font-bold text-stone-700 dark:text-slate-200 disabled:opacity-40 cursor-pointer"
                          >
                            ← Prev
                          </button>
                          <button
                            type="button"
                            disabled={!proseContent || proseSectionIdx >= proseContent.total_sections - 1}
                            onClick={() => setProseSectionIdx(i => i + 1)}
                            className="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-800 border border-cream-400 dark:border-amber-500/30 text-xs font-bold text-stone-700 dark:text-slate-200 disabled:opacity-40 cursor-pointer"
                          >
                            Next →
                          </button>
                        </div>
                      </div>
                    )}
                    <p className="text-[11px] text-stone-500 dark:text-slate-400">
                      {proseMeta.note}
                    </p>
                  </div>

                  {/* Seamless Scroll Book Body (continuous prose paragraphs, keeps content visible during load) */}
                  <div className={`px-6 py-7 sm:px-10 sm:py-9 font-serif text-[15px] sm:text-base leading-[1.9] text-stone-800 dark:text-slate-200 space-y-5 transition-opacity duration-150 ${proseSectionLoading && proseContent ? 'opacity-60' : 'opacity-100'}`}>
                    {proseSectionLoading && !proseContent && (
                      <div className="py-10 text-center text-sm font-sans text-stone-500 dark:text-slate-400">
                        Loading English prose section…
                      </div>
                    )}
                    {proseError && (
                      <div className="p-4 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300/80 dark:border-amber-500/30 text-xs font-sans text-amber-900 dark:text-amber-200">
                        {proseError}
                      </div>
                    )}
                    {proseContent && (
                      <>
                        <h2 className="text-lg sm:text-xl font-bold text-saffron-950 dark:text-amber-200 tracking-tight pb-2 border-b border-cream-200 dark:border-slate-800">
                          {proseContent.chapter}
                        </h2>
                        {proseContent.paragraphs.map((para, pIdx) => (
                          <p key={pIdx} className="whitespace-pre-wrap">
                            {para}
                          </p>
                        ))}
                        <div className="pt-6 mt-4 border-t border-cream-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 font-sans">
                          <button
                            type="button"
                            disabled={proseSectionIdx <= 0}
                            onClick={() => {
                              setProseSectionIdx(i => Math.max(0, i - 1));
                              window.scrollTo({ top: 0, behavior: 'smooth' });
                            }}
                            className="px-4 py-2 rounded-xl bg-cream-100 dark:bg-slate-800 border border-cream-400 dark:border-amber-500/30 text-xs font-bold text-stone-800 dark:text-slate-200 disabled:opacity-40 cursor-pointer"
                          >
                            ← Previous Section
                          </button>
                          <span className="text-[11px] font-medium text-stone-500 dark:text-slate-400">
                            Section {proseSectionIdx + 1} of {proseContent.total_sections}
                          </span>
                          <button
                            type="button"
                            disabled={proseSectionIdx >= proseContent.total_sections - 1}
                            onClick={() => {
                              setProseSectionIdx(i => i + 1);
                              window.scrollTo({ top: 0, behavior: 'smooth' });
                            }}
                            className="px-4 py-2 rounded-xl bg-gradient-to-r from-saffron-500 to-terracotta-600 text-white text-xs font-bold shadow-xs disabled:opacity-40 cursor-pointer"
                          >
                            Next Section →
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                </article>
              ) : (
                <>
              {chapterData.slice(0, visibleCount).map((verse, idx) => (
                <div key={verse.id} id={`verse-anchor-${verse.verse_number}`} className="scroll-mt-36">
                  <VerseBlock 
                    verse={verse} 
                    index={idx} 
                    isAskMode={false} 
                    preferredLanguage={effectiveLanguage}
                    isActive={isActive}
                    fontSize={fontSize}
                    globalLayers={globalLayers}
                    onOpenShareModal={onOpenShareModal}
                    onAskAboutVerse={onAskAboutVerse}
                  />
                </div>
              ))}
                </>
              )}

              {/* Progressive Lazy Sentinel */}
              {visibleCount < chapterData.length && (
                <div ref={loadMoreRef} className="py-6 flex flex-col items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => setVisibleCount(prev => prev + 30)}
                    className="px-5 py-2.5 bg-white dark:bg-slate-900 hover:bg-cream-100 dark:hover:bg-slate-800 rounded-2xl border border-cream-400 dark:border-amber-500/30 text-xs font-bold text-stone-700 dark:text-slate-300 transition-all cursor-pointer shadow-xs hover:scale-105"
                  >
                    Showing {Math.min(visibleCount, chapterData.length)} of {chapterData.length} — Load Next Batch
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Chapter Flipping Footer Bar */}
          <div className="flex items-center justify-between gap-3 pt-6 border-t border-cream-300/60 dark:border-amber-900/30">
            <button
              type="button"
              onClick={goToPrevChapter}
              className="flex items-center gap-2 px-5 py-3 bg-white dark:bg-slate-900 hover:bg-cream-100 dark:hover:bg-slate-800 rounded-2xl border border-cream-400 dark:border-amber-500/30 text-xs sm:text-sm font-bold text-stone-800 dark:text-slate-200 transition-all cursor-pointer shadow-xs hover:-translate-x-0.5"
            >
              <ChevronLeft className="w-4 h-4 text-saffron-600 dark:text-amber-400" />
              <span>Previous Chapter</span>
            </button>

            <button
              type="button"
              onClick={goToNextChapter}
              className="flex items-center gap-2 px-5 py-3 bg-white dark:bg-slate-900 hover:bg-cream-100 dark:hover:bg-slate-800 rounded-2xl border border-cream-400 dark:border-amber-500/30 text-xs sm:text-sm font-bold text-stone-800 dark:text-slate-200 transition-all cursor-pointer shadow-xs hover:translate-x-0.5"
            >
              <span>Next Chapter</span>
              <ChevronRight className="w-4 h-4 text-saffron-600 dark:text-amber-400" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

