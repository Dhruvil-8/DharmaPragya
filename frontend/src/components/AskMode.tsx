import React, { useState, useEffect, useRef, useCallback } from 'react';
import ReactMarkdown from 'react-markdown';
import { ConversationalMessage, ChatHistoryMessage, VerseData } from '../types';
import { useSpeechHandler } from '../hooks/useSpeechHandler';
import {
  Compass,
  AlertCircle,
  ArrowRight,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  RefreshCw,
  User,
  Bot,
  ChevronDown,
  ChevronUp,
  Lock,
  Scroll,
  ExternalLink,
  Sparkles
} from 'lucide-react';

interface AskModeProps {
  apiBaseUrl: string;
  initialPrompt?: {
    query: string;
    sourceFilter?: string;
    timestamp: number;
  } | null;
  onSelectVerse?: (sourceName: string, chapterNumber: number, verseNumber: number) => void;
}

const MAX_QUERIES_PER_SESSION = 10;

const SUGGESTED_INQUIRIES = [
  {
    label: "Definition (Quick)",
    query: "What does 'Sthitaprajna' mean in the Bhagavad Gita?",
    source: "Bhagavad Gita",
  },
  {
    label: "Practical Wisdom",
    query: "How can I perform my work and duty without anxiety over outcomes?",
    source: "Bhagavad Gita",
  },
  {
    label: "Witness Self",
    query: "What does the Ashtavakra Gita teach about the nature of the witness self (Sakshi)?",
    source: "Ashtavakra Gita",
  },
  {
    label: "Cosmic Origin",
    query: "How does the Rigveda explain the creation of the cosmos in the Nasadiya Sukta?",
    source: "Rigveda",
  },
];

const MARKDOWN_COMPONENTS = {
  h1: ({ ...props }: React.ComponentPropsWithoutRef<'h1'>) => <h1 className="text-xl font-bold mt-4 mb-2 text-saffron-950 dark:text-amber-300 font-cinzel" {...props} />,
  h2: ({ ...props }: React.ComponentPropsWithoutRef<'h2'>) => <h2 className="text-lg font-bold mt-3 mb-1.5 text-saffron-900 dark:text-amber-400 font-cinzel" {...props} />,
  h3: ({ ...props }: React.ComponentPropsWithoutRef<'h3'>) => <h3 className="text-base font-semibold mt-2.5 mb-1 text-saffron-900 dark:text-amber-400 font-cinzel" {...props} />,
  p: ({ ...props }: React.ComponentPropsWithoutRef<'p'>) => <p className="mb-3 text-stone-900 dark:text-slate-200 leading-relaxed font-normal" {...props} />,
  ul: ({ ...props }: React.ComponentPropsWithoutRef<'ul'>) => <ul className="list-disc pl-5 mb-3 text-stone-900 dark:text-slate-300 space-y-1 font-sans text-xs sm:text-sm" {...props} />,
  ol: ({ ...props }: React.ComponentPropsWithoutRef<'ol'>) => <ol className="list-decimal pl-5 mb-3 text-stone-900 dark:text-slate-300 space-y-1 font-sans text-xs sm:text-sm" {...props} />,
  li: ({ ...props }: React.ComponentPropsWithoutRef<'li'>) => <li className="mb-0.5" {...props} />,
  strong: ({ ...props }: React.ComponentPropsWithoutRef<'strong'>) => <strong className="font-bold text-stone-950 dark:text-amber-200 font-sans text-xs sm:text-sm" {...props} />,
  em: ({ ...props }: React.ComponentPropsWithoutRef<'em'>) => <em className="italic text-stone-900 dark:text-slate-200 font-medium" {...props} />,
  blockquote: ({ ...props }: React.ComponentPropsWithoutRef<'blockquote'>) => (
    <blockquote className="border-l-4 border-saffron-500 dark:border-amber-500 pl-4 py-1.5 italic my-3 text-stone-900 dark:text-slate-200 font-medium bg-cream-200/60 dark:bg-slate-900/60 rounded-r-lg" {...props} />
  ),
};

function parseContentWithFollowUps(content: string) {
  const dividerMatch = content.split(/---\s*\n\s*\*\*Explore Further:\*\*/i);
  if (dividerMatch.length < 2) {
    return { mainText: content, followUps: [] };
  }
  const mainText = dividerMatch[0].trim();
  const followUps = dividerMatch[1]
    ? dividerMatch[1]
      .split('\n')
      .map(line => line.replace(/^[\s*•\-–—\d.)]+/, '').trim())
      .filter(q => q.length > 5 && q.endsWith('?'))
    : [];
  return { mainText, followUps };
}

const SUPPORTED_ASK_LANGUAGES = new Set([
  'english', 'hindi', 'gujarati', 'marathi', 'tamil', 'telugu', 'bengali', 'kannada',
]);

function readGlobalLanguage(): string {
  if (typeof window === 'undefined') return 'english';
  try {
    const saved = localStorage.getItem('preferredLanguage')?.toLowerCase();
    if (saved && SUPPORTED_ASK_LANGUAGES.has(saved)) {
      return saved;
    }
  } catch {
    // Ignore storage access errors
  }
  return 'english';
}

const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || '';

declare global {
  interface Window {
    turnstile?: {
      render: (container: HTMLElement, opts: { sitekey: string; size?: string; callback?: (token: string) => void; 'expired-callback'?: () => void }) => string;
      reset: (widgetId?: string) => void;
      remove: (widgetId?: string) => void;
    };
  }
}

export default function AskMode({ apiBaseUrl, initialPrompt, onSelectVerse }: AskModeProps) {
  const [query, setQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState('All');
  const [language, setLanguage] = useState<string>(() => readGlobalLanguage());
  const [messages, setMessages] = useState<ConversationalMessage[]>([]);
  const [sessionQueryCount, setSessionQueryCount] = useState(0);
  const [isAiLoading, setIsAiLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedVerseMap, setExpandedVerseMap] = useState<Record<string, boolean>>({});
  const [isTurnstileVerified, setIsTurnstileVerified] = useState(false);

  const isUserAtBottomRef = useRef(true);
  const scrollThrottleRef = useRef<number | null>(null);
  const turnstileContainerRef = useRef<HTMLDivElement | null>(null);
  const turnstileTokenRef = useRef<string>('');
  const turnstileWidgetIdRef = useRef<string | null>(null);
  const turnstileWaitersRef = useRef<Array<(token: string) => void>>([]);
  const lastInitialPromptTimestamp = useRef<number>(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const rafIdRef = useRef<number | null>(null);

  const [prevPromptTimestamp, setPrevPromptTimestamp] = useState<number | undefined>(initialPrompt?.timestamp);
  if (initialPrompt?.timestamp && initialPrompt.timestamp !== prevPromptTimestamp) {
    setPrevPromptTimestamp(initialPrompt.timestamp);
    if (initialPrompt.sourceFilter) {
      setSourceFilter(initialPrompt.sourceFilter);
    }
  }

  const isLimitReached = sessionQueryCount >= MAX_QUERIES_PER_SESSION;
  const remainingQueries = Math.max(0, MAX_QUERIES_PER_SESSION - sessionQueryCount);

  const handleTranscript = useCallback((transcript: string) => {
    setQuery(prev => (prev ? `${prev} ${transcript}` : transcript));
  }, []);

  const {
    isListening,
    startListening,
    stopListening,
    speakingMessageId,
    speakAnswer,
    stopSpeaking,
  } = useSpeechHandler({
    language,
    isLimitReached,
    onTranscript: handleTranscript,
  });

  // Track if user is scrolled near the bottom
  useEffect(() => {
    const handleScroll = () => {
      const threshold = 180;
      const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - threshold;
      isUserAtBottomRef.current = atBottom;
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  const smoothScrollToBottom = () => {
    if (scrollThrottleRef.current) return;
    scrollThrottleRef.current = window.setTimeout(() => {
      if (isUserAtBottomRef.current) {
        window.scrollTo({
          top: document.documentElement.scrollHeight,
          behavior: 'smooth',
        });
      }
      scrollThrottleRef.current = null;
    }, 80);
  };

  const toggleVerseSection = (msgIdx: number) => {
    setExpandedVerseMap(prev => ({
      ...prev,
      [msgIdx]: !prev[msgIdx],
    }));
  };

  const handleClearThread = () => {
    stopSpeaking();
    setMessages([]);
    setSessionQueryCount(0);
    setQuery('');
    setError(null);
    setExpandedVerseMap({});
  };

  useEffect(() => {
    const syncGlobalLang = () => setLanguage(readGlobalLanguage());
    syncGlobalLang();
    window.addEventListener('storage', syncGlobalLang);
    window.addEventListener('dharmapragya:langchange', syncGlobalLang);
    return () => {
      window.removeEventListener('storage', syncGlobalLang);
      window.removeEventListener('dharmapragya:langchange', syncGlobalLang);
      abortControllerRef.current?.abort();
      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (initialPrompt) {
      setLanguage(readGlobalLanguage());
    }
  }, [initialPrompt]);

  // Optional Cloudflare Turnstile widget (active when NEXT_PUBLIC_TURNSTILE_SITE_KEY is set)
  useEffect(() => {
    if (!TURNSTILE_SITE_KEY || typeof window === 'undefined') return;
    let cancelled = false;
    const renderWidget = () => {
      if (cancelled || !window.turnstile || !turnstileContainerRef.current || turnstileWidgetIdRef.current) return;
      turnstileWidgetIdRef.current = window.turnstile.render(turnstileContainerRef.current, {
        sitekey: TURNSTILE_SITE_KEY,
        callback: (token: string) => {
          turnstileTokenRef.current = token;
          setIsTurnstileVerified(true);
          const waiters = turnstileWaitersRef.current.splice(0);
          waiters.forEach(resolve => resolve(token));
        },
        'expired-callback': () => {
          turnstileTokenRef.current = '';
          setIsTurnstileVerified(false);
        },
      });
    };

    if (window.turnstile) {
      renderWidget();
    } else {
      let script = document.querySelector<HTMLScriptElement>('script[data-turnstile]');
      if (!script) {
        script = document.createElement('script');
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        script.async = true;
        script.defer = true;
        script.dataset.turnstile = 'true';
        document.head.appendChild(script);
      }
      script.addEventListener('load', renderWidget);
      return () => {
        cancelled = true;
        script?.removeEventListener('load', renderWidget);
        if (turnstileWidgetIdRef.current && window.turnstile) {
          window.turnstile.remove(turnstileWidgetIdRef.current);
          turnstileWidgetIdRef.current = null;
        }
      };
    }

    return () => {
      cancelled = true;
      if (turnstileWidgetIdRef.current && window.turnstile) {
        window.turnstile.remove(turnstileWidgetIdRef.current);
        turnstileWidgetIdRef.current = null;
      }
    };
  }, []);

  const waitForTurnstileToken = useCallback((timeoutMs = 10000): Promise<string> => {
    if (!TURNSTILE_SITE_KEY || turnstileTokenRef.current) {
      return Promise.resolve(turnstileTokenRef.current);
    }
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        turnstileWaitersRef.current = turnstileWaitersRef.current.filter(fn => fn !== onToken);
        resolve(turnstileTokenRef.current);
      }, timeoutMs);
      const onToken = (token: string) => {
        window.clearTimeout(timer);
        resolve(token);
      };
      turnstileWaitersRef.current.push(onToken);
    });
  }, []);

  const executeInquiry = useCallback(async (inquiryText: string, currentSource: string) => {
    if (!inquiryText.trim() || isAiLoading || isLimitReached) return;

    const currentQuery = inquiryText.trim();
    setQuery('');
    setError(null);
    stopSpeaking();

    abortControllerRef.current?.abort();
    if (rafIdRef.current) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const userMessageId = `user-${Date.now()}`;
    const assistantMessageId = `assistant-${Date.now()}`;

    const userMsg: ConversationalMessage = {
      id: userMessageId,
      role: 'user',
      content: currentQuery,
      timestamp: Date.now(),
    };

    const placeholderAssistantMsg: ConversationalMessage = {
      id: assistantMessageId,
      role: 'assistant',
      content: '',
      isStreaming: true,
      timestamp: Date.now(),
      statusMessage: 'Routing inquiry through sacred Vedic scriptures...',
    };

    setMessages(prev => [...prev, userMsg, placeholderAssistantMsg]);
    setSessionQueryCount(prev => prev + 1);
    setIsAiLoading(true);

    const historyPayload: ChatHistoryMessage[] = messages
      .filter(m => m.content && !m.isStreaming && !m.isError)
      .slice(-6)
      .map(m => ({
        role: m.role,
        content: m.content,
      }));

    try {
      const turnstileToken = await waitForTurnstileToken();
      const response = await fetch(`${apiBaseUrl}/api/ask`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'text/event-stream',
        },
        body: JSON.stringify({
          question: currentQuery,
          query: currentQuery,
          source_filter: currentSource,
          language: readGlobalLanguage() || language,
          history: historyPayload,
          stream: true,
          ...(turnstileToken ? { turnstileToken } : {}),
        }),
        signal: controller.signal,
      });

      if (turnstileWidgetIdRef.current && window.turnstile) {
        turnstileTokenRef.current = '';
        setIsTurnstileVerified(false);
        window.turnstile.reset(turnstileWidgetIdRef.current);
      }

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || `HTTP error! status: ${response.status}`);
      }

      if (!response.body) {
        throw new Error('Response body is empty');
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let accumulatedAnswer = '';
      let accumulatedCitations: VerseData[] = [];

      let pendingUpdate = false;
      const scheduleFlush = () => {
        if (!pendingUpdate) {
          pendingUpdate = true;
          rafIdRef.current = requestAnimationFrame(() => {
            pendingUpdate = false;
            setMessages(prev =>
              prev.map(msg =>
                msg.id === assistantMessageId
                  ? { ...msg, content: accumulatedAnswer, statusMessage: undefined }
                  : msg
              )
            );
            smoothScrollToBottom();
          });
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n\n');
        buffer = lines.pop() || '';

        for (const block of lines) {
          if (!block.trim()) continue;

          let eventType = 'message';
          let dataStr = '';

          const blockLines = block.split('\n');
          for (const line of blockLines) {
            if (line.startsWith('event: ')) {
              eventType = line.slice(7).trim();
            } else if (line.startsWith('data: ')) {
              dataStr = line.slice(6).trim();
            }
          }

          if (dataStr) {
            let streamError: string | null = null;
            try {
              const parsed = JSON.parse(dataStr);

              if (eventType === 'status') {
                const isRagOnly = parsed.status === 'rag_only';
                setMessages(prev =>
                  prev.map(msg =>
                    msg.id === assistantMessageId
                      ? {
                          ...msg,
                          statusMessage: parsed.message || parsed.status,
                          ...(isRagOnly ? { notice: parsed.message || 'AI service unavailable — showing passages retrieved directly from scripture (public-domain RAG).' } : {}),
                        }
                      : msg
                  )
                );
                smoothScrollToBottom();
              } else if (eventType === 'citations') {
                accumulatedCitations = parsed.citations || [];
                setMessages(prev =>
                  prev.map(msg =>
                    msg.id === assistantMessageId
                      ? { ...msg, citations: accumulatedCitations }
                      : msg
                  )
                );
                smoothScrollToBottom();
              } else if (eventType === 'chunk') {
                accumulatedAnswer += parsed.text || '';
                scheduleFlush();
              } else if (eventType === 'error') {
                streamError = parsed.error || 'AI Synthesis error';
              } else if (eventType === 'done') {
                if (rafIdRef.current) cancelAnimationFrame(rafIdRef.current);
                pendingUpdate = false;
                setMessages(prev =>
                  prev.map(msg =>
                    msg.id === assistantMessageId
                      ? { ...msg, content: accumulatedAnswer, isStreaming: false, statusMessage: undefined }
                      : msg
                  )
                );
                smoothScrollToBottom();
              }
            } catch (err) {
              console.warn('SSE Chunk JSON parse warning:', err, dataStr);
            }
            if (streamError) {
              throw new Error(streamError);
            }
          }
        }
      }

      if (rafIdRef.current) cancelAnimationFrame(rafIdRef.current);
      setMessages(prev =>
        prev.map(msg =>
          msg.id === assistantMessageId
            ? { ...msg, content: accumulatedAnswer, isStreaming: false, statusMessage: undefined }
            : msg
        )
      );
    } catch (err: unknown) {
      if ((err as Error)?.name === 'AbortError') {
        return;
      }
      console.error('Ask streaming error:', err);
      const errMsg = err instanceof Error ? err.message : 'An error occurred while streaming response.';
      setError(errMsg);
      setMessages(prev =>
        prev.map(msg =>
          msg.id === assistantMessageId
            ? {
              ...msg,
              isStreaming: false,
              isError: true,
              content: msg.content || 'Unable to complete response. Please verify your connection or try again.',
              statusMessage: undefined,
            }
            : msg
        )
      );
    } finally {
      setIsAiLoading(false);
    }
  }, [apiBaseUrl, isAiLoading, isLimitReached, language, messages, stopSpeaking, waitForTurnstileToken]);

  // Handle Initial Prompt Triggers (e.g. from "Ask AI about this Verse")
  useEffect(() => {
    if (initialPrompt && initialPrompt.query && initialPrompt.timestamp !== lastInitialPromptTimestamp.current) {
      lastInitialPromptTimestamp.current = initialPrompt.timestamp;
      const targetSource = initialPrompt.sourceFilter || sourceFilter;
      executeInquiry(initialPrompt.query, targetSource);
    }
  }, [initialPrompt, executeInquiry, sourceFilter]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim() || isAiLoading || isLimitReached) return;
    executeInquiry(query, sourceFilter);
  };

  return (
    <div className="space-y-6 max-w-4xl mx-auto pb-32">
      {/* 1. Header Bar with Thread & Session Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white dark:bg-[#0d121d] p-3.5 sm:p-4 rounded-2xl border border-cream-400/60 dark:border-amber-500/20 shadow-xs transition-colors duration-300">
        <div className="flex items-center gap-2 text-saffron-900 dark:text-amber-300 font-bold font-cinzel text-sm">
          <Compass className="w-4 h-4 text-saffron-600 dark:text-amber-400" />
          <span>Vedic Scripture Dialogue</span>
          <span
            className={`text-[10px] px-2.5 py-0.5 rounded-full font-bold border ${isLimitReached
              ? 'bg-red-100 dark:bg-red-950/40 text-red-800 dark:text-red-300 border-red-200 dark:border-red-800/40'
              : remainingQueries <= 3
                ? 'bg-amber-100 dark:bg-amber-950/40 text-amber-900 dark:text-amber-300 border-amber-300 dark:border-amber-700/40'
                : 'bg-saffron-100 dark:bg-amber-950/30 text-saffron-800 dark:text-amber-300 border-saffron-200 dark:border-amber-700/30'
              }`}
          >
            {isLimitReached ? 'Session Limit Reached (10/10)' : `${remainingQueries} / ${MAX_QUERIES_PER_SESSION} inquiries remaining`}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Source Filter */}
          <div className="flex items-center gap-1.5 bg-cream-200 dark:bg-slate-900 px-2.5 py-1 rounded-xl border border-cream-400/60 dark:border-amber-500/20 text-xs">
            <label className="text-[9px] text-stone-600 dark:text-slate-400 font-bold uppercase tracking-wider">Source:</label>
            <select
              value={sourceFilter}
              onChange={e => setSourceFilter(e.target.value)}
              className="bg-transparent text-stone-900 dark:text-slate-100 font-semibold focus:outline-none cursor-pointer text-xs"
            >
              <option value="All" className="dark:bg-slate-900 font-bold">All Sources (31+ Scriptures & Vedas)</option>

              <optgroup label="Sacred Gitas (गीता)" className="dark:bg-slate-900 font-bold">
                <option value="All Gitas" className="dark:bg-slate-900">All Gitas (सर्व गीता)</option>
                <option value="Bhagavad Gita" className="dark:bg-slate-900">Bhagavad Gita</option>
                <option value="Ashtavakra Gita" className="dark:bg-slate-900">Ashtavakra Gita</option>
                <option value="Avadhuta Gita" className="dark:bg-slate-900">Avadhuta Gita</option>
              </optgroup>

              <optgroup label="The 108 Upanishads (१०८ उपनिषद्)" className="dark:bg-slate-900 font-bold">
                <option value="Upanishad" className="dark:bg-slate-900">All 108 Upanishads (१०८ उपनिषद्)</option>
              </optgroup>

              <optgroup label="The Four Vedas (चतुर्वेद संहिता)" className="dark:bg-slate-900 font-bold">
                <option value="Vedas" className="dark:bg-slate-900">All 4 Vedas (चतुर्वेद)</option>
                <option value="Rigveda" className="dark:bg-slate-900">Rigveda</option>
                <option value="Yajur Veda" className="dark:bg-slate-900">Yajurveda</option>
                <option value="Samaveda" className="dark:bg-slate-900">Samaveda</option>
                <option value="Atharva Veda" className="dark:bg-slate-900">Atharvaveda</option>
              </optgroup>

              <optgroup label="The Mahapuranas & Stotras (पुराण एवं माहात्म्य)" className="dark:bg-slate-900 font-bold">
                <option value="Puranas" className="dark:bg-slate-900">All Puranas (महापुराण)</option>
                <option value="Bhagavata Purana" className="dark:bg-slate-900">Bhagavata Purana (Keyword only)</option>
                <option value="Shiva Purana" className="dark:bg-slate-900">Shiva Purana (Keyword only)</option>
                <option value="Devi Bhagavata Purana" className="dark:bg-slate-900">Devi Bhagavata Purana</option>
                <option value="Devi Mahatmyam" className="dark:bg-slate-900">Devi Mahatmyam (Keyword only)</option>
                <option value="Garuda Purana" className="dark:bg-slate-900">Garuda Purana</option>
                <option value="Brahma Purana" className="dark:bg-slate-900">Brahma Purana (Keyword only)</option>
                <option value="Harivamsha Purana" className="dark:bg-slate-900">Harivamsha Purana (Keyword only)</option>
              </optgroup>

              <optgroup label="Foundational Epics (इतिहास)" className="dark:bg-slate-900 font-bold">
                <option value="Mahabharata" className="dark:bg-slate-900">Mahabharata</option>
                <option value="Valmiki Ramayana" className="dark:bg-slate-900">Valmiki Ramayana</option>
              </optgroup>

              <optgroup label="Darshana & Sutras (दर्शन एवं योग)" className="dark:bg-slate-900 font-bold">
                <option value="Patanjali Yoga Sutras" className="dark:bg-slate-900">Patanjali Yoga Sutras</option>
              </optgroup>
            </select>
          </div>

          {/* Language Selector */}
          <div className="flex items-center gap-1.5 bg-cream-200 dark:bg-slate-900 px-2.5 py-1 rounded-xl border border-cream-400/60 dark:border-amber-500/20 text-xs">
            <label className="text-[9px] text-stone-600 dark:text-slate-400 font-bold uppercase tracking-wider">Lang:</label>
            <select
              value={language}
              onChange={e => {
                const nextLang = e.target.value;
                setLanguage(nextLang);
                if (typeof window !== 'undefined') {
                  try {
                    localStorage.setItem('preferredLanguage', nextLang);
                  } catch {
                    // Ignore storage errors
                  }
                }
                stopSpeaking();
              }}
              className="bg-transparent text-stone-900 dark:text-slate-100 font-semibold focus:outline-none cursor-pointer text-xs"
            >
              <option value="english" className="dark:bg-slate-900">English</option>
              <option value="hindi" className="dark:bg-slate-900">हिन्दी (Hindi)</option>
              <option value="gujarati" className="dark:bg-slate-900">ગુજરાતી (Gujarati)</option>
              <option value="marathi" className="dark:bg-slate-900">मराठी (Marathi)</option>
              <option value="tamil" className="dark:bg-slate-900">தமிழ் (Tamil)</option>
              <option value="telugu" className="dark:bg-slate-900">తెలుగు (Telugu)</option>
              <option value="bengali" className="dark:bg-slate-900">বাংলা (Bengali)</option>
              <option value="kannada" className="dark:bg-slate-900">ಕನ್ನಡ (Kannada)</option>
            </select>
          </div>

          {/* Reset Session / New Inquiry Button */}
          {(messages.length > 0 || sessionQueryCount > 0) && (
            <button
              type="button"
              onClick={handleClearThread}
              className="flex items-center gap-1 px-3 py-1 bg-cream-200 dark:bg-slate-900 hover:bg-cream-300 dark:hover:bg-slate-800 text-stone-700 dark:text-slate-300 hover:text-saffron-800 dark:hover:text-amber-300 rounded-xl border border-cream-400/60 dark:border-amber-500/20 text-xs font-bold transition-all cursor-pointer shadow-2xs"
              title="Start a fresh conversation thread (resets query limit to 10)"
            >
              <RefreshCw className="w-3 h-3" />
              <span>New Inquiry</span>
            </button>
          )}
        </div>
      </div>

      {TURNSTILE_SITE_KEY && (
        <div
          ref={turnstileContainerRef}
          className={isTurnstileVerified ? 'hidden' : 'flex justify-center my-2'}
          aria-hidden={isTurnstileVerified}
        />
      )}

      {/* 2. Conversational Message Thread */}
      {messages.length > 0 ? (
        <div className="space-y-6">
          {messages.map((msg, msgIdx) => {
            if (msg.role === 'user') {
              return (
                <div key={msg.id} className="flex justify-end items-start gap-2.5 pl-8 animate-fade-in">
                  <div className="bg-gradient-to-r from-saffron-700 to-terracotta-700 dark:from-amber-600 dark:to-terracotta-700 text-white px-5 py-3 rounded-2xl rounded-tr-xs shadow-sm max-w-xl">
                    <p className="text-sm font-medium leading-relaxed">{msg.content}</p>
                  </div>
                  <div className="w-7 h-7 rounded-full bg-saffron-800 dark:bg-amber-700 text-white flex items-center justify-center shrink-0 shadow-xs mt-1">
                    <User className="w-4 h-4" />
                  </div>
                </div>
              );
            }

            const isVersesExpanded = expandedVerseMap[msgIdx] || false;
            const { mainText, followUps } = msg.content
              ? parseContentWithFollowUps(msg.content)
              : { mainText: '', followUps: [] };

            // Assistant Synthesis Card
            return (
              <div key={msg.id} className="flex items-start gap-3 pr-2 animate-fade-in">
                <div className="w-8 h-8 rounded-xl bg-saffron-100 dark:bg-slate-900 text-saffron-800 dark:text-amber-400 border border-saffron-300 dark:border-amber-500/30 flex items-center justify-center shrink-0 shadow-xs mt-1">
                  <Bot className="w-4.5 h-4.5" />
                </div>

                <div className="flex-1 bg-white dark:bg-[#0d121d] p-5 md:p-7 rounded-3xl shadow-sm border border-cream-300 dark:border-amber-500/20 hover:border-cream-400 dark:hover:border-amber-500/30 relative overflow-hidden space-y-4 transition-colors duration-300">
                  <div className="flex items-center justify-between border-b border-cream-300/40 dark:border-amber-500/20 pb-3">
                    <div className="flex items-center gap-2">
                      <h3 className="font-cinzel font-bold text-sm md:text-base text-saffron-950 dark:text-amber-300 flex items-center gap-2">
                        <span>Dharma Guide</span>
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-saffron-100/80 dark:bg-amber-950/60 text-saffron-800 dark:text-amber-300 border border-saffron-300/60 dark:border-amber-500/30 font-sans font-medium">
                          Vedic Dialogue
                        </span>
                      </h3>
                      {msg.isStreaming && (
                        <span className="flex items-center gap-1 text-[10px] font-bold text-saffron-700 dark:text-amber-300 bg-saffron-50 dark:bg-amber-950/40 px-2 py-0.5 rounded-full animate-pulse border border-saffron-200 dark:border-amber-700/40">
                          <span className="w-1.5 h-1.5 rounded-full bg-saffron-600 dark:bg-amber-400 animate-ping" />
                          Conversing...
                        </span>
                      )}
                    </div>

                    {msg.content && !msg.isStreaming && language === 'english' && (
                      <button
                        type="button"
                        onClick={() => speakAnswer(msg.id, msg.content)}
                        className={`flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-bold transition-all duration-200 cursor-pointer shadow-2xs ${speakingMessageId === msg.id
                          ? 'bg-gradient-to-r from-terracotta-500 to-terracotta-600 text-white'
                          : 'bg-cream-200 dark:bg-slate-900 hover:bg-saffron-100 dark:hover:bg-slate-800 border border-cream-400 dark:border-amber-500/20 text-saffron-900 dark:text-amber-200'
                          }`}
                        title={speakingMessageId === msg.id ? 'Stop listening' : 'Listen aloud'}
                      >
                        {speakingMessageId === msg.id ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                        <span>{speakingMessageId === msg.id ? 'Stop' : 'Listen'}</span>
                      </button>
                    )}
                  </div>

                  {/* Persistent Amber Notice Pill for Direct RAG Mode */}
                  {msg.notice && (
                    <div className="flex items-start gap-2 py-2 px-3 bg-amber-50 dark:bg-amber-950/40 rounded-xl border border-amber-300/80 dark:border-amber-500/40 text-xs font-medium text-amber-900 dark:text-amber-200">
                      <Scroll className="w-3.5 h-3.5 mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" />
                      <span>
                        <strong className="font-bold">Direct Scripture (RAG):</strong> {msg.notice}
                      </span>
                    </div>
                  )}

                  {/* Status indicator during pre-retrieval routing */}
                  {msg.statusMessage && (
                    <div className="flex items-center gap-2 py-2 px-3 bg-cream-100 dark:bg-slate-900 rounded-xl border border-cream-300 dark:border-amber-500/20 text-xs font-semibold text-saffron-900 dark:text-amber-300 animate-pulse">
                      <div className="w-3 h-3 border-2 border-saffron-600 dark:border-amber-400 border-t-transparent rounded-full animate-spin shrink-0" />
                      <span>{msg.statusMessage}</span>
                    </div>
                  )}

                  {/* Rendered Synthesis Text */}
                  {msg.content && (
                    <div className="space-y-4">
                      <div className="text-sm md:text-base leading-relaxed text-stone-900 dark:text-slate-200 font-serif space-y-3">
                        <ReactMarkdown components={MARKDOWN_COMPONENTS}>
                          {mainText}
                        </ReactMarkdown>
                      </div>

                      {/* Interactive Dynamic Follow-Up Inquiry Chips */}
                      {followUps.length > 0 && !msg.isStreaming && (
                        <div className="pt-3 border-t border-cream-200/80 dark:border-amber-500/15 space-y-2 animate-fade-in">
                          <span className="text-[11px] font-extrabold uppercase tracking-wider text-saffron-800 dark:text-amber-400 block font-cinzel">
                            Explore Further (Suggested Inquiries):
                          </span>
                          <div className="flex flex-wrap gap-2">
                            {followUps.map((followUpQuery, fIdx) => (
                              <button
                                key={fIdx}
                                type="button"
                                onClick={() => executeInquiry(followUpQuery, sourceFilter)}
                                className="text-xs text-left px-3 py-1.5 rounded-xl bg-cream-100 hover:bg-saffron-100 dark:bg-slate-900/80 dark:hover:bg-amber-950/40 text-saffron-950 dark:text-amber-200 border border-saffron-300/60 dark:border-amber-500/25 hover:border-saffron-500 dark:hover:border-amber-400 transition-all cursor-pointer shadow-2xs flex items-center gap-1.5 group"
                              >
                                <Sparkles className="w-3 h-3 text-saffron-600 dark:text-amber-400 shrink-0 group-hover:scale-110 transition-transform" />
                                <span>{followUpQuery}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Collapsible Scripture Citation References */}
                  {msg.citations && msg.citations.length > 0 && (
                    <div className="pt-3 mt-1 border-t border-cream-300/60 dark:border-amber-500/20 space-y-3">
                      <button
                        type="button"
                        onClick={() => toggleVerseSection(msgIdx)}
                        className="w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-cream-100/80 hover:bg-cream-200/80 dark:bg-slate-900/80 dark:hover:bg-slate-800/80 border border-cream-300 dark:border-amber-500/20 transition-all cursor-pointer group shadow-2xs"
                      >
                        <div className="flex items-center gap-2">
                          <Scroll className="w-4 h-4 text-saffron-600 dark:text-amber-400 shrink-0" />
                          <span className="text-xs font-bold text-saffron-950 dark:text-amber-300 font-cinzel tracking-wider uppercase">
                            Scripture References ({msg.citations.length} {msg.citations.length === 1 ? 'verse' : 'verses'})
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-stone-600 dark:text-slate-400 group-hover:text-saffron-800 dark:group-hover:text-amber-300 transition-colors">
                          <span className="text-[11px] font-medium">{isVersesExpanded ? 'Hide' : 'View Verses'}</span>
                          {isVersesExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                        </div>
                      </button>

                      {isVersesExpanded && (
                        <div className="grid grid-cols-1 gap-3 animate-fade-in pt-1">
                          {msg.citations.map((verse, citIdx) => {
                            const primaryTrans = verse.translations && verse.translations.length > 0
                              ? (verse.translations.find(t => t.language?.toLowerCase() === language.toLowerCase()) || verse.translations[0])
                              : null;

                            return (
                              <div
                                key={`${verse.source_name}-${verse.id}-${citIdx}`}
                                className="group relative p-4 rounded-2xl bg-cream-50/90 dark:bg-[#0c101a] border border-cream-300 dark:border-amber-500/20 hover:border-saffron-400 dark:hover:border-amber-400/40 shadow-xs hover:shadow-md transition-all duration-200"
                              >
                                {/* Header: Source, Coordinate & Direct Read Mode Jump */}
                                <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-cream-200/80 dark:border-amber-500/15">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="px-2.5 py-0.5 text-[11px] font-bold rounded-md bg-saffron-100 dark:bg-amber-950/60 text-saffron-900 dark:text-amber-300 border border-saffron-300/60 dark:border-amber-500/30 font-cinzel">
                                      {verse.source_name}
                                    </span>
                                    <span className="text-xs font-semibold text-stone-700 dark:text-slate-300 font-sans">
                                      Chapter {verse.chapter_number}, Verse {verse.verse_number}
                                    </span>
                                  </div>

                                  {onSelectVerse && (
                                    <button
                                      type="button"
                                      onClick={() => onSelectVerse(verse.source_name, verse.chapter_number, verse.verse_number)}
                                      className="flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold rounded-lg text-saffron-800 dark:text-amber-300 hover:text-saffron-950 dark:hover:text-amber-100 bg-cream-200/70 dark:bg-slate-800 hover:bg-saffron-200/80 dark:hover:bg-amber-500/20 border border-cream-300 dark:border-amber-500/25 cursor-pointer transition-all shrink-0"
                                      title="Open in Read Mode for full chapter, commentaries, and word meanings"
                                    >
                                      <span>Study in Read Mode</span>
                                      <ExternalLink className="w-3 h-3 text-saffron-600 dark:text-amber-400" />
                                    </button>
                                  )}
                                </div>

                                {/* Sacred Sanskrit Verse */}
                                {verse.sanskrit_text && (
                                  <div className="pt-3 pb-2">
                                    <p className="text-sm md:text-base font-serif leading-relaxed text-saffron-950 dark:text-amber-200 font-semibold whitespace-pre-line">
                                      {verse.sanskrit_text}
                                    </p>
                                    {verse.transliteration && (
                                      <p className="text-xs font-serif italic text-stone-600 dark:text-slate-400 mt-1">
                                        {verse.transliteration}
                                      </p>
                                    )}
                                  </div>
                                )}

                                {/* Primary Translation */}
                                {primaryTrans ? (
                                  <div className="pt-2 border-t border-cream-200/60 dark:border-amber-500/10">
                                    <p className="text-xs md:text-sm font-sans leading-relaxed text-stone-800 dark:text-slate-200">
                                      &quot;{primaryTrans.text}&quot;
                                    </p>
                                    {primaryTrans.author && (
                                      <p className="text-[10px] font-semibold tracking-wide uppercase text-stone-500 dark:text-amber-400/80 mt-1 font-cinzel">
                                        — {primaryTrans.author}
                                      </p>
                                    )}
                                  </div>
                                ) : (
                                  <div className="pt-2 border-t border-cream-200/60 dark:border-amber-500/10">
                                    <p className="text-xs italic text-stone-500 dark:text-slate-400">
                                      Click &apos;Study in Read Mode&apos; to view contextual analysis and Sanskrit details.
                                    </p>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
          <div className="h-2" />
        </div>
      ) : (
        /* 3. Welcome View (When empty) */
        <div className="bg-white dark:bg-[#0d121d] p-6 md:p-8 rounded-3xl border border-cream-400/60 dark:border-amber-500/20 shadow-sm space-y-6 text-center transition-colors duration-300">
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-saffron-500 to-terracotta-600 dark:from-amber-500 dark:to-terracotta-600 text-white flex items-center justify-center mx-auto shadow-sm">
            <Compass className="w-6 h-6" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-xl md:text-2xl font-bold font-cinzel text-saffron-950 dark:text-amber-300">
              Seek the Eternal Wisdom
            </h2>
            <p className="text-xs sm:text-sm text-stone-600 dark:text-slate-300 font-serif leading-relaxed max-w-lg mx-auto">
              Inquire across all 120+ scriptures including the Sacred Gitas, 108 Canonical Upanishads, 4 Vedas, and Mahapuranas.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-2xl mx-auto pt-2 text-left">
            {SUGGESTED_INQUIRIES.map((item, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => {
                  setSourceFilter(item.source);
                  executeInquiry(item.query, item.source);
                }}
                className="p-3.5 rounded-2xl bg-cream-100/70 hover:bg-cream-200 dark:bg-slate-900/80 dark:hover:bg-slate-800 border border-cream-300/80 hover:border-saffron-400/60 dark:border-amber-500/20 dark:hover:border-amber-400/40 transition-all duration-200 cursor-pointer text-left group shadow-2xs"
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-saffron-800 dark:text-amber-400 font-cinzel">
                    {item.label}
                  </span>
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-cream-200 dark:bg-slate-800 text-stone-600 dark:text-slate-400 font-semibold border border-cream-300 dark:border-slate-700">
                    {item.source}
                  </span>
                </div>
                <p className="text-xs text-stone-800 dark:text-slate-200 font-medium leading-snug group-hover:text-saffron-950 dark:group-hover:text-amber-300">
                  {item.query}
                </p>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 4. Limit Reached Alert Banner */}
      {isLimitReached && (
        <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/50 text-amber-900 dark:text-amber-300 p-4 rounded-2xl flex items-center justify-between gap-3 shadow-xs animate-fade-in">
          <div className="flex items-center gap-2.5 text-xs">
            <Lock className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
            <span>You have reached the limit of 10 inquiries for this session. Start a new inquiry to reset.</span>
          </div>
          <button
            type="button"
            onClick={handleClearThread}
            className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-bold transition-colors cursor-pointer shrink-0 shadow-2xs"
          >
            Start New Session
          </button>
        </div>
      )}

      {/* 5. Global Error Alert */}
      {error && (
        <div className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/50 text-red-700 dark:text-red-300 px-4 py-3 rounded-2xl flex items-start gap-3 shadow-xs animate-fade-in" role="alert">
          <AlertCircle className="w-5 h-5 text-red-500 shrink-0 mt-0.5" />
          <div className="text-xs">
            <h4 className="font-semibold">Unable to Complete Inquiry</h4>
            <p className="mt-0.5">{error}</p>
          </div>
        </div>
      )}

      {/* 6. Fixed Bottom Ask Box Dock */}
      <div className="fixed bottom-0 left-0 right-0 z-40 bg-gradient-to-t from-cream-100 via-cream-100/95 to-transparent dark:from-[#070A0F] dark:via-[#070A0F]/95 pt-3 pb-4 px-4 transition-colors duration-300">
        <div className="max-w-4xl mx-auto bg-white/95 dark:bg-[#0d121d]/95 backdrop-blur-md p-2.5 sm:p-3 rounded-3xl border border-cream-400/80 dark:border-amber-500/20 shadow-xl">
          <form onSubmit={handleSubmit}>
            <div className="relative flex items-center">
              <textarea
                value={query}
                disabled={isLimitReached}
                onChange={e => setQuery(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSubmit(e);
                  }
                }}
                placeholder={
                  isLimitReached
                    ? "Session limit reached. Click 'New Inquiry' above to continue..."
                    : messages.length > 0
                      ? "Ask a follow-up inquiry (e.g. 'Can you explain the 2nd verse in more detail?')..."
                      : "Ask the sacred scriptures (e.g. 'How does one attain mental peace amidst adversity?')..."
                }
                className="w-full p-3 pr-24 border border-cream-400/80 dark:border-amber-500/20 hover:border-cream-500 dark:hover:border-amber-500/40 bg-cream-50 dark:bg-slate-900 rounded-2xl text-stone-900 dark:text-slate-100 placeholder-stone-400 dark:placeholder-slate-500 font-medium focus:outline-none focus:ring-2 focus:ring-saffron-400/20 dark:focus:ring-amber-500/20 focus:border-saffron-500 dark:focus:border-amber-500 focus:bg-white dark:focus:bg-slate-900 transition-all text-xs sm:text-sm leading-relaxed resize-none min-h-[48px] max-h-28 disabled:opacity-60 disabled:cursor-not-allowed"
                rows={1}
              />

              <div className="absolute right-2.5 flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={isLimitReached}
                  onClick={isListening ? stopListening : startListening}
                  className={`p-2 rounded-xl transition-all duration-300 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${isListening
                    ? 'bg-red-500 hover:bg-red-600 text-white animate-pulse shadow-xs'
                    : 'text-stone-500 dark:text-slate-400 hover:text-saffron-700 dark:hover:text-amber-300 hover:bg-cream-200 dark:hover:bg-slate-800'
                    }`}
                  title={isListening ? "Listening... click to stop" : "Speak query via microphone"}
                >
                  {isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                </button>

                <button
                  type="submit"
                  disabled={isAiLoading || !query.trim() || isLimitReached}
                  className="p-2 rounded-xl bg-gradient-to-r from-saffron-600 to-terracotta-600 dark:from-amber-500 dark:to-terracotta-600 hover:from-saffron-500 hover:to-terracotta-500 text-white disabled:from-stone-300 dark:disabled:from-slate-700 disabled:to-stone-400 dark:disabled:to-slate-600 disabled:cursor-not-allowed cursor-pointer transition-all shadow-xs"
                  title="Send inquiry"
                >
                  {isAiLoading ? (
                    <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  ) : (
                    <ArrowRight className="w-4 h-4" />
                  )}
                </button>
              </div>
            </div>
          </form>
          <p className="text-[11px] text-center text-stone-500 dark:text-slate-400 mt-2 font-medium tracking-wide">
            AI can make mistakes. Please check responses.
          </p>
        </div>
      </div>
    </div>
  );
}
