'use client';

import { useEffect, useRef, useState } from 'react';
import { Activity, ChevronDown, ChevronUp, HeartPulse, Play, Square, Volume2 } from 'lucide-react';

type GuideLanguage = 'en' | 'hi';

const INSTRUCTIONS: Record<GuideLanguage, string[]> = {
  en: [
    'Check that the scene is safe. Tap the person and ask loudly if they are okay.',
    'If they do not respond, ask someone to call 112 and bring an AED.',
    'Check for normal breathing. If they are not breathing normally, begin chest compressions.',
    'Place both hands in the center of the chest. Push hard and fast, about one hundred and ten times each minute.',
    'Let the chest rise fully between pushes. Keep the airway clear and follow the 112 dispatcher.',
  ],
  hi: [
    'जगह सुरक्षित है या नहीं देखें। व्यक्ति को आवाज़ दें और धीरे से कंधे पर थपथपाएँ।',
    'अगर जवाब न मिले, किसी से 112 पर कॉल करने और AED लाने को कहें।',
    'सामान्य साँस देखें। साँस सामान्य न हो तो छाती दबाना शुरू करें।',
    'दोनों हाथ छाती के बीच रखें। हर मिनट लगभग 110 बार तेज़ और मज़बूती से दबाएँ।',
    'हर दबाव के बाद छाती को पूरी तरह ऊपर आने दें। वायुमार्ग खुला रखें और 112 ऑपरेटर की बात मानें।',
  ],
};

interface CprVoiceGuideProps {
  isSosActive: boolean;
}

export default function CprVoiceGuide({ isSosActive }: CprVoiceGuideProps) {
  const [expanded, setExpanded] = useState(isSosActive);
  const [language, setLanguage] = useState<GuideLanguage>('en');
  const [metronomeRunning, setMetronomeRunning] = useState(false);
  const [voiceRunning, setVoiceRunning] = useState(false);
  const [beatPulse, setBeatPulse] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopMetronome = () => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    const context = audioContextRef.current;
    audioContextRef.current = null;
    if (context && context.state !== 'closed') void context.close();
    setMetronomeRunning(false);
    setBeatPulse(false);
  };

  const stopVoice = () => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setVoiceRunning(false);
  };

  const stopGuide = () => {
    stopMetronome();
    stopVoice();
  };

  const playBeat = (context: AudioContext) => {
    if (context.state !== 'running') return;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const startAt = context.currentTime;
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(880, startAt);
    gain.gain.setValueAtTime(0.0001, startAt);
    gain.gain.exponentialRampToValueAtTime(0.22, startAt + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.14);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start(startAt);
    oscillator.stop(startAt + 0.15);
    setBeatPulse((current) => !current);
  };

  const startMetronome = async () => {
    setError(null);
    if (audioContextRef.current) return;
    if (!window.AudioContext) {
      setError('Web Audio is not available in this browser.');
      return;
    }

    try {
      const context = new AudioContext();
      audioContextRef.current = context;
      await context.resume();
      playBeat(context);
      intervalRef.current = setInterval(() => playBeat(context), 60_000 / 110);
      setMetronomeRunning(true);
    } catch (reason) {
      stopMetronome();
      setError(reason instanceof Error ? reason.message : 'The metronome could not start.');
    }
  };

  const speakInstructions = () => {
    setError(null);
    if (!('speechSynthesis' in window)) {
      setError('Voice guidance is not available in this browser.');
      return;
    }

    window.speechSynthesis.cancel();
    const steps = INSTRUCTIONS[language];
    steps.forEach((text, index) => {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = language === 'hi' ? 'hi-IN' : 'en-IN';
      utterance.rate = 0.88;
      utterance.pitch = 1;
      utterance.onend = () => {
        if (index === steps.length - 1) setVoiceRunning(false);
      };
      utterance.onerror = () => {
        setVoiceRunning(false);
        setError('Voice guidance stopped unexpectedly.');
      };
      window.speechSynthesis.speak(utterance);
    });
    setVoiceRunning(true);
  };

  useEffect(
    () => () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
      const context = audioContextRef.current;
      audioContextRef.current = null;
      if (context && context.state !== 'closed') void context.close();
      if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    },
    []
  );

  return (
    <section
      className={`overflow-hidden rounded-2xl border ${
        isSosActive
          ? 'border-red-500/50 bg-red-950/15'
          : 'border-slate-800 bg-[#0B1120]'
      }`}
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((current) => !current)}
        className="flex w-full items-center justify-between gap-3 p-4 text-left sm:p-5"
      >
        <span>
          <span className="flex items-center gap-2 text-sm font-bold text-white">
            <HeartPulse className={`h-4 w-4 ${isSosActive ? 'text-red-400' : 'text-emerald-400'}`} />
            CPR metronome &amp; voice guide
          </span>
          <span className="mt-1 block text-xs text-slate-400">
            110 compressions per minute · English / Hindi first-aid prompts
            {isSosActive ? ' · Suggested for active SOS' : ''}
          </span>
        </span>
        {expanded ? (
          <ChevronUp className="h-4 w-4 shrink-0 text-slate-400" />
        ) : (
          <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
        )}
      </button>

      {expanded && (
        <div className="border-t border-slate-800/80 p-4 sm:p-5">
          <div className="grid gap-5 md:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
            <div className="flex flex-col items-center justify-center rounded-xl border border-slate-800 bg-slate-950/60 p-5">
              <div className="relative flex h-36 w-36 items-center justify-center">
                <div
                  aria-hidden="true"
                  className="absolute inset-2 rounded-full border-4 border-red-500/70 transition-all duration-100"
                  style={{
                    transform: beatPulse ? 'scale(1.12)' : 'scale(0.86)',
                    opacity: metronomeRunning && beatPulse ? 0.85 : 0.28,
                  }}
                />
                <div className="relative flex h-24 w-24 flex-col items-center justify-center rounded-full border border-red-400/40 bg-red-950/50 text-center">
                  <Activity className="h-5 w-5 text-red-300" />
                  <span className="mt-1 font-mono text-2xl font-bold text-white">110</span>
                  <span className="font-mono text-[9px] text-slate-400">BPM</span>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => void startMetronome()}
                  disabled={metronomeRunning}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5" />
                  Start
                </button>
                <button
                  type="button"
                  onClick={stopGuide}
                  disabled={!metronomeRunning && !voiceRunning}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-bold text-slate-200 hover:border-red-500/50 disabled:opacity-50"
                >
                  <Square className="h-3.5 w-3.5" />
                  Stop
                </button>
              </div>
            </div>

            <div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-xs font-bold uppercase tracking-wide text-slate-200">
                  Calm step-by-step guide
                </h3>
                <div className="inline-flex rounded-lg border border-slate-700 bg-slate-950 p-0.5">
                  {(['en', 'hi'] as const).map((value) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={language === value}
                      onClick={() => {
                        stopVoice();
                        setLanguage(value);
                      }}
                      className={`rounded-md px-2.5 py-1 font-mono text-[10px] font-semibold ${
                        language === value
                          ? 'bg-emerald-500/20 text-emerald-200'
                          : 'text-slate-400'
                      }`}
                    >
                      {value === 'en' ? 'English' : 'हिन्दी'}
                    </button>
                  ))}
                </div>
              </div>
              <ol className="mt-3 list-decimal space-y-2 pl-5 text-xs leading-5 text-slate-300">
                {INSTRUCTIONS[language].map((instruction) => (
                  <li key={instruction}>{instruction}</li>
                ))}
              </ol>
              <button
                type="button"
                onClick={speakInstructions}
                className="mt-4 inline-flex items-center gap-2 rounded-lg border border-cyan-500/40 bg-cyan-950/30 px-3 py-2 text-xs font-semibold text-cyan-100 hover:bg-cyan-900/40"
              >
                <Volume2 className="h-3.5 w-3.5" />
                {voiceRunning ? 'Replay voice steps' : 'Speak all steps'}
              </button>
              {error && <p role="alert" className="mt-2 text-xs text-amber-300">{error}</p>}
              <p className="mt-3 text-[10px] leading-4 text-slate-500">
                Call 112 and follow the dispatcher. Use CPR only when the person is unresponsive
                and not breathing normally.
              </p>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
