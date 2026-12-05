'use client';

import React, { useState, useEffect, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import GitaStoryPlayer, { StoryDisplayLanguage } from '../../../components/GitaStoryPlayer';
import { VerseData } from '../../../types';

function GitaStoryContent() {
  const searchParams = useSearchParams();

  const rawChapter = searchParams.get('chapter');
  const rawVerse = searchParams.get('verse');
  const rawLang = searchParams.get('lang');

  const parsedChapter = rawChapter ? parseInt(rawChapter, 10) : 1;
  const parsedVerse = rawVerse ? parseInt(rawVerse, 10) : 1;
  const chapterNum = Number.isFinite(parsedChapter) ? Math.max(1, Math.min(18, parsedChapter)) : 1;
  const verseNum = Number.isFinite(parsedVerse) ? Math.max(1, parsedVerse) : 1;
  
  const displayLang: StoryDisplayLanguage = 
    rawLang === 'sanskrit' || rawLang === 'hindi' ? rawLang : 'english';

  const [activeChapter, setActiveChapter] = useState<number>(chapterNum);
  const [activeVerseNum, setActiveVerseNum] = useState<number>(verseNum);
  const [activeDisplayLang, setActiveDisplayLang] = useState<StoryDisplayLanguage>(displayLang);
  const [verses, setVerses] = useState<VerseData[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Sync state if URL query params change externally
  useEffect(() => {
    setActiveChapter(chapterNum);
  }, [chapterNum]);

  useEffect(() => {
    setActiveVerseNum(verseNum);
  }, [verseNum]);

  useEffect(() => {
    setActiveDisplayLang(displayLang);
  }, [displayLang]);

  // Fetch chapter verses
  useEffect(() => {
    let isCancelled = false;

    async function fetchChapterData(ch: number) {
      setIsLoading(true);
      setError(null);
      try {
        const res = await fetch(`/api/read?source=${encodeURIComponent('Bhagavad Gita')}&chapter=${ch}&v=2`);
        if (!res.ok) {
          throw new Error(`Failed to load verses for Chapter ${ch} (Status: ${res.status})`);
        }
        const data = await res.json();
        if (!isCancelled) {
          if (Array.isArray(data)) {
            setVerses(data);
          } else {
            setVerses([]);
          }
        }
      } catch (err) {
        if (!isCancelled) {
          console.error("Failed to fetch Gita story verses:", err);
          setError(err instanceof Error ? err.message : 'Failed to load chapter verses');
        }
      } finally {
        if (!isCancelled) {
          setIsLoading(false);
        }
      }
    }

    fetchChapterData(activeChapter);

    return () => {
      isCancelled = true;
    };
  }, [activeChapter]);

  const handleSelectChapter = (newChapter: number) => {
    setActiveChapter(newChapter);
    setActiveVerseNum(1);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('chapter', String(newChapter));
      url.searchParams.set('verse', '1');
      window.history.pushState({}, '', url.toString());
    }
  };

  const handleSelectVerse = (newVerse: number) => {
    setActiveVerseNum(newVerse);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('verse', String(newVerse));
      window.history.pushState({}, '', url.toString());
    }
  };

  const handleLanguageChange = (newLang: StoryDisplayLanguage) => {
    setActiveDisplayLang(newLang);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('lang', newLang);
      window.history.pushState({}, '', url.toString());
    }
  };

  return (
    <GitaStoryPlayer
      key={`gita-story-${activeChapter}`}
      initialChapter={activeChapter}
      initialVerseNumber={activeVerseNum}
      initialLanguage={activeDisplayLang}
      verses={verses}
      isLoading={isLoading}
      error={error}
      onSelectChapter={handleSelectChapter}
      onSelectVerse={handleSelectVerse}
      onLanguageChange={handleLanguageChange}
    />
  );
}

export default function GitaStoryPage() {
  return (
    <Suspense 
      fallback={
        <div className="w-full h-[100dvh] bg-cream-100 dark:bg-[#060810] flex flex-col items-center justify-center text-saffron-900 dark:text-amber-200 gap-4 transition-colors">
          <div className="w-10 h-10 border-3 border-amber-500/30 border-t-amber-600 dark:border-t-amber-400 rounded-full animate-spin" />
          <span className="text-sm font-cinzel tracking-widest uppercase text-saffron-900 dark:text-amber-200 font-bold">
            Entering Gita Darshan...
          </span>
        </div>
      }
    >
      <GitaStoryContent />
    </Suspense>
  );
}
