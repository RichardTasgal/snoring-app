import React, { useState, useRef, useEffect } from 'react';
import { Mic, Square, Moon, AlertTriangle, Activity, Volume2, ShieldAlert } from 'lucide-react';

export default function SnoreSenseApp() {
  const [isRecording, setIsRecording] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [currentDb, setCurrentDb] = useState(0);
  const [statusLabel, setStatusLabel] = useState('Ready to monitor');
  
  // Metrics
  const [snoreCount, setSnoreCount] = useState(0);
  const [snoreSeconds, setSnoreSeconds] = useState(0);
  const [apneaEvents, setApneaEvents] = useState([]);
  const [timeline, setTimeline] = useState([]); // { time, type: 'snore' | 'apnea', db }

  // Audio & Detection Refs
  const audioCtxRef = useRef(null);
  const analyserRef = useRef(null);
  const streamRef = useRef(null);
  const rafRef = useRef(null);
  const timerRef = useRef(null);

  // State machine refs for real-time audio loop
  const lastSnoreTimeRef = useRef(null);
  const inSnoreBurstRef = useRef(false);
  const snoreStartTimeRef = useRef(null);
  const baselineNoiseRef = useRef(35); // Adaptive noise floor in pseudo-dB

  const formatTime = (secs) => {
    const h = Math.floor(secs / 3600).toString().padStart(2, '0');
    const m = Math.floor((secs % 3600) / 60).toString().padStart(2, '0');
    const s = (secs % 60).toString().padStart(2, '0');
    return `${h}:${m}:${s}`;
  };

  const startMonitoring = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      audioCtxRef.current = audioCtx;

      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.8;
      source.connect(analyser);
      analyserRef.current = analyser;

      // Reset session
      setSnoreCount(0);
      setSnoreSeconds(0);
      setApneaEvents([]);
      setTimeline([]);
      setElapsedSeconds(0);
      lastSnoreTimeRef.current = null;
      inSnoreBurstRef.current = false;
      setIsRecording(true);
      setStatusLabel('Listening for breathing patterns...');

      timerRef.current = setInterval(() => {
        setElapsedSeconds((prev) => prev + 1);
      }, 1000);

      analyzeAudioLoop();
    } catch (err) {
      alert('Microphone access is required to monitor snoring.');
    }
  };

  const stopMonitoring = () => {
    setIsRecording(false);
    setStatusLabel('Session complete');
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    if (timerRef.current) clearInterval(timerRef.current);
    if (streamRef.current) streamRef.current.getTracks().forEach((t) => t.stop());
    if (audioCtxRef.current) audioCtxRef.current.close();
  };

  const analyzeAudioLoop = () => {
    if (!analyserRef.current || !audioCtxRef.current) return;

    const analyser = analyserRef.current;
    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);
    analyser.getByteFrequencyData(dataArray);

    // 1. Calculate overall volume (pseudo-dB)
    let sum = 0;
    for (let i = 0; i < bufferLength; i++) sum += dataArray[i];
    const avgAmplitude = sum / bufferLength;
    const db = Math.min(100, Math.round(avgAmplitude * 1.4 + 25));
    setCurrentDb(db);

    // 2. Check Snore Frequency Band (80Hz - 500Hz) vs High Freq (1kHz - 4kHz)
    const sampleRate = audioCtxRef.current.sampleRate;
    const binHz = sampleRate / analyser.fftSize;
    const lowStart = Math.floor(80 / binHz);
    const lowEnd = Math.floor(500 / binHz);
    const highStart = Math.floor(1000 / binHz);
    const highEnd = Math.floor(4000 / binHz);

    let lowEnergy = 0;
    for (let i = lowStart; i <= lowEnd; i++) lowEnergy += dataArray[i];
    lowEnergy /= (lowEnd - lowStart + 1);

    let highEnergy = 0;
    for (let i = highStart; i <= highEnd; i++) highEnergy += dataArray[i];
    highEnergy /= (highEnd - highStart + 1);

    const now = Date.now();
    const snoreThreshold = baselineNoiseRef.current + 14;
    const isSnoreFrequencyDominant = lowEnergy > highEnergy * 1.25 && db > snoreThreshold;

    // Slowly adapt background noise floor during quiet moments
    if (db < snoreThreshold) {
      baselineNoiseRef.current = baselineNoiseRef.current * 0.995 + db * 0.005;
    }

    // 3. Event State Machine
    if (isSnoreFrequencyDominant) {
      if (!inSnoreBurstRef.current) {
        inSnoreBurstRef.current = true;
        snoreStartTimeRef.current = now;

        // Check if there was an apnea-like pause (10s - 60s silence between snores)
        if (lastSnoreTimeRef.current) {
          const silenceDurationSec = (now - lastSnoreTimeRef.current) / 1000;
          const isLoudRecoveryGasp = db > snoreThreshold + 12;

          if (silenceDurationSec >= 10 && silenceDurationSec <= 60 && isLoudRecoveryGasp) {
            const eventObj = {
              id: now,
              timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
              pauseSeconds: Math.round(silenceDurationSec),
              gaspDb: db,
            };
            setApneaEvents((prev) => [eventObj, ...prev]);
            setTimeline((prev) => [...prev.slice(-49), { type: 'apnea', db }]);
            setStatusLabel(`⚠️ ${Math.round(silenceDurationSec)}s pause + gasp detected!`);
          } else {
            setStatusLabel('Rhythmic snoring detected');
          }
        }
      }
    } else if (inSnoreBurstRef.current) {
      // Snore burst ended
      const burstDuration = (now - snoreStartTimeRef.current) / 1000;
      if (burstDuration >= 0.4 && burstDuration <= 5.0) {
        setSnoreCount((c) => c + 1);
        setSnoreSeconds((s) => s + burstDuration);
        setTimeline((prev) => [...prev.slice(-49), { type: 'snore', db }]);
        lastSnoreTimeRef.current = now;
      }
      inSnoreBurstRef.current = false;
    }

    rafRef.current = requestAnimationFrame(analyzeAudioLoop);
  };

  useEffect(() => {
    return () => stopMonitoring();
  }, []);

  // Derived Classification & Index
  const hoursElapsed = Math.max(elapsedSeconds / 3600, 1 / 60);
  const estimatedAhi = (apneaEvents.length / hoursElapsed).toFixed(1);
  const snorePercentage = elapsedSeconds > 0 ? Math.min(100, Math.round((snoreSeconds / elapsedSeconds) * 100)) : 0;

  const getClassification = () => {
    if (elapsedSeconds < 15 && snoreCount === 0) return { label: 'Awaiting Data', color: 'text-slate-400', desc: 'Start a session and place your device near your bed.' };
    if (apneaEvents.length >= 2 || Number(estimatedAhi) >= 5) {
      return {
        label: 'Possible Sleep Apnea Pattern',
        color: 'text-rose-400',
        desc: 'Detected 10+ second breathing pauses followed by loud recovery gasps.',
      };
    }
    if (snoreCount > 0) {
      return {
        label: 'Simple Primary Snoring',
        color: 'text-emerald-400',
        desc: 'Consistent rhythmic snoring without prolonged breathing pauses.',
      };
    }
    return { label: 'Quiet / Normal Breathing', color: 'text-sky-400', desc: 'No significant snoring or airway obstruction detected.' };
  };

  const classification = getClassification();

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-6 font-sans flex flex-col items-center">
      <div className="w-full max-w-2xl space-y-6">
        {/* Header */}
        <header className="flex items-center justify-between border-b border-slate-800 pb-4">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-indigo-500/20 rounded-xl text-indigo-400">
              <Moon className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight">SnoreSense AI</h1>
              <p className="text-xs text-slate-400">Acoustic Snore & Apnea Pattern Screener</p>
            </div>
          </div>
          <div className="text-right">
            <div className="text-2xl font-mono font-semibold text-indigo-300">{formatTime(elapsedSeconds)}</div>
            <div className="text-xs text-slate-400">{statusLabel}</div>
          </div>
        </header>

        {/* Primary Classification Banner */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <span className="text-xs uppercase tracking-wider text-slate-400 font-semibold">Pattern Assessment</span>
            <h2 className={`text-2xl font-bold mt-1 ${classification.color}`}>{classification.label}</h2>
            <p className="text-sm text-slate-400 mt-1">{classification.desc}</p>
          </div>
          <button
            onClick={isRecording ? stopMonitoring : startMonitoring}
            className={`flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl font-semibold transition shrink-0 ${
              isRecording
                ? 'bg-rose-600 hover:bg-rose-500 text-white shadow-lg shadow-rose-950'
                : 'bg-indigo-600 hover:bg-indigo-500 text-white shadow-lg shadow-indigo-950'
            }`}
          >
            {isRecording ? <><Square className="w-4 h-4 fill-current" /> Stop Sleep Session</> : <><Mic className="w-4 h-4" /> Start Monitoring</>}
          </button>
        </div>

        {/* Metrics Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="bg-slate-900/80 border border-slate-800 p-4 rounded-xl">
            <div className="flex items-center gap-2 text-slate-400 text-xs mb-1">
              <Volume2 className="w-4 h-4 text-indigo-400" /> Live Level
            </div>
            <div className="text-2xl font-bold">{isRecording ? `${currentDb} dB` : '--'}</div>
          </div>

